import { AUDIENCE_PROFILES, normalizeFilmDials, projectKey } from '../core/model.js';
import { parseNarrationMarkup } from '../core/captions.js';
import { auditBriefJargon } from './jargon.mjs';
import { auditScriptGovernance } from './script-audit.mjs';
import { captureKind } from './visual-plan.mjs';

const list = value => Array.isArray(value) ? value : [];
const text = value => typeof value === 'string' && value.trim().length > 0;
export const sizes = ['establishing', 'medium', 'close'];
export const VISUAL_MEDIUMS = Object.freeze([
  'three-js', 'canvas-2d', 'svg-dom', 'hybrid-2d3d', 'carto-2d', 'stage-25d', 'glb-3d', 'blender',
]);

export function checkShotDesign(shot) {
  const issues = [];
  if (shot?.design === undefined) return issues;
  const id = shot.id || 'shot';
  const d = shot.design;
  if (!d || typeof d !== 'object' || Array.isArray(d)) return [`${id}: design must be an object.`];
  if (!VISUAL_MEDIUMS.includes(d.medium)) issues.push(`${id}: design.medium must be one of ${VISUAL_MEDIUMS.join(', ')}.`);
  const comp = d.composition;
  if (!comp || typeof comp !== 'object' || Array.isArray(comp)) {
    issues.push(`${id}: design.composition is required.`);
  } else {
    const fp = comp.focalPoint;
    if (!Array.isArray(fp) || fp.length !== 2 || !fp.every(Number.isFinite) || fp[0] < 0 || fp[0] > 1 || fp[1] < 0 || fp[1] > 0.82) {
      issues.push(`${id}: design.composition.focalPoint must be [0..1, 0..0.82] above caption safe zone.`);
    }
    const layers = list(comp.depthLayers).filter(text);
    if (new Set(layers.map(s => s.trim().toLowerCase())).size < 2) {
      issues.push(`${id}: design.composition.depthLayers needs at least 2 distinct depth layers.`);
    }
  }
  const parts = list(d.heroParts).filter(text);
  if (parts.length < 3) issues.push(`${id}: design.heroParts needs at least 3 structural parts (primary/secondary/detail).`);
  const mats = list(d.materials).filter(text);
  if (!mats.length) issues.push(`${id}: design.materials needs at least 1 surface/material spec.`);
  if (d.lighting !== undefined && !text(d.lighting)) issues.push(`${id}: design.lighting must be a non-empty string.`);
  return issues;
}

export function checkLookdev(spec, board) {
  const issues = [];
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) {
    return ['Missing clickvideo.lookdev/1 visual engineering blueprint for authored visuals.'];
  }
  if (spec.schema !== 'clickvideo.lookdev/1') issues.push('Lookdev schema must be clickvideo.lookdev/1.');

  const mediums = list(spec.mediums).filter(m => VISUAL_MEDIUMS.includes(m));
  if (!mediums.length || mediums.length !== list(spec.mediums).length) {
    issues.push('Lookdev mediums must be a non-empty subset of: ' + VISUAL_MEDIUMS.join(', '));
  }
  for (const shot of list(board?.shots)) {
    if (shot?.design?.medium && !mediums.includes(shot.design.medium)) {
      issues.push(`Lookdev mediums missing storyboard medium "${shot.design.medium}" from ${shot.id}.`);
    }
  }

  const pal = spec.palette;
  if (!pal || typeof pal !== 'object' || !['ground', 'surface', 'ink', 'accent'].every(k => text(pal[k]))) {
    issues.push('Lookdev palette requires ground, surface, ink and accent colors.');
  } else if (pal.maxAccents !== undefined && (!Number.isInteger(pal.maxAccents) || pal.maxAccents < 1 || pal.maxAccents > 2)) {
    issues.push('Lookdev palette.maxAccents must be 1 or 2 for visual restraint.');
  }

  const cam = spec.camera;
  if (!cam || typeof cam !== 'object') {
    issues.push('Lookdev camera specification is required.');
  } else {
    if (!Number.isFinite(cam.lensFovDeg) || cam.lensFovDeg < 10 || cam.lensFovDeg > 75) {
      issues.push('Lookdev camera.lensFovDeg must be within [10, 75] degrees.');
    }
    const fa = cam.focalAnchor;
    if (!Array.isArray(fa) || fa.length !== 2 || !fa.every(Number.isFinite) || fa[0] < 0 || fa[0] > 1 || fa[1] < 0 || fa[1] > 0.82) {
      issues.push('Lookdev camera.focalAnchor must be [0..1, 0..0.82] above caption safe zone.');
    }
    const planes = list(cam.depthPlanes).filter(text);
    if (new Set(planes.map(s => s.trim().toLowerCase())).size < 2) {
      issues.push('Lookdev camera.depthPlanes needs at least 2 distinct depth planes.');
    }
  }

  const light = spec.lighting;
  if (!light || typeof light !== 'object' || !['key', 'fill', 'rim', 'shadowModel'].every(k => text(light[k]))) {
    issues.push('Lookdev lighting requires key, fill, rim and shadowModel descriptions.');
  }

  const mats = list(spec.materials);
  if (mats.length < 2) {
    issues.push('Lookdev materials requires at least 2 distinct surface specs for material contrast.');
  } else {
    const roughs = [], metals = [], finishes = new Set();
    for (const [idx, m] of mats.entries()) {
      if (!m || typeof m !== 'object' || !text(m.name) || !text(m.finish) || !text(m.texture) ||
          !Number.isFinite(m.roughness) || m.roughness < 0 || m.roughness > 1 ||
          !Number.isFinite(m.metalness) || m.metalness < 0 || m.metalness > 1) {
        issues.push(`Lookdev materials[${idx}] needs name, finish, texture, roughness [0..1] and metalness [0..1].`);
      } else {
        roughs.push(m.roughness);
        metals.push(m.metalness);
        finishes.add(m.finish.trim().toLowerCase());
      }
    }
    if (roughs.length >= 2) {
      const rSpread = Math.max(...roughs) - Math.min(...roughs);
      const mSpread = Math.max(...metals) - Math.min(...metals);
      if (rSpread < 0.15 && mSpread < 0.25 && finishes.size < 2) {
        issues.push('Lookdev materials lack surface contrast (vary roughness >= 0.15, metalness >= 0.25, or finish).');
      }
    }
  }

  const dh = spec.detailHierarchy;
  if (!dh || typeof dh !== 'object' || !['primary', 'secondary', 'tertiary'].every(tier => list(dh[tier]).filter(text).length >= 1)) {
    issues.push('Lookdev detailHierarchy requires non-empty primary, secondary and tertiary detail lists.');
  }

  const checks = spec.styleframeChecks;
  const dims = ['silhouette', 'materialContrast', 'lightingDepth', 'contactGrounding', 'safeZones'];
  if (!checks || typeof checks !== 'object') {
    issues.push('Lookdev styleframeChecks must review establishing, medium and close styleframes.');
  } else {
    for (const size of sizes) {
      const row = checks[size];
      if (!row || typeof row !== 'object' || !dims.every(k => row[k] === true) || !text(row.notes)) {
        issues.push(`Lookdev styleframeChecks.${size} requires all 5 craft dimensions true and non-empty notes.`);
      }
    }
  }

  return issues;
}
export function checkBrief(brief, genre, project) {
  const issues = [];
  if (brief.schema !== 'clickvideo.brief/2' || !text(brief.topic)) issues.push('Provide a brief/2 topic.');
  if (brief.genreId !== genre.id || !genre.subStyles.includes(brief.subStyle)) issues.push('Choose a registered genre and subStyle: ' + genre.subStyles.join(', '));
  if (!AUDIENCE_PROFILES.includes(brief.audience)) issues.push('Unknown audience.');
  if (!Number.isFinite(brief.durationTargetSec) || brief.durationTargetSec <= 0 || brief.durationTargetSec > 1800) issues.push('durationTargetSec must be in (0, 1800].');
  if (brief.aspectRatio !== project.canvas.aspectRatio) issues.push('Brief aspectRatio must match the project.');
  if (genre.compliance && brief.sensitivity !== genre.compliance.sensitivity) issues.push('Required sensitivity: ' + genre.compliance.sensitivity);
  for (const key of ['mustInclude', 'mustAvoid']) if (!Array.isArray(brief[key]) || !brief[key].every(text)) issues.push('Expected a list of strings: ' + key);
  return issues;
}

export function checkFacts(ledger, gazetteer, brief) {
  const issues = [], ids = new Set(), places = new Set();
  const facts = list(ledger.facts);
  if (ledger.schema !== 'clickvideo.facts/1' || !facts.length) issues.push('Provide a non-empty facts/1 ledger.');
  if (gazetteer.schema !== 'clickvideo.gazetteer/1' || !Array.isArray(gazetteer.places)) issues.push('Invalid gazetteer/1.');
  for (const p of list(gazetteer.places)) {
    const [x, y] = list(p?.lonlat);
    if (!text(p?.id) || places.has(p.id) || p.verified === false || !Number.isFinite(x) || Math.abs(x) > 180 || !Number.isFinite(y) || Math.abs(y) > 90) {
      issues.push('Invalid, unverified or duplicate place: ' + p?.id);
    } else places.add(p.id);
  }
  for (const f of facts) {
    if (!text(f?.id) || ids.has(f.id) || !text(f.claim)) { issues.push('Each fact needs a unique id and claim.'); continue; }
    ids.add(f.id);
    const sources = list(f.sources).filter(s => text(s?.title) && text(s?.publisher) && /^https?:\/\/[^\s/]+/i.test(s.url));
    const unique = key => new Set(sources.map(s => s[key].trim().toLowerCase())).size;
    if (!sources.length || sources.length !== list(f.sources).length) issues.push(f.id + ': sources need title, publisher and URL.');
    if (f.confidence === 'high' && Math.min(unique('publisher'), unique('url')) < 2) issues.push(f.id + ': high confidence needs two independent sources.');
    if (!['high', 'medium', 'low'].includes(f.confidence)) issues.push(f.id + ': missing or invalid confidence.');
    if (f.places != null && !Array.isArray(f.places)) issues.push(f.id + ': places must be an array.');
    for (const place of list(f.places)) if (!places.has(place)) issues.push(f.id + ': missing place ' + place);
  }
  for (const topic of brief.mustInclude) {
    if (!facts.some(f => (text(f?.claim) && f.claim.includes(topic)) || list(f?.covers).includes(topic))) issues.push('Missing fact for ' + topic);
  }
  return issues;
}

export function checkScript(project, ledger, gazetteer, brief) {
  const issues = [], seen = new Set(), facts = new Map(ledger.facts.map(f => [f.id, f]));
  let count = 0, chars = 0, chinese = 0;
  for (const block of project.script.blocks) {
    const { cues, plainText } = parseNarrationMarkup(block.text);
    const refs = list(block.factRefs).map(id => facts.get(id));
    if (!plainText || !cues.length || seen.has(block.id) || new Set(cues.map(c => c.id)).size !== cues.length) issues.push(block.id + ': require narration, unique block id and unique [cue:id] markers.');
    seen.add(block.id);
    if (refs.includes(undefined)) issues.push(block.id + ': unknown factRefs.');
    const evidence = JSON.stringify(refs.filter(Boolean).map(f => [f.claim, f.date, f.value]));
    for (const token of plainText.match(/\d+(?:\.\d+)?/g) || []) {
      if (!evidence.match(/\d+(?:\.\d+)?/g)?.includes(token)) issues.push(block.id + ': missing numeric fact for ' + token);
    }
    for (const p of gazetteer.places) {
      const names = [p.names?.display, p.names?.historic, p.names?.modern, ...list(p.names?.aliases)];
      if (names.some(n => text(n) && plainText.includes(n)) && !refs.some(f => f?.places?.includes(p.id))) issues.push(block.id + ': missing fact for ' + p.id);
    }
    count += cues.length;
    chars += plainText.replace(/[\s\p{P}]/gu, '').length;
    chinese += (plainText.match(/\p{Script=Han}/gu) || []).length;
  }
  if (count * 4 < brief.durationTargetSec) issues.push('Need at least one cue per four seconds.');
  const dials = normalizeFilmDials(brief?.dials || project?.brief?.dials);
  const relaxedClock = dials && (dials.clock === 'reads' || dials.textPolicy === 'none');
  const minRate = relaxedClock ? 1.2 : 3.6;
  const maxRate = 4.6;
  const rate = chars / brief.durationTargetSec;
  if (chinese > chars / 2 && (rate < minRate || rate > maxRate)) issues.push(`Chinese narration must average ${minRate}–${maxRate} characters/s.`);
  const audit = auditBriefJargon({ brief: project.brief, script: project.script });
  for (const hit of audit.jargonWarnings) issues.push(hit.message);
  const gov = auditScriptGovernance({ brief: { ...project.brief, ...brief }, script: project.script, ledger });
  for (const err of gov.errors) issues.push(err);
  return issues;
}

function intervalCoveredByHold(t0, t1, holds) {
  if (!holds.length) return false;
  const mid = (t0 + t1) / 2;
  return holds.some((h) => mid >= h.startMs && mid <= h.endMs);
}

export function checkStoryboard(board, project, genre, ledger, brief = null) {
  const issues = [], ids = new Set(), shots = list(board.shots);
  const blocks = new Map(project.script.blocks.map(b => [b.id, parseNarrationMarkup(b.text)]));
  const covered = new Set(), allowed = new Set(ledger.facts.filter(f => f.onScreenAllowed !== false).map(f => f.id));
  if (board.schema !== 'clickvideo.storyboard/1' || board.fps !== project.canvas.fps) issues.push('Expected storyboard/1 with project fps.');
  const dials = normalizeFilmDials(brief?.dials || project?.brief?.dials);
  const singleAxisContinuity = dials?.continuity === 'one-shape' || dials?.continuity === 'journey';
  const sources = new Map(project.tracks.visual.map(s => [s.id, captureKind(s)]));
  const continuous = shot => sources.get(shot?.captureId) === 'continuous';
  const native = shots.length && shots.every(s => ['desktop','continuous'].includes(sources.get(s?.captureId)));
  if (!native && !singleAxisContinuity && sizes.some(size => !shots.some(s => s?.shotSize === size))) issues.push('Include establishing, medium and close shots.');
  for (const [i, shot] of shots.entries()) {
    const id = shot?.id, block = blocks.get(shot?.blockId);
    if (!projectKey(id) || ids.has(id) || !block || !Number.isInteger(shot.durationMs) || shot.durationMs <= 0) {
      issues.push('Invalid shot id, blockId or durationMs at index ' + i); continue;
    }
    ids.add(id);
    if (!singleAxisContinuity && (!text(shot.shotSize) || (i >= 2 && shots[i-1]?.shotSize === shot.shotSize && shots[i-2]?.shotSize === shot.shotSize))) issues.push(id + ': vary the shot size.');
    const camera = list(shot.camera), actions = list(shot.actions), labels = list(shot.onScreenText);
    const designedHold = shot.designedHold === true;
    const rawHolds = list(shot.designedHolds).filter((h) => h && Number.isFinite(Number(h.startMs)) && Number.isFinite(Number(h.endMs)) && Number(h.endMs) > Number(h.startMs))
      .map((h) => ({ startMs: Number(h.startMs), endMs: Number(h.endMs) }));
    const blockObj = project.script.blocks.find((b) => b.id === shot?.blockId);
    if (Array.isArray(blockObj?.designedHolds)) {
      for (const h of blockObj.designedHolds) rawHolds.push({ startMs: Number(h.startMs), endMs: Number(h.endMs) });
    }
    if (Number(blockObj?.breathAfterMs) > 0 && shot.durationMs > Number(blockObj.breathAfterMs)) {
      rawHolds.push({ startMs: shot.durationMs - Number(blockObj.breathAfterMs), endMs: shot.durationMs });
    }
    if (camera.some(k => !genre.shotGrammar.cameraOps.includes(k?.op))) issues.push(id + ': unsupported camera op.');
    if (!continuous(shot) && !designedHold && !rawHolds.length && !camera.some(k => k?.op && k.op !== 'hold') && !actions.some(a => /^(route\.play|move|follow|travel|pan)$/.test(a?.do))) issues.push(id + ': missing camera or subject movement.');
    if (i < shots.length - 1 && !genre.shotGrammar.transitions.includes(shot.transitionOut?.type || 'cut')) issues.push(id + ': disallowed transition.');
    const times = [0, shot.durationMs];
    for (const event of [...camera, ...actions, ...labels]) {
      const cue = block.cues.find(c => c.id === event?.cue);
      if (event?.cue && !cue) issues.push(id + ': unknown cue ' + event.cue);
      if (cue && !labels.includes(event)) covered.add(shot.blockId + ':' + cue.id);
      const at = event?.at ?? event?.atMs ?? (cue && shot.durationMs * cue.charOffset / Math.max(1, block.plainText.length));
      if (at == null && labels.includes(event)) continue;
      if (!Number.isFinite(at) || at < 0 || at > shot.durationMs) issues.push(id + ': invalid beat time.');
      else times.push(at);
    }
    times.sort((a,b) => a-b);
    if (!continuous(shot) && times.some((t,j) => {
      if (j === 0) return false;
      const gap = t - times[j - 1];
      if (gap <= 3000) return false;
      if (designedHold && gap <= 6500) return false;
      if (intervalCoveredByHold(times[j - 1], t, rawHolds) && gap <= 6500) return false;
      return true;
    })) issues.push(id + ': beat gap exceeds 3000ms.');
    for (const label of labels) {
      if (!text(label?.text) || [...label.text].length > genre.text.maxCharsPerLabel) issues.push(id + ': invalid label length.');
      if ((label?.factRef || /\d/.test(label?.text)) && !allowed.has(label?.factRef)) issues.push(id + ': missing or prohibited label factRef.');
    }
    issues.push(...checkShotDesign(shot));
  }
  for (const [id, block] of blocks) for (const cue of block.cues) if (!covered.has(id + ':' + cue.id)) issues.push('Uncovered cue: ' + id + ':' + cue.id);
  return issues;
}

export function checkSceneSource(source, genre) {
  const issues = [];
  for (const api of genre.bans.api) if (new RegExp('\\b' + api + '\\b').test(source)) issues.push('GENRE-001: ' + api);
  if (genre.id !== 'history-documentary') return issues;
  if (/\bshadowBlur\b[\s'"\]]*=(?!=)\s*(?!0(?:\.0+)?\s*[;,}])\S|backdrop-filter\s*:\s*blur/i.test(source)) issues.push('GENRE-001: blur');
  const coordinates = source.split('\n').filter(line => !line.includes('// @screen-space')).join('\n');
  if ((coordinates.match(/\[\s*-?\d+(?:\.\d+)?\s*,\s*-?\d+(?:\.\d+)?\s*\]/g) || []).length >= 3) issues.push('CARTO-001: hardcoded coordinates');
  return issues;
}

export { requiredMetrics, checkReport } from './production-qa.mjs';

export function checkColdRead(report, qaHash) {
  const weights = [10, 15, 15, 15, 10, 10, 10, 5, 5, 5];
  const scores = list(report.scores);
  if (report.qaHash !== qaHash || !text(report.reviewer) || scores.length !== weights.length || scores.some(s => !Number.isFinite(s) || s < 6 || s > 10)) return ['Provide current qaHash, independent reviewer and ten scores in [6,10].'];
  const score = scores.reduce((total, s, i) => total + weights[i] * s, 0) / 10;
  return score >= 80 ? [] : ['Cold read score ' + score + ' is below 80.'];
}
