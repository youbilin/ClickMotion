import { createHash, randomUUID } from 'node:crypto';
import { appendFileSync, mkdirSync, closeSync, existsSync, openSync, readdirSync, readFileSync, readSync, statSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { createProject, normalizeBrief } from '../core/model.js';
import { redactMetadata } from '../core/privacy-metadata.js';
import { atomicWrite, readProject, resolveProjectAsset, writeProject } from './workspace.mjs';
import { resolveGenre } from './genre-resolver.mjs';
import { checkBrief, checkColdRead, checkFacts, checkLookdev, checkReport, checkSceneSource, checkScript, checkStoryboard, requiredMetrics, sizes } from './production-checks.mjs';
import { defaultFfmpegBinary, probeMedia, runMediaCommand } from './render/media.mjs';
import { captureInventory, captureKind, checkVisualPlan, frameInputs, isEnhancedCaptureShot, planVisuals } from './visual-plan.mjs';
import { creativeBriefIssues, narrativeIssues, newCreative, reviseCreative, selected, validateCreative } from './creative.mjs';
import { createQaReport, qaPolicy, sceneReadings } from './production-qa.mjs';
import { auditScriptGovernance } from './script-audit.mjs';
import { checkWorkflow, planSources, sourceKinds } from './production-planner.mjs';

const paths = {
  G0: ['brief.json'], G1: ['facts.json', 'gazetteer.json'], G2: [], G3: ['storyboard.json'],
  G4: sizes.map(size => 'styleframes/' + size + '.png'), G5: ['animatic.mp4'], G6: [],
  G7: ['qa/report.json'], G8: ['qa/coldread.json'],
};
export const GATES = Object.keys(paths);
const file = (dir, name) => resolveProjectAsset(dir, 'production/' + name);
const json = value => JSON.stringify(value, null, 2) + '\n';
const hash = value => 'sha256:' + createHash('sha256').update(json(value)).digest('hex');
const load = (dir, name) => JSON.parse(readFileSync(file(dir, name), 'utf8'));
const now = () => new Date().toISOString();
const audit = (dir, event) => appendFileSync(file(dir, 'audit.log'), JSON.stringify({ at: now(), ...event }) + '\n', { mode: 0o600 });
const active = mode => ['draft', 'streamlined'].includes(mode) ? GATES.filter(g => !['G4','G5'].includes(g)) : GATES;

export function digest(path) {
  if (!existsSync(path) || !statSync(path).isFile()) return null;
  const fd = openSync(path, 'r');
  try {
    const buffer = Buffer.allocUnsafe(256 * 1024), h = createHash('sha256');
    let n;
    while ((n = readSync(fd, buffer, 0, buffer.length, null))) h.update(buffer.subarray(0, n));
    return 'sha256:' + h.digest('hex');
  } finally { closeSync(fd); }
}

function sceneAssets(dir, base) {
  if (!base) return [];
  const folder = resolveProjectAsset(dir, base.replace(/\/$/, ''));
  if (!existsSync(folder)) return [];
  return readdirSync(folder, { withFileTypes: true }).sort((a,b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0).map(item => {
    if (!item.isFile() && !item.isDirectory()) throw new Error('Unsupported scene asset: ' + item.name);
    const src = base.replace(/\/$/, '') + '/' + item.name;
    return [item.name, item.isDirectory() ? sceneAssets(dir, src) : digest(resolveProjectAsset(dir, src))];
  });
}
function trackMedia(dir, tracks) {
  const sources = new Set();
  function visit(value) {
    if (!value || typeof value !== 'object') return;
    if (typeof value.src === 'string' && value.src && !value.src.startsWith('data:')) sources.add(value.src);
    for (const child of Object.values(value)) visit(child);
  }
  visit(tracks);
  return [...sources].sort().map(src => [src, digest(resolveProjectAsset(dir, src))]);
}

function capturePackDigest(pack, dir) {
  if (!pack) return null;
  return [
    pack.id,
    pack.src ? digest(resolveProjectAsset(dir, pack.src)) : null,
    pack.afterSrc ? digest(resolveProjectAsset(dir, pack.afterSrc)) : null,
    pack.clipSrc ? digest(resolveProjectAsset(dir, pack.clipSrc)) : null,
    Object.entries(pack.crops || {}).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([k, v]) => [k, v?.src ? digest(resolveProjectAsset(dir, v.src)) : null]),
    (pack.interactions || []).map((it) => [
      it.id,
      it.kind,
      it.point,
      it.beforeSrc ? digest(resolveProjectAsset(dir, it.beforeSrc)) : null,
      it.afterSrc ? digest(resolveProjectAsset(dir, it.afterSrc)) : null,
    ]),
    pack.regions || {},
  ];
}

// Only inputs consumed by a gate belong here. Binding a narration block to a
// scene during construction must not invalidate the previously approved script.
function inputs({ project: p, projectDir: dir }, gate) {
  const b = p.brief || {};
  switch (gate) {
    case 'G0': return [b.topic, b.audience, b.tone, p.canvas.aspectRatio, resolveGenre(p.production.genreId)];
    case 'G1': return b.facts;
    case 'G2': return [b.analogyMap, b.jargonPolicy, p.script.blocks.map(({ id, text, factRefs, beats }) => ({ id, text, factRefs, beats }))];
    case 'G3': {
      if (!existsSync(file(dir, 'storyboard.json'))) return p.canvas.fps;
      let shots;
      try { shots = load(dir, 'storyboard.json').shots; } catch { return null; }
      const ids = Array.isArray(shots)
        ? [...new Set(shots.flatMap(s => [...(Array.isArray(s?.captureRefs) ? s.captureRefs : []), ...(s?.captureId ? [s.captureId] : [])]).filter(Boolean))]
        : [];
      if (!ids.length) return p.canvas.fps;
      const byId = new Map(p.tracks.visual.filter(captureKind).map(s => [s.id, s]));
      const packById = new Map((p.captures || []).map(c => [c.id, c]));
      return [p.canvas.fps, ids.map(id => {
        const pack = packById.get(id);
        if (pack) return capturePackDigest(pack, dir);
        const scene = byId.get(id);
        if (!scene) return null;
        if (captureKind(scene) === 'continuous') return [id, scene.src, scene.eventsSrc, scene.durationMs,
          scene.trimStartMs, scene.playbackRate, trackMedia(dir, [scene, { src: scene.eventsSrc }])];
        const frames = frameInputs(scene).map(({ src }) => !src ? null : src.startsWith('data:') ? hash(src) : digest(resolveProjectAsset(dir, src)));
        const input = [id, scene.captureStatus, scene.durationMs, scene.holdMs, frames];
        return captureKind(scene) === 'desktop' ? [...input, 'desktop', scene.desktop?.captureMode] : input;
      })];
    }
    case 'G4': return p.canvas;
    case 'G5': return [p.tracks.audio.voiceovers, trackMedia(dir, p.tracks.audio.voiceovers)];
    case 'G6': return [p.canvas, p.director, p.tracks, p.captures || [], p.script.blocks.map(b => b.sceneId),
      p.tracks.visual.map(s => s.entry ? sceneFingerprint(s, dir, p) : null), trackMedia(dir, p.tracks.audio), trackMedia(dir, p.tracks.webcam)];
    default: return null;
  }
}
function hasAuthoredShots(dir, project = null) {
  if (!dir || !existsSync(file(dir, 'storyboard.json'))) return false;
  try {
    const shots = load(dir, 'storyboard.json')?.shots;
    if (!Array.isArray(shots)) return false;
    const capturesMap = project ? new Map(captureInventory(project).map(c => [c.sceneId, c])) : null;
    return shots.some(s => !s?.captureId || isEnhancedCaptureShot(s, capturesMap));
  } catch { return false; }
}
function fingerprint(info, gate) {
  const extra = gate === 'G4' && existsSync(file(info.projectDir, 'lookdev.json')) ? [digest(file(info.projectDir, 'lookdev.json'))] : [];
  return hash([inputs(info, gate), ...paths[gate].map(name => digest(file(info.projectDir, name))), ...extra]);
}
function invalidate(state, start) {
  for (const id of GATES.slice(GATES.indexOf(start))) {
    const g = state.gates[id];
    if (g.status !== 'pending') g.status = 'stale';
  }
  delete state.released;
}
function matchesRender(dir, receipt) {
  return typeof receipt?.src === 'string' && receipt.src === 'exports/' + basename(receipt.src) &&
    /\.mp4$/i.test(receipt.src) && Boolean(receipt.sha256) && digest(resolveProjectAsset(dir, receipt.src)) === receipt.sha256;
}
function inspect(info) {
  const { project, projectDir } = info, { mode, genreId, stateHash } = project.production;
  if (mode === 'legacy') return { mode, warning: 'Legacy project: production gates not enforced.' };
  const state = load(projectDir, 'gates.json');
  if (hash(state) !== stateHash || state.projectId !== project.projectId || state.genreId !== genreId || state.mode !== mode) throw new Error('Production state mismatch. Restore the matching gates.json and project.json.');
  validateCreative(state);
  for (const id of active(mode)) {
    const g = state.gates[id];
    if (g.artifactHash && g.status !== 'stale' && g.artifactHash !== fingerprint(info, id)) {
      invalidate(state, id);
      break;
    }
  }
  if (state.gates.G7.status === 'approved') {
    const issues = checkReport(load(projectDir, 'qa/report.json'), state.gates.G6.artifactHash, project, projectDir);
    if (issues.length) {
      invalidate(state, 'G7');
      state.gates.G7.issues = issues;
    }
  }
  if (state.gates.G8.status === 'released' && !matchesRender(projectDir, state.released)) invalidate(state, 'G8');
  return state;
}
function blocked(gate) {
  throw Object.assign(new Error('GATE_BLOCKED: ' + gate + '. Check gate_status before continuing.'), { code: 'GATE_BLOCKED', gate });
}
function firstMissing(state, through = 'G8') {
  if (state.mode === 'legacy') return null;
  return active(state.mode).find(id => id <= through && !['approved','released'].includes(state.gates[id].status));
}
function describe(project, state, dir = null) {
  const result = { ...state, projectId: project.projectId, revision: project.revision };
  if (state.mode === 'legacy') return result;
  result.captures = captureInventory(project);
  const gate = firstMissing(state);
  let action = gate && state.gates[gate].status === 'machine-passed' ? 'approve_gate' : 'submit_gate_artifact';
  if (gate === 'G8' && action === 'approve_gate') action = state.mode === 'draft' ? 'render_video' : 'render_video then approve_gate';
  const g4Lookdev = gate === 'G4' && hasAuthoredShots(dir, project);
  const nextFiles = g4Lookdev ? [...paths.G4, 'lookdev.json'] : (gate ? paths[gate] : null);
  result.next = gate ? { gate, action, files: nextFiles,
    ...(g4Lookdev ? { schema: 'clickvideo.lookdev/1' } : {}),
    ...(gate === 'G7' ? { requiredMetrics, thresholds: qaPolicy(project), audit: 'audit_production' } : {}) } : null;
  if (state.creative && gate) {
    const needed = gate === 'G0' ? ['duration','direction'] : gate === 'G2' ? ['content'] : [];
    const pending = needed.filter(kind => !selected(state.creative, kind));
    if (pending.length) Object.assign(result.next, { action: 'update_creative_decision', pending });
  }
  result.canRender = !gate || (gate === 'G8' && state.gates.G8.status === 'machine-passed');
  return result;
}
export function gateStatus(path, options = {}) {
  const info = readProject(path);
  checkRevision(info.project, options);
  return describe(info.project, inspect(info), info.projectDir);
}
export function planningInputs(path, options = {}) {
  const info = readProject(path), { project, projectDir } = info;
  checkRevision(project, options);
  const state = inspect(info);
  if (state.mode === 'legacy') throw new Error('Call init_production first.');
  const approved = gate => state.gates[gate].status === 'approved';
  return { project, projectDir, status: describe(project, state, projectDir), genre: resolveGenre(state.genreId),
    brief: approved('G0') ? load(projectDir, 'brief.json') : null,
    ledger: approved('G1') ? load(projectDir, 'facts.json') : null,
    gazetteer: approved('G1') ? load(projectDir, 'gazetteer.json') : null,
    savedBoard: approved('G3') ? load(projectDir, 'storyboard.json') : null };
}
function checkRevision(project, options) {
  if (options.expectedRevision !== undefined && options.expectedRevision !== project.revision) throw new Error('The project changed. Reload before editing.');
}
function save(info, state, event, files = {}) {
  const { projectDir, project } = info;
  return writeProject(projectDir, project, {
    expectedRevision: project.revision, updatedBy: 'production',
    commitProduction(saved) {
      for (const [name, value] of Object.entries(files)) atomicWrite(file(projectDir, name), json(value));
      if (event.action === 'submit') {
        const g = state.gates[event.gate];
        g.artifactHash = fingerprint({ project: saved, projectDir }, event.gate);
        event.artifactHash = g.artifactHash;
      }
      saved.production = { mode: state.mode, genreId: state.genreId, stateHash: hash(state),
        gateStatus: Object.fromEntries(GATES.map(id => [id, state.gates[id].status])),
        artifacts: Object.fromEntries(GATES.map(id => [id, paths[id].map(name => 'production/' + name)])),
      };
      atomicWrite(file(projectDir, 'gates.json'), json(state));
      audit(projectDir, { ...event, revision: saved.revision });
    },
  });
}

export function initProduction(dir, options = {}) {
  const existing = ['project.json','session.json'].some(name => existsSync(join(dir, name)));
  const info = existing ? readProject(dir) : { projectDir: dir, project: createProject(options.project || { title: options.title, canvas: options.canvas }) };
  const p = info.project;
  checkRevision(p, options);
  const { genreId = 'product-demo', mode = 'strict' } = options;
  resolveGenre(genreId);
  if (options.creative !== undefined && options.creative !== 'creative/1') throw new Error('Unknown creative schema.');
  if (existing && options.creative && p.production.mode === 'legacy') throw new Error('Enable creative/1 only on a new project.');
  if (!['strict', 'draft', 'streamlined'].includes(mode)) throw new Error('Choose strict, draft, or streamlined.');
  if (existing && p.production.mode !== 'legacy') {
    const state = inspect(info);
    if (state.genreId === genreId && state.mode === mode && (!options.creative || state.creative?.schema === options.creative)) return p;
    throw new Error('Production is already initialized. Use a new workspace to change policy.');
  }
  const gates = Object.fromEntries(GATES.map(id => [id, { status: 'pending' }]));
  const state = { schema: 'clickvideo.production.gates/1', projectId: p.projectId, genreId, mode, gates };
  if (options.creative) state.creative = newCreative();
  return save(info, state, { action: 'init', genreId, mode });
}

export function updateCreativeDecision(path, options = {}) {
  if (!Number.isInteger(options.expectedRevision)) throw new Error('Provide expectedRevision from gate_status.');
  const info = readProject(path);
  checkRevision(info.project, options);
  const state = inspect(info);
  const { changed, invalidateFrom } = reviseCreative(state, options);
  if (!changed) return describe(info.project, state, info.projectDir);
  if (invalidateFrom) invalidate(state, invalidateFrom);
  validateCreative(state);
  const saved = save(info, state, { action: 'creative', kind: options.kind, operation: options.action,
    decision: state.creative.decisions[options.kind] });
  return describe(saved, state, info.projectDir);
}

function editable(path, options) {
  const info = readProject(path);
  checkRevision(info.project, options);
  const state = inspect(info), gate = options.gate;
  if (state.mode === 'legacy') throw new Error('Call init_production first.');
  const sequence = active(state.mode);
  if (!sequence.includes(gate)) throw new Error('Invalid gate for this mode.');
  const missing = firstMissing(state, gate);
  if (missing && missing !== gate) blocked(missing);
  return { info, state, previous: sequence[sequence.indexOf(gate)-1] };
}
function briefArtifact(raw, project, genre) {
  const { schema = 'clickvideo.brief/2', topic, genreId = genre.id, subStyle = genre.defaultSubStyle,
    audience, durationTargetSec, aspectRatio = project.canvas.aspectRatio, tone, keyQuestion,
    mustInclude = [], mustAvoid = [], sensitivity, deliverables, visualMode, captureGoals,
    thesis, endingTakeaway, coreMetaphor, outOfScope, spokenTerms, dials, strictScriptCoverage } = raw;
  return {
    schema, topic, genreId, subStyle, audience, durationTargetSec, aspectRatio, tone, keyQuestion,
    mustInclude, mustAvoid, sensitivity, deliverables, visualMode, captureGoals,
    outcome: raw.outcome, purposes: raw.purposes, workflow: raw.workflow,
    ...(thesis ? { thesis } : {}),
    ...(endingTakeaway ? { endingTakeaway } : {}),
    ...(coreMetaphor ? { coreMetaphor } : {}),
    ...(Array.isArray(outOfScope) && outOfScope.length ? { outOfScope } : {}),
    ...(Array.isArray(spokenTerms) && spokenTerms.length ? { spokenTerms } : {}),
    ...(dials ? { dials } : {}),
    ...(strictScriptCoverage === true ? { strictScriptCoverage: true } : {}),
  };
}

export function previewBrief(project, raw, creative) {
  const genre = resolveGenre(project.production.genreId);
  const brief = briefArtifact(redactMetadata(raw), project, genre);
  const plan = planVisuals(brief, genre.id);
  const workflowIssues = checkWorkflow(brief);
  const issues = [...checkBrief(brief, genre, project), ...plan.questions, ...workflowIssues, ...creativeBriefIssues(creative, brief)];
  if (brief.outcome != null && (typeof brief.outcome !== 'string' || !brief.outcome.trim())) issues.push('Expected a viewer outcome.');
  if (brief.purposes != null) {
    if (!Array.isArray(brief.purposes) || !brief.purposes.every(k => sourceKinds.includes(k))) issues.push('Unknown material purpose.');
    else if (!plan.questions.length && !workflowIssues.length) {
      for (const item of planSources(brief, brief.purposes)) {
        if (item.status !== 'needed') issues.push(`${item.kind}: ${item.status}. ${item.next}`);
      }
    }
  }
  return { ...plan, brief, issues, ok: !issues.length, revision: project.revision, captures: captureInventory(project) };
}

export function prepareProductionScene(info, props, source) {
  if (info.project.production.mode === 'legacy') return props;
  const state = inspect(info), genre = resolveGenre(state.genreId);
  const issues = checkSceneSource(source, genre);
  if (issues.length) throw new Error(issues.join('; '));
  const missing = firstMissing(state, 'G3');
  // Product/tech scratch previews are editable before G3, but cannot pass G6.
  if (missing && !props.shotId && genre.id !== 'history-documentary') return props;
  if (missing) blocked(missing);
  const shot = load(info.projectDir, 'storyboard.json').shots.find(s => s.id === props.shotId);
  if (!shot) throw new Error('STORY-001: provide props.shotId from the approved storyboard.');
  const capturesMap = new Map(captureInventory(info.project).map(c => [c.sceneId, c]));
  if (shot.captureId && !isEnhancedCaptureShot(shot, capturesMap)) throw new Error('This shot requires its recorded capture, not a code scene.');
  return { ...props, shot };
}

export function sceneFingerprint(scene, dir, project = null) {
  // Normalize via redactMetadata so persisted sanitized project props match preflight hashing.
  const base = [redactMetadata(scene.props), scene.theme, scene.durationMs, digest(resolveProjectAsset(dir, scene.entry)), sceneAssets(dir, scene.assetsBase)];
  if (!Array.isArray(scene.captureRefs) || !scene.captureRefs.length) return hash(base);
  const packById = new Map((project?.captures || []).map(c => [c.id, c]));
  const stepById = new Map((project?.tracks?.visual || []).filter(captureKind).map(s => [s.id, s]));
  const refs = scene.captureRefs.map(id => {
    const pack = packById.get(id);
    if (pack) return capturePackDigest(pack, dir);
    const step = stepById.get(id);
    if (step) return [id, step.src ? digest(resolveProjectAsset(dir, step.src)) : null, frameInputs(step).map(f => f.src ? digest(resolveProjectAsset(dir, f.src)) : null)];
    return [id, null];
  });
  return hash([...base, refs]);
}
async function checkBuild(info, board, genre) {
  const scenes = info.project.tracks.visual, issues = [];
  for (const [src, sha] of trackMedia(info.projectDir, [info.project.tracks.audio, info.project.tracks.webcam])) {
    if (!sha) issues.push('Missing track media: ' + src);
  }
  const capturesMap = new Map(captureInventory(info.project).map(c => [c.sceneId, c]));
  const packById = new Map((info.project.captures || []).map(c => [c.id, c]));
  const stepById = new Map(scenes.filter(captureKind).map(s => [s.id, s]));
  if (board.shots.length !== scenes.length) issues.push('Every shot needs exactly one scene.');
  for (const [i, scene] of scenes.entries()) {
    const shot = board.shots[i];
    const enhanced = isEnhancedCaptureShot(shot, capturesMap);
    if (shot?.captureId && !enhanced && captureKind(scene) === 'continuous') {
      if (scene.id !== shot.captureId || scene.durationMs !== shot.durationMs) {
        issues.push(shot.id + ': recording order, id or duration mismatch.');
      } else {
        try { await checkRecording(info.projectDir, scene); }
        catch (err) { issues.push(shot.id + ': invalid desktop recording: ' + err.message); }
      }
      continue;
    }
    if (shot?.captureId && !enhanced) {
      if (scene.type !== 'capture-step' || scene.id !== shot.captureId || scene.captureStatus !== 'ready' ||
          scene.durationMs + (scene.holdMs ?? 1400) !== shot.durationMs) {
        issues.push(shot.id + ': capture order, id, readiness or duration mismatch.');
        continue;
      }
      const { loadImage } = await import('@napi-rs/canvas');
      const frames = frameInputs(scene);
      if (!frames.some(a => a.role === 'before' && a.src)) issues.push(shot.id + ': missing capture frame.');
      for (const { src, role } of frames) {
        try {
          const bytes = src?.startsWith('data:image/') ? Buffer.from(src.split(',')[1], 'base64') : readFileSync(resolveProjectAsset(info.projectDir, src));
          const image = await loadImage(bytes);
          if (!image.width || !image.height) throw new Error();
        } catch { issues.push(shot.id + ': missing or invalid capture frame: ' + role); }
      }
      continue;
    }
    if (!shot || scene.props?.shotId !== shot.id || scene.durationMs !== shot.durationMs) issues.push(scene.id + ': shot order, id or duration mismatch.');
    if (scene.type !== 'code-scene') { issues.push(scene.id + ': expected a checked storyboard scene.'); continue; }
    if (!scene.entry || !existsSync(resolveProjectAsset(info.projectDir, scene.entry))) { issues.push(scene.id + ': missing scene.'); continue; }
    if (hash(scene.props?.shot) !== hash(shot)) issues.push(scene.id + ': outdated storyboard injection.');
    if (scene.preflightHash !== sceneFingerprint(scene, info.projectDir, info.project)) issues.push(scene.id + ': run checked scene preflight again.');
    if (enhanced) {
      const expectedRefs = [...new Set([...(Array.isArray(shot.captureRefs) ? shot.captureRefs : []), ...(shot.captureId ? [shot.captureId] : [])].filter(Boolean))];
      const sceneRefs = new Set(scene.captureRefs || []);
      if (expectedRefs.some(id => !sceneRefs.has(id))) issues.push(scene.id + ': missing required captureRefs.');
      const { loadImage } = await import('@napi-rs/canvas');
      for (const refId of expectedRefs) {
        const pack = packById.get(refId);
        if (pack) {
          for (const rel of [pack.src, ...Object.values(pack.crops || {}).map(c => c.src)].filter(Boolean)) {
            try {
              const img = await loadImage(readFileSync(resolveProjectAsset(info.projectDir, rel)));
              if (!img.width || !img.height) throw new Error();
            } catch { issues.push(scene.id + ': missing or invalid capture pack image: ' + rel); }
          }
          if (pack.clipSrc && !existsSync(resolveProjectAsset(info.projectDir, pack.clipSrc))) {
            issues.push(scene.id + ': missing capture pack clip: ' + pack.clipSrc);
          }
        } else if (!stepById.get(refId)) {
          issues.push(scene.id + ': unknown captureRef ' + refId);
        }
      }
    }
    const source = readFileSync(resolveProjectAsset(info.projectDir, scene.entry), 'utf8');
    issues.push(...checkSceneSource(source, genre).map(msg => scene.id + ': ' + msg));
  }
  return issues;
}

export async function checkRecording(dir, scene) {
  const path = resolveProjectAsset(dir, scene.src);
  const events = JSON.parse(readFileSync(resolveProjectAsset(dir, scene.eventsSrc), 'utf8'));
  const media = await probeMedia(path);
  const video = media.streams.find(s => s.codec_type === 'video');
  const length = Number(video?.duration) * 1000;
  if (!video || video.codec_name !== 'h264' || !Number.isFinite(length) || !Array.isArray(events?.events) ||
      !events.captureBackend || events.width !== video.width || events.height !== video.height ||
      !Number.isFinite(events.durationMs) || Math.abs(length - events.durationMs) > 50) throw new Error('Video and recorder metadata do not match.');
  const start = scene.trimStartMs ?? 0, rate = scene.playbackRate ?? 1;
  const span = scene.durationMs * rate;
  if (!Number.isFinite(start) || start < 0 || !Number.isFinite(rate) || rate <= 0 || start + span > length + 1) throw new Error('Recording trim is out of bounds.');
  await runMediaCommand(defaultFfmpegBinary(), ['-v','error','-xerror','-ss',String(start / 1000),'-i',path,
    '-map','0:v:0','-an','-t',String(span / 1000),'-f','null','-'], { timeoutMs: Math.max(120000, span) });
}

async function checkFrames(info) {
  const { loadImage } = await import('@napi-rs/canvas');
  const issues = [];
  for (const name of paths.G4) {
    try {
      const bytes = readFileSync(file(info.projectDir, name));
      if (bytes.toString('hex', 0, 8) !== '89504e470d0a1a0a') throw new Error();
      const image = await loadImage(bytes);
      if (Math.min(image.width, image.height) < 1080) throw new Error();
    } catch { issues.push('Missing or invalid 1080p PNG: ' + name); }
  }
  return issues;
}
export function animaticSize(project) {
  return { '9:16': [540,960], '3:4': [540,720], '4:3': [720,540], '1:1': [540,540] }[project.canvas.aspectRatio] || [960,540];
}

async function checkAnimatic(info) {
  const path = file(info.projectDir, paths.G5[0]);
  if (!existsSync(path)) return ['Missing production/animatic.mp4.'];
  let media;
  try { media = await probeMedia(path); }
  catch (error) { return ['Cannot validate animatic.mp4: ' + error.message]; }
  const { durationMs, streams } = media;
  const video = streams.find(s => s.codec_type === 'video');
  const [n,d] = (video?.avg_frame_rate || '').split('/');
  const length = load(info.projectDir, 'storyboard.json').shots.reduce((t,s) => t+s.durationMs, 0);
  const voice = streams.find(s => s.codec_type === 'audio');
  const [width,height] = animaticSize(info.project);
  if (video?.width !== width || video?.height !== height || n/d !== 30 || !voice || Math.abs(durationMs-length) > 200 ||
      !(Math.abs(Number(voice.duration) - Number(video.duration)) <= 0.2)) return ['Expected 540p30 animatic with audio and storyboard aligned within 200ms.'];
  return [];
}

export async function auditProduction(path, { expectedRevision, signal, configDir, external } = {}) {
  const { info, state } = editable(path, { gate: 'G7', expectedRevision });
  const buildHash = state.gates.G6.artifactHash, revision = info.project.revision;
  const { auditSceneMotion } = await import('./render/stage-composer.mjs');
  const { auditProjectAudio } = await import('./render/audio-audit.mjs');
  const scenes = [], contactSheets = [], errors = [];
  for (const scene of info.project.tracks.visual) {
    signal?.throwIfAborted();
    try {
      const result = await auditSceneMotion(info, { sceneId: scene.id, titleCards: false, maxEdge: 1920, signal, configDir });
      scenes.push(sceneReadings(result));
      contactSheets.push(result.contactSheetPath);
    } catch (error) {
      errors.push({ sceneId: scene.id, message: error.message });
    }
  }
  signal?.throwIfAborted();
  let audio;
  try { audio = await auditProjectAudio(info, { signal, configDir, spectrogram: false }); }
  catch (error) { errors.push({ track: 'audio', message: error.message }); }
  signal?.throwIfAborted();
  const current = editable(path, { gate: 'G7', expectedRevision: revision });
  if (current.state.gates.G6.artifactHash !== buildHash) throw new Error('Build changed during QA.');
  const report = createQaReport(info, buildHash, scenes, audio, external);
  return { revision, report, contactSheets, errors: redactMetadata(errors) };
}

export async function submitGateArtifact(path, options = {}) {
  const { info, state, previous } = editable(path, options);
  const { project: p, projectDir: dir } = info, { gate } = options;
  const previousBrief = json(p.brief);
  const genre = resolveGenre(state.genreId), files = {}, a = redactMetadata(options.artifact || {});
  const needsReview = gate => {
    if (state.mode !== 'streamlined') return ['G0', 'G2', 'G3', 'G4', 'G8'].includes(gate);
    return ['G3', 'G8'].includes(gate);
  };
  let issues, human = needsReview(gate);
  const brief = gate !== 'G0' && load(dir, 'brief.json');
  switch (gate) {
    case 'G0': {
      const { brief: b, issues: briefIssues } = previewBrief(p, a, state.creative);
      files['brief.json'] = b;
      p.brief = normalizeBrief({ ...p.brief, ...a });
      issues = briefIssues;
      break;
    }
    case 'G1': {
      const facts = Array.isArray(a.facts) ? a.facts.map(f => f?.confidence === 'low' ? { ...f, onScreenAllowed: false } : f) : [];
      const ledger = { schema: a.schema ?? 'clickvideo.facts/1', facts };
      const gazetteer = { schema: 'clickvideo.gazetteer/1', places: [], ...a.gazetteer };
      files['facts.json'] = ledger;
      files['gazetteer.json'] = gazetteer;
      p.brief = normalizeBrief({ ...p.brief, facts: facts.map(f => ({ claim: f?.claim, source: f?.sources?.[0]?.url })) });
      issues = checkFacts(ledger, gazetteer, brief);
      human = state.mode === 'streamlined' ? false : (genre.id !== 'product-demo' || facts.some(f => ['event','number','date'].includes(f?.type)));
      break;
    }
    case 'G2': {
      const ledger = load(dir, 'facts.json');
      const gaz = load(dir, 'gazetteer.json');
      issues = checkScript(p, ledger, gaz, brief);
      issues.push(...narrativeIssues(state.creative, p));
      const gov = auditScriptGovernance({ brief: { ...p.brief, ...brief }, script: p.script, ledger });
      atomicWrite(file(dir, 'script-review.md'), gov.reviewMarkdown);
      break;
    }
    case 'G3': {
      const board = { schema: 'clickvideo.storyboard/1', fps: p.canvas.fps, ...a };
      files['storyboard.json'] = board;
      issues = checkStoryboard(board, p, genre, load(dir, 'facts.json'), brief);
      if (Array.isArray(board.shots)) {
        issues.push(...checkVisualPlan(board, brief, p), ...narrativeIssues(state.creative, p, board));
        const gov = auditScriptGovernance({ brief: { ...p.brief, ...brief }, script: p.script, ledger: load(dir, 'facts.json'), storyboard: board });
        atomicWrite(file(dir, 'script-review.md'), gov.reviewMarkdown);
      }
      break;
    }
    case 'G4': {
      const beforeFrames = hash(paths.G4.map(name => digest(file(dir, name))));
      issues = await checkFrames(info);
      const afterFrames = hash(paths.G4.map(name => digest(file(dir, name))));
      if (beforeFrames !== afterFrames) throw new Error('Media changed during validation. Resubmit.');
      const board = load(dir, 'storyboard.json');
      const capturesMap = new Map(captureInventory(p).map(c => [c.sceneId, c]));
      const needsLookdev = Array.isArray(board.shots) && board.shots.some(s => !s?.captureId || isEnhancedCaptureShot(s, capturesMap));
      const hasInline = Object.keys(a).length > 0;
      const lookdev = hasInline
        ? { schema: a.schema ?? 'clickvideo.lookdev/1', ...a }
        : (existsSync(file(dir, 'lookdev.json')) ? load(dir, 'lookdev.json') : null);
      if (hasInline) files['lookdev.json'] = lookdev;
      if (needsLookdev || lookdev) issues.push(...checkLookdev(lookdev, board));
      break;
    }
    case 'G5': {
      const before = fingerprint(info, gate);
      issues = await checkAnimatic(info);
      if (before !== fingerprint(info, gate)) throw new Error('Media changed during validation. Resubmit.');
      human = brief.durationTargetSec > 90;
      break;
    }
    case 'G6': {
      const before = fingerprint(info, 'G3');
      issues = await checkBuild(info, load(dir, 'storyboard.json'), genre);
      if (before !== fingerprint(info, 'G3')) throw new Error('Capture changed during validation. Resubmit.');
      break;
    }
    case 'G7':
      issues = checkReport(a, state.gates.G6.artifactHash, p, dir);
      files['qa/report.json'] = a;
      break;
    case 'G8':
      issues = checkColdRead(a, state.gates.G7.artifactHash);
      files['qa/coldread.json'] = a;
      break;
  }
  // inspect() has already verified the saved inputs. A retry with identical
  // artifacts must not revoke human decisions or bump the project revision.
  if (!issues.length && ['approved', 'machine-passed', 'released'].includes(state.gates[gate].status) &&
      json(p.brief) === previousBrief && Object.entries(files).every(([name, value]) => existsSync(file(dir, name)) && readFileSync(file(dir, name), 'utf8') === json(value))) {
    return { ...describe(p, state, dir), ok: true, issues };
  }
  invalidate(state, gate);
  const status = issues.length ? 'machine-failed' : human ? 'machine-passed' : 'approved';
  state.gates[gate] = { status, at: now(), issues, dependsOn: previous ? [previous] : [],
    upstreamHash: previous ? state.gates[previous].artifactHash : null,
    ...(status === 'approved' ? { approvedBy: 'machine' } : {}) };
  const saved = save(info, state, { action: 'submit', gate, status }, files);
  return { ...describe(saved, state, dir), ok: !issues.length, issues };
}

export function approveGate(path, options = {}) {
  if (!Number.isInteger(options.expectedRevision)) throw new Error('Review the current gate_status and provide expectedRevision.');
  const { info, state } = editable(path, options);
  const { gate, reject = false } = options, g = state.gates[gate];
  const note = redactMetadata(String(options.note || '').trim().slice(0, 1000));
  if (!note || options.confirmed !== true) throw new Error('Require explicit user confirmation and review note.');
  if (!reject && g.status !== 'machine-passed') blocked(gate);
  if (reject) {
    invalidate(state, gate);
    g.status = 'rejected';
  } else if (gate === 'G8') {
    if (state.mode === 'draft') throw new Error('Draft productions cannot be released.');
    const receipt = existsSync(file(info.projectDir, 'qa/render.json')) && load(info.projectDir, 'qa/render.json');
    if (receipt.stateHash !== info.project.production.stateHash || options.renderHash !== receipt.sha256 || !matchesRender(info.projectDir, receipt)) {
      throw new Error('Render and review the current MP4 in exports/ and provide its renderHash before release.');
    }
    state.released = receipt;
    g.status = 'released';
  } else {
    g.status = 'approved';
    if (gate === 'G2' && state.creative) state.creative.rewriteBlockIds = [];
  }
  Object.assign(g, { at: now(), note, ...(reject ? { rejectedBy: 'user' } : { approvedBy: 'user' }) });
  const saved = save(info, state, { action: reject ? 'reject' : 'approve', gate, status: g.status, note });
  return describe(saved, state, info.projectDir);
}

// Only the fixed preview path below may request an early, watermarked render.
const roughCut = Symbol('rough-cut');
const capturePreview = Symbol('capture-preview');
function previewBoard(info, state) {
  if (!['machine-passed','approved'].includes(state.gates.G0.status)) blocked('G0');
  const captures = captureInventory(info.project).filter(c => c.source !== 'capture-pack');
  if (!captures.length || captures.length !== info.project.tracks.visual.length || info.project.tracks.webcam.length) {
    throw new Error('Capture preview requires only recorded scenes and no webcam.');
  }
  return { shots: captures.map(c => ({ id: c.sceneId, captureId: c.sceneId, durationMs: c.durationMs })) };
}

export async function renderCapturePreview(path, { expectedRevision, privacyReviewed, signal, configDir, onProgress }) {
  if (privacyReviewed !== true) throw new Error('Review capture and audio privacy before previewing.');
  const info = readProject(path);
  checkRevision(info.project, { expectedRevision });
  const state = inspect(info);
  if (state.mode === 'legacy') throw new Error('Initialize production first.');
  const board = previewBoard(info, state);
  const mediaHash = input => hash([fingerprint(input, 'G6'), input.project.tracks.visual.map(s =>
    captureKind(s) === 'continuous' ? trackMedia(input.projectDir, [s, { src: s.eventsSrc }]) : trackMedia(input.projectDir, frameInputs(s)))]);
  const initial = mediaHash(info);
  const issues = await checkBuild(info, board, resolveGenre(state.genreId));
  if (issues.length) throw new Error(issues.join('; '));
  const [w,h] = animaticSize(info.project);
  const { renderVideo } = await import('./render/stage-composer.mjs');
  const outputPath = resolveProjectAsset(info.projectDir, `exports/previews/capture_${randomUUID()}.mp4`);
  const result = await renderVideo(info, { [capturePreview]: true, signal, configDir, onProgress, outputPath,
    width: w * 2, height: h * 2, fps: 30, preset: 'draft', titleCards: false, audio: true, encoder: 'libx264' });
  const current = readProject(path);
  checkRevision(current.project, { expectedRevision });
  previewBoard(current, inspect(current));
  if (mediaHash(current) !== initial) throw new Error('Media changed during preview.');
  return { ...result, revision: info.project.revision, captureCount: board.shots.length, reviewed: false };
}
export async function renderRoughCut(path, { expectedRevision, signal, configDir, onProgress } = {}) {
  const info = readProject(path);
  checkRevision(info.project, { expectedRevision });
  const state = inspect(info);
  if (state.mode === 'legacy') throw new Error('Initialize production before rendering a rough cut.');
  const missing = firstMissing(state, 'G3');
  if (missing) blocked(missing);
  const board = load(info.projectDir, 'storyboard.json');
  const issues = await checkBuild(info, board, resolveGenre(state.genreId));
  if (issues.length) throw new Error('Rough cut: ' + issues.join('; '));
  const [width, height] = animaticSize(info.project);
  const { renderVideo } = await import('./render/stage-composer.mjs');
  const outputPath = resolveProjectAsset(info.projectDir, `exports/previews/rough_${randomUUID()}.mp4`);
  const result = await renderVideo(info, { [roughCut]: true, signal, configDir, onProgress, outputPath,
    width, height, fps: 30, preset: 'draft', titleCards: false, audio: true, encoder: 'libx264' });
  const revision = info.project.revision;
  const current = gateStatus(path, { expectedRevision: revision });
  if (current.gates.G3.status !== 'approved') throw new Error('Recording changed during preview. Recheck G3.');
  const target = board.shots.reduce((sum,s) => sum + s.durationMs, 0);
  return { ...result, revision, storyboardDurationMs: target, timingDeltaMs: result.durationMs - target };
}

// Keyframes are an input to G4. An MP4 is an input to the final G8 decision.
export function checkRender(info, kind, options = {}) {
  checkRevision(info.project, options);
  const state = inspect(info);
  if (options.force === true) {
    mkdirSync(resolveProjectAsset(info.projectDir, 'production'), { recursive: true });
    audit(info.projectDir, { action: 'force', kind, revision: info.project.revision, blockedBy: firstMissing(state), watermark: 'UNREVIEWED' });
    return { mode: state.mode, watermark: 'UNREVIEWED' };
  }
  if (state.mode === 'legacy') return state;
  if (kind === 'video' && options[capturePreview]) {
    previewBoard(info, state);
    return { mode: state.mode, watermark: 'DRAFT' };
  }
  if (kind === 'video' && options[roughCut]) {
    const missing = firstMissing(state, 'G3');
    if (missing) blocked(missing);
    return { mode: state.mode, watermark: 'DRAFT' };
  }
  const gate = firstMissing(state, kind === 'keyframes' ? 'G3' : 'G8');
  if (gate && !(gate === 'G8' && state.gates.G8.status === 'machine-passed')) blocked(gate);
  return { mode: state.mode, watermark: state.mode === 'draft' ? 'DRAFT' : null };
}

export function recordRender(info, policy, outputPath) {
  if (!['strict', 'streamlined'].includes(policy.mode) || policy.watermark) return;
  const { projectDir: dir, project } = info;
  const src = 'exports/' + basename(outputPath);
  if (!/\.mp4$/i.test(src) || resolveProjectAsset(dir, src) !== resolve(outputPath)) return;
  const receipt = { src, sha256: digest(outputPath), stateHash: project.production.stateHash, at: now() };
  atomicWrite(file(dir, 'qa/render.json'), json(receipt));
  audit(dir, { action: 'render', ...receipt });
  return receipt.sha256;
}
