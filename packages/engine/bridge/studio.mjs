import { existsSync, readFileSync, readdirSync, statSync, mkdirSync } from 'node:fs';
import { dirname, extname, join, resolve, relative, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { renderProjectWithCards } from '../../core/render-project.js';
import { prepareExportFrames } from '../../core/export-safety.js';
import { buildTimeline } from '../../core/motion-engine.js';
import { normalizeDirector } from '../../core/director.js';
import { toggleTimeCut } from '../../core/time-edits.js';
import { readProject, readProjectFrames, resolveProjectAsset, writeAsset, atomicWrite } from '../workspace.mjs';
import { renderRedactedFrame } from '../raster.mjs';
import { createAssetHost } from '../render/asset-host.mjs';
import { mixProjectAudio } from '../render/audio-mixer.mjs';
import { audioWaveform } from '../render/waveform.mjs';
import { probeMedia, runMediaCommand } from '../render/media.mjs';
import { listVisualSkills, addPresetSceneChecked, addCodeSceneChecked } from '../scenes.mjs';
import { importUserBgm, importUserSkill, importUserStyleSkill, listAllStyleSkills, listBgmTracks, resolveBgmFile } from '../assets-library.mjs';
import { applyStylePresetToProject } from '../style-resolver.mjs';
import { createProject, ENERGY_LEVELS, normalizeBrief, normalizeScoreConfig } from '../../core/model.js';
import { setScriptBlocks, setTeleprompterScript, planCameraClusters, updateInputStep, setWebcamLayout, setBgmAndSfx } from '../editing.mjs';
import { selectBestCoverFrames } from '../cover-engine/index.mjs';
import { mattePortrait } from '../cover-engine/matting.mjs';
import { readUserConfig, writeUserConfig } from '../config/index.mjs';
import { MODNET, ensureModel } from '../models.mjs';
import { ensureSenseVoice, SENSEVOICE } from '../ai-router/asr.mjs';
import { articlePackage } from '../render/deliverables.mjs';
import { synthesizeText } from '../ai-router/tts.mjs';
import { getDashScopeVoiceCatalog } from '../ai-router/dashscope-voices.mjs';
import { attachDubbingTake } from '../dubbing.mjs';
import { exportInteractiveHtml } from '../../core/html-exporter.js';
import { auditSceneMotion, openStage } from '../render/stage-composer.mjs';
import { auditProjectAudio } from '../render/audio-audit.mjs';
import { runDeliveredVideoQa } from '../render/pixel-qa.mjs';
import { auditScriptGovernance, renderScriptReviewMarkdown } from '../script-audit.mjs';
import { cloneStyleFromReferences } from '../style-clone.mjs';
import { applySplitTakeToProject } from '../ai-router/split-take.mjs';
import { applyTelemetryPlan } from '../telemetry-planner.mjs';
import { addReviewNote, resolveReviewNote, deleteReviewNote, formatReviewNotesPrompt } from '../review-notes.mjs';
import { buildProjectSnapshotMarkdown } from '../project-snapshot.mjs';
import { listArtAssets } from '../art-pipeline.mjs';
import { list3dAssets } from '../models-3d-library.mjs';
import { detectBlender } from '../render/blender-runner.mjs';
import { auditProduction, updateCreativeDecision, gateStatus, submitGateArtifact, approveGate } from '../production.mjs';
import { planStoryBrief } from '../story-brief.mjs';
import { runDoctor } from '../doctor.mjs';
import { autoRecorder } from '../auto-recorder/index.mjs';
import { writeProject } from '../workspace.mjs';
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.json': 'application/json' };
function applyStyleAction(dir, options = {}) {
  const { project, projectDir } = readProject(dir);
  const { project: next, style } = applyStylePresetToProject(project, options);
  const saved = writeProject(projectDir, next, { expectedRevision: options.expectedRevision, updatedBy: options.updatedBy || 'studio' });
  return { project: saved, style };
}
function configureScoreAction(dir, options = {}) {
  const { project, projectDir } = readProject(dir);
  const merged = normalizeScoreConfig({ ...(project.tracks.audio.score || {}), ...options });
  project.tracks.audio.score = merged;
  if (options.sceneEnergyLevels && typeof options.sceneEnergyLevels === 'object') {
    for (const s of project.tracks.visual) {
      const lvl = options.sceneEnergyLevels[s.id];
      if (ENERGY_LEVELS.includes(lvl)) s.energyLevel = lvl;
    }
  }
  const saved = writeProject(projectDir, createProject(project), { expectedRevision: options.expectedRevision, updatedBy: options.updatedBy || 'studio' });
  return { project: saved, score: saved.tracks.audio.score };
}
function updateBriefDialsAction(dir, options = {}) {
  const { project, projectDir } = readProject(dir);
  if (options.expectedRevision !== undefined && options.expectedRevision !== project.revision) {
    throw new Error('The project changed. Reload before editing.');
  }
  const mergedBrief = normalizeBrief({
    ...(project.brief || {}),
    ...(options.brief && typeof options.brief === 'object' ? options.brief : {}),
    ...(options.dials ? { dials: { ...(project.brief?.dials || {}), ...options.dials } } : {}),
    ...(options.thesis !== undefined ? { thesis: options.thesis } : {}),
    ...(options.endingTakeaway !== undefined ? { endingTakeaway: options.endingTakeaway } : {}),
    ...(options.coreMetaphor !== undefined ? { coreMetaphor: options.coreMetaphor } : {}),
    ...(options.mustInclude !== undefined ? { mustInclude: options.mustInclude } : {}),
    ...(options.mustAvoid !== undefined ? { mustAvoid: options.mustAvoid } : {}),
    ...(options.outOfScope !== undefined ? { outOfScope: options.outOfScope } : {}),
    ...(options.spokenTerms !== undefined ? { spokenTerms: options.spokenTerms } : {}),
    ...(options.audience !== undefined ? { audience: options.audience } : {}),
    ...(options.strictScriptCoverage !== undefined ? { strictScriptCoverage: options.strictScriptCoverage } : {}),
  });
  const saved = writeProject(projectDir, createProject({ ...project, brief: mergedBrief }), {
    expectedRevision: project.revision,
    updatedBy: options.updatedBy || 'studio',
  });
  return { project: saved, brief: saved.brief };
}
function auditScriptAction(dir) {
  const { project, projectDir } = readProject(dir);
  const audit = auditScriptGovernance({ brief: project.brief || {}, script: project.script || {} });
  const markdown = renderScriptReviewMarkdown({
    brief: project.brief || {},
    script: project.script || {},
    errors: audit.errors,
    warnings: audit.warnings,
    metrics: audit.metrics,
  });
  atomicWrite(resolveProjectAsset(projectDir, 'production/script-review.md'), Buffer.from(markdown, 'utf8'));
  return { ok: !audit.errors.length, ...audit, markdown };
}
async function cloneStyleAction(dir, options = {}) {
  const { projectDir } = readProject(dir);
  const inputs = (Array.isArray(options.images) ? options.images : []).slice(0, 4);
  if (!inputs.length) throw new Error('Upload 1 to 4 reference images to clone a style.');
  const refDir = resolveProjectAsset(projectDir, 'production/style-refs');
  mkdirSync(refDir, { recursive: true });
  const savedPaths = [];
  for (let i = 0; i < inputs.length; i += 1) {
    const item = typeof inputs[i] === 'string' ? { dataUrl: inputs[i] } : inputs[i];
    const match = /^data:image\/(png|jpe?g|webp);base64,([\s\S]+)$/i.exec(item?.dataUrl || '');
    if (!match) throw new Error('Reference images must be PNG, JPEG, or WebP.');
    const bytes = Buffer.from(match[2], 'base64');
    if (!bytes.length || bytes.length > 12 * 1024 * 1024) throw new Error('Each reference image must be under 12MB.');
    const ext = match[1].toLowerCase() === 'jpeg' ? 'jpg' : match[1].toLowerCase();
    const outPath = join(refDir, `ref_${Date.now()}_${i}.${ext}`);
    atomicWrite(outPath, bytes);
    savedPaths.push(outPath);
  }
  const safeId = String(options.styleId || `cloned-${randomUUID().slice(0, 6)}`)
    .toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-|-$/g, '').slice(0, 48) || `cloned-${randomUUID().slice(0, 6)}`;
  const cloned = await cloneStyleFromReferences(savedPaths, {
    styleId: safeId,
    name: options.name || 'Cloned Reference Style',
    configDir: options.configDir,
    applyToProjectPath: projectDir,
  });
  return {
    ...cloned,
    styles: listAllStyleSkills({ configDir: options.configDir }),
    project: readProject(projectDir).project,
  };
}
async function splitTakeAction(dir, options = {}) {
  const { projectDir } = readProject(dir);
  const audioPath = options.audioSrc ? resolveProjectAsset(projectDir, options.audioSrc) : options.audioPath;
  if (!audioPath) throw new Error('Provide audioSrc from the project workspace.');
  return applySplitTakeToProject(dir, {
    audioPath,
    transcriptWords: options.transcriptWords,
    alignTimeline: options.alignTimeline !== false,
  });
}
function toggleTranscriptCutAction(dir, options = {}) {
  const { project, projectDir } = readProject(dir);
  if (options.expectedRevision !== undefined && options.expectedRevision !== project.revision) {
    throw new Error('The project changed. Reload before editing.');
  }
  const cuts = toggleTimeCut(project.director?.timelineCuts || [], options.startMs, options.endMs, options.reason || 'transcript');
  const next = createProject({
    ...project,
    director: normalizeDirector({ ...(project.director || {}), timelineCuts: cuts }),
  });
  const saved = writeProject(projectDir, next, { expectedRevision: project.revision, updatedBy: options.updatedBy || 'studio' });
  return { project: saved, timelineCuts: saved.director?.timelineCuts || [] };
}
function clearTranscriptCutsAction(dir, options = {}) {
  const { project, projectDir } = readProject(dir);
  if (options.expectedRevision !== undefined && options.expectedRevision !== project.revision) {
    throw new Error('The project changed. Reload before editing.');
  }
  const cuts = options.onlyTranscript === false
    ? []
    : (project.director?.timelineCuts || []).filter((c) => c.reason !== 'transcript');
  const next = createProject({
    ...project,
    director: normalizeDirector({ ...(project.director || {}), timelineCuts: cuts }),
  });
  const saved = writeProject(projectDir, next, { expectedRevision: project.revision, updatedBy: options.updatedBy || 'studio' });
  return { project: saved, timelineCuts: saved.director?.timelineCuts || [] };
}
function latestExportMp4(projectDir) {
  const exportsDir = join(projectDir, 'exports');
  if (!existsSync(exportsDir)) return null;
  const candidates = readdirSync(exportsDir)
    .filter((name) => name.toLowerCase().endsWith('.mp4'))
    .map((name) => {
      const full = join(exportsDir, name);
      return { full, mtimeMs: statSync(full).mtimeMs };
    })
    .sort((a, b) => b.mtimeMs - a.mtimeMs);
  return candidates[0]?.full || null;
}
function pngDataUrl(filePath) {
  if (!existsSync(filePath)) return null;
  return `data:image/png;base64,${readFileSync(filePath).toString('base64')}`;
}
const ACTIONS = { set_script_blocks: setScriptBlocks, set_teleprompter_script: setTeleprompterScript, plan_camera_clusters: planCameraClusters,
  update_input_step: updateInputStep, set_webcam_layout: setWebcamLayout, set_bgm_and_sfx: setBgmAndSfx, add_preset_scene: addPresetSceneChecked, add_code_scene: addCodeSceneChecked,
  apply_style_preset: applyStyleAction, configure_score: configureScoreAction, plan_story_brief: (dir, options) => planStoryBrief(dir, options, options),
  audit_production: auditProduction, update_creative_decision: updateCreativeDecision,
  gate_status: gateStatus, submit_gate_artifact: submitGateArtifact, approve_gate: approveGate,
  promote_steps: (dir, options) => autoRecorder.promoteStepsToCaptures(dir, options),
  update_brief_dials: updateBriefDialsAction,
  audit_script: auditScriptAction,
  clone_style: cloneStyleAction,
  split_take: splitTakeAction,
  toggle_transcript_cut: toggleTranscriptCutAction,
  clear_transcript_cuts: clearTranscriptCutsAction,
  plan_telemetry: applyTelemetryPlan,
  add_review_note: (dir, options) => addReviewNote(dir, options.note || options, options),
  resolve_review_note: (dir, options) => resolveReviewNote(dir, options.noteId || options.id, { resolved: options.resolved !== false, ...options }),
  delete_review_note: (dir, options) => deleteReviewNote(dir, options.noteId || options.id, options) };
export function createStudioService({ studioDir = join(ROOT, 'packages/studio-app/dist'), configDir, projectPath }) {
  const sessions = new Map(), audioCache = new Map(), htmlPreviews = new Map(), thumbnails = new Map();
  let thumbnailWork = Promise.resolve();
  function staticFile(req, res, url) {
    if (req.method !== 'GET' || url.pathname.startsWith('/v1/') || url.pathname === '/health') return false;
    const preview = htmlPreviews.get(url.pathname); if (preview && preview.expires > Date.now()) { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Security-Policy': "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; media-src data:; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'" }); res.end(preview.html); return true; }
    const root = resolve(studioDir), path = resolve(root, `.${decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname)}`), rel = relative(root, path);
    if (isAbsolute(rel) || rel.startsWith('..') || !existsSync(path) || !statSync(path).isFile() || !TYPES[extname(path)]) return false;
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: http://127.0.0.1:*; media-src 'self' data: blob: http://127.0.0.1:*; connect-src 'self' http://127.0.0.1:* ws://127.0.0.1:*; frame-src http://127.0.0.1:*; font-src 'self' data:; object-src 'none'; base-uri 'none'; form-action 'none'");
    res.writeHead(200, { 'Content-Type': TYPES[extname(path)], 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' }); res.end(readFileSync(path)); return true;
  }
  async function route(req, res, url, { body, send, origin }) {
    if (url.pathname === '/v1/mcp/config' && req.method === 'GET') { send(res, 200, { mcpServers: { clickvideo: { command: process.execPath, args: [join(ROOT, 'mcp/server.mjs')], env: { CLICKVIDEO_CONFIG_DIR: configDir } } } }); return true; }
    if (url.pathname === '/v1/doctor' && req.method === 'GET') { send(res, 200, await runDoctor({ configDir, probeEncoders: true })); return true; }
    if (url.pathname === '/v1/skills' && req.method === 'GET') { send(res, 200, { skills: listVisualSkills({ configDir }) }); return true; }
    if ((url.pathname === '/v1/assets/styles' || url.pathname === '/v1/styles') && req.method === 'GET') {
      send(res, 200, { styles: listAllStyleSkills({ configDir }) }); return true;
    }
    if ((url.pathname === '/v1/assets/styles/import' || url.pathname === '/v1/styles/import') && req.method === 'POST') {
      const input = await body(req);
      const style = importUserStyleSkill({ configDir, id: input.id, style: input.style || {}, tokensCss: input.tokensCss || '', backdropJs: input.backdropJs || '', styleMd: input.styleMd || '' });
      send(res, 201, { style, styles: listAllStyleSkills({ configDir }) }); return true;
    }
    if (url.pathname === '/v1/assets/art' && req.method === 'GET') {
      send(res, 200, { assets: listArtAssets({ configDir }) }); return true;
    }
    if (url.pathname === '/v1/assets/models-3d' && req.method === 'GET') {
      send(res, 200, { models: list3dAssets({ configDir }) }); return true;
    }
    if (url.pathname === '/v1/blender/status' && req.method === 'GET') {
      send(res, 200, detectBlender()); return true;
    }
    if (url.pathname === '/v1/skills/import' && req.method === 'POST') {
      const input = await body(req);
      const skill = importUserSkill({ configDir, id: input.id, manifest: input.manifest || {}, source: input.source, assets: input.assets || [] });
      send(res, 201, { skill, skills: listVisualSkills({ configDir }) }); return true;
    }
    if (url.pathname === '/v1/bgm' && req.method === 'GET') { send(res, 200, { tracks: await listBgmTracks({ configDir }) }); return true; }
    if (url.pathname === '/v1/bgm/import' && req.method === 'POST') {
      const input = await body(req);
      const data = /^data:audio\/[a-z0-9.+-]+(?:;[^;]+)?;base64,([\s\S]+)$/i.exec(input.dataUrl || '');
      if (!data) throw new Error('Import an audio file (MP3, WAV, OGG, M4A, FLAC).');
      const track = await importUserBgm({ configDir, name: input.name || 'track.mp3', bytes: Buffer.from(data[1], 'base64'), mood: input.mood, bpm: input.bpm });
      send(res, 201, { track, tracks: await listBgmTracks({ configDir }) }); return true;
    }
    const bgmAudio = /^\/v1\/bgm\/([^/]+)\/audio$/.exec(url.pathname);
    if (bgmAudio && req.method === 'GET') {
      const resolved = await resolveBgmFile(decodeURIComponent(bgmAudio[1]), { configDir });
      const mime = { '.wav': 'audio/wav', '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.m4a': 'audio/mp4', '.flac': 'audio/flac' }[extname(resolved.filePath).toLowerCase()] || 'audio/wav';
      res.writeHead(200, { 'Content-Type': mime, 'Cache-Control': 'private, max-age=120', 'X-Content-Type-Options': 'nosniff' });
      res.end(readFileSync(resolved.filePath)); return true;
    }
    if (url.pathname === '/v1/settings/tts-voices' && req.method === 'GET') {
      send(res, 200, getDashScopeVoiceCatalog()); return true;
    }
    if (url.pathname === '/v1/settings/tts-test' && req.method === 'POST') {
      const input = await body(req), dir = join(configDir, 'preview-storage'); mkdirSync(dir, { recursive: true });
      const opts = {
        configDir,
        ...(input.provider ? { provider: input.provider } : {}),
        ...(input.model ? { model: input.model } : {}),
        ...(input.voice ? { voice: input.voice } : {}),
        ...(input.rolePreset !== undefined ? { rolePreset: input.rolePreset } : {}),
        ...(input.instructions !== undefined ? { instructions: input.instructions } : {}),
        ...(input.languageHints !== undefined ? { languageHints: input.languageHints } : {}),
        ...(input.speed !== undefined ? { speed: Number(input.speed) } : {}),
        ...(input.enableSsml !== undefined ? { enableSsml: Boolean(input.enableSsml) } : {}),
      };
      const result = await synthesizeText(dir, String(input.text || '你好，欢迎体验富有磁性的自然语音演播。').slice(0, 300), opts);
      const ext = extname(result.src).toLowerCase();
      const mime = ext === '.mp3' ? 'audio/mpeg' : ext === '.ogg' ? 'audio/ogg' : 'audio/wav';
      send(res, 200, {
        durationMs: result.durationMs,
        voice: result.voice || '',
        model: result.model || '',
        rolePreset: result.rolePreset || '',
        audio: `data:${mime};base64,${readFileSync(resolveProjectAsset(dir, result.src)).toString('base64')}`,
      });
      return true;
    }
    if (url.pathname === '/v1/settings/models' && req.method === 'GET') { send(res, 200, { models: [{ id: MODNET.id, name: '人像抠图 MODNet', size: MODNET.size, installed: existsSync(join(configDir, 'models', MODNET.filename)) }, { id: SENSEVOICE.id, name: 'SenseVoice 离线字幕', installed: existsSync(join(configDir, 'models', SENSEVOICE.id, 'model.int8.onnx')) }] }); return true; }
    if (url.pathname === '/v1/settings/models' && req.method === 'POST') { const input = await body(req); if (input.id === MODNET.id) await ensureModel(MODNET, { configDir }); else if (input.id === SENSEVOICE.id) await ensureSenseVoice({ configDir }); else throw new Error('Unknown model.'); send(res, 200, { ok: true }); return true; }
    if (url.pathname === '/v1/settings/portraits' && req.method === 'GET') { send(res, 200, { portraits: readUserConfig(configDir).stylePresets.brandKit.portraitLibrary }); return true; }
    if (url.pathname === '/v1/settings/portraits' && req.method === 'POST') {
      const input = await body(req), data = /^data:image\/(?:png|jpe?g|webp);base64,([\s\S]+)$/.exec(input.dataUrl || ''); if (!data) throw new Error('Upload a PNG, JPEG or WebP portrait.');
      const bytes = Buffer.from(data[1], 'base64'); if (!bytes.length || bytes.length > 24 * 1024 * 1024) throw new Error('Portrait must be under 24MB.');
      const { createCanvas, loadImage } = await import('@napi-rs/canvas'), image = await loadImage(bytes); if (image.width * image.height > 24000000) throw new Error('Portrait exceeds the pixel limit.');
      const library = join(configDir, 'portrait-library'); mkdirSync(library, { recursive: true }); const id = `portrait_${randomUUID().replaceAll('-', '')}`, src = `covers/assets/${id}.png`;
      const canvas = createCanvas(image.width, image.height); canvas.getContext('2d').drawImage(image, 0, 0); atomicWrite(resolveProjectAsset(library, src), await canvas.encode('png'));
      const matte = await mattePortrait(library, src, { configDir }), config = readUserConfig(configDir), row = { id, name: String(input.name || '个人形象').slice(0, 80), emotion: String(input.emotion || '自然').slice(0, 40), src: matte.src };
      writeUserConfig({ stylePresets: { brandKit: { portraitLibrary: [...config.stylePresets.brandKit.portraitLibrary, row] } } }, { configDir, expectedRevision: config.revision }); send(res, 201, row); return true;
    }
    const portrait = /^\/v1\/settings\/portraits\/([\w-]+)$/.exec(url.pathname);
    if (portrait && req.method === 'GET') { const row = readUserConfig(configDir).stylePresets.brandKit.portraitLibrary.find((item) => item.id === portrait[1]); if (!row) throw new Error('Portrait not found.'); res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'private, max-age=300' }); res.end(readFileSync(resolveProjectAsset(join(configDir, 'portrait-library'), row.src))); return true; }
    if (portrait && req.method === 'DELETE') { const config = readUserConfig(configDir); writeUserConfig({ stylePresets: { brandKit: { portraitLibrary: config.stylePresets.brandKit.portraitLibrary.filter((item) => item.id !== portrait[1]) } } }, { configDir, expectedRevision: config.revision }); send(res, 200, { ok: true }); return true; }
    const syncStage = /^\/v1\/stage-sessions\/([\w-]+)\/sync$/.exec(url.pathname);
    if (syncStage && req.method === 'POST') {
      const session = sessions.get(syncStage[1]);
      if (!session) throw Object.assign(new Error('Stage session not found.'), { status: 404 });
      const dir = projectPath(session.projectId), info = readProject(dir), project = renderProjectWithCards(info.project);
      if (!project.tracks.visual.length) throw new Error('Add a scene before syncing the preview.');
      const safe = await prepareExportFrames(project, readProjectFrames(info), { renderFrame: renderRedactedFrame, transformAll: true });
      session.host.update(safe.session, safe.frames);
      session.expires = Date.now() + 3600000;
      send(res, 200, { ok: true, revision: info.project.revision, durationMs: buildTimeline(project).totalMs });
      return true;
    }
    const release = /^\/v1\/stage-sessions\/([\w-]+)$/.exec(url.pathname);
    if (release && req.method === 'DELETE') { const session = sessions.get(release[1]); if (session) { sessions.delete(release[1]); await session.host.close(); } send(res, 200, { ok: true }); return true; }
    const match = /^\/v1\/projects\/([\w-]+)\/(stage-session|thumbnail|waveform|audio-preview|scene-source|actions|import-asset|cover-sources|article|use-portrait|dubbing-take|interactive-session|audit-scene|audit-audio|promote-steps|script-audit|snapshot|delivered-qa|review-prompt)$/.exec(url.pathname);
    if (!match) return false;
    const dir = projectPath(match[1]), resource = match[2], info = readProject(dir);
    if (resource === 'thumbnail' && req.method === 'GET') {
      if (!info.project.tracks.visual.length) { send(res, 404, { error: 'The project has no scene yet.' }); return true; }
      const key = `${info.project.projectId}:${info.project.revision}`;
      if (!thumbnails.has(key)) {
        const render = async () => {
          const capture = info.project.steps.find((step) => step.frame?.before);
          if (capture) { const safe = await prepareExportFrames(info.project, readProjectFrames(info), { renderFrame: renderRedactedFrame }); const data = safe.frames[capture.id]; if (data) return Buffer.from(data.split(',')[1], 'base64'); }
          const ratio = info.project.canvas.width / info.project.canvas.height, stage = await openStage(info, { width: 480, height: Math.round(480 / ratio) });
          try { await stage.seek(Math.min(stage.durationMs - .001, Math.max(0, stage.durationMs * .15))); return await stage.screenshot(); } finally { await stage.close(); }
        };
        const next = thumbnailWork.then(render); thumbnailWork = next.then(() => {}, () => {}); thumbnails.set(key, next);
        if (thumbnails.size > 24) thumbnails.delete(thumbnails.keys().next().value);
      }
      let bytes; try { bytes = await thumbnails.get(key); } catch (error) { thumbnails.delete(key); throw error; }
      res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'private, max-age=60' }); res.end(bytes); return true;
    }
    if (resource === 'interactive-session' && req.method === 'POST') { const safe = await prepareExportFrames(info.project, readProjectFrames(info), { renderFrame: renderRedactedFrame }), path = `/studio-preview/${randomUUID().replaceAll('-', '')}`; htmlPreviews.set(path, { html: exportInteractiveHtml(safe.session, { frames: safe.frames }), expires: Date.now() + 3600000 }); send(res, 200, { url: origin + path }); return true; }
    if (resource === 'dubbing-take' && req.method === 'POST') { const input = await body(req); send(res, 200, await attachDubbingTake(dir, input)); return true; }
    if (resource === 'cover-sources' && req.method === 'GET') { send(res, 200, await selectBestCoverFrames(dir, { configDir })); return true; }
    if (resource === 'article' && req.method === 'GET') { send(res, 200, await articlePackage(dir)); return true; }
    if (resource === 'use-portrait' && req.method === 'POST') { const input = await body(req), row = readUserConfig(configDir).stylePresets.brandKit.portraitLibrary.find((item) => item.id === input.id); if (!row) throw new Error('Portrait not found.'); const src = writeAsset(dir, 'covers/portraits', readFileSync(resolveProjectAsset(join(configDir, 'portrait-library'), row.src)), 'png', 'library'); send(res, 201, { src }); return true; }
    if (resource === 'stage-session' && req.method === 'POST') {
      const args = await body(req), project = renderProjectWithCards(info.project);
      if (!project.tracks.visual.length) throw new Error('Add a scene before opening the preview.');
      const safe = await prepareExportFrames(project, readProjectFrames(info), { renderFrame: renderRedactedFrame, transformAll: true });
      const ratio = project.canvas.width / project.canvas.height;
      const width = Math.round(Math.max(240, Math.min(1920, Number(args.width) || 1280)) / 2) * 2, height = Math.round(width / ratio / 2) * 2;
      const host = await createAssetHost({ ...info, configDir, project: safe.session, embed: { parentOrigin: req.headers.origin || origin, width, height } }, safe.frames);
      const id = `stage_${randomUUID().replaceAll('-', '')}`; sessions.set(id, { host, projectId: info.project.projectId, expires: Date.now() + 3600000 });
      send(res, 200, { id, stageUrl: host.stageUrl, origin: host.origin, revision: info.project.revision, durationMs: buildTimeline(project).totalMs }); return true;
    }
    if (resource === 'audit-scene' && req.method === 'GET') {
      const sceneId = url.searchParams.get('sceneId') || undefined;
      const report = await auditSceneMotion(dir, { sceneId, configDir });
      const { contactSheetBytes, ...rest } = report;
      send(res, 200, {
        ...rest,
        contactSheetDataUrl: contactSheetBytes ? `data:image/png;base64,${Buffer.from(contactSheetBytes).toString('base64')}` : null,
      });
      return true;
    }
    if (resource === 'audit-audio' && req.method === 'GET') {
      const report = await auditProjectAudio(dir, { configDir });
      const { spectrogramBytes, ...rest } = report;
      send(res, 200, {
        ...rest,
        spectrogramDataUrl: spectrogramBytes ? `data:image/png;base64,${Buffer.from(spectrogramBytes).toString('base64')}` : null,
      });
      return true;
    }
    if (resource === 'script-audit' && req.method === 'GET') {
      const audit = auditScriptGovernance({ brief: info.project.brief || {}, script: info.project.script || {} });
      const markdown = renderScriptReviewMarkdown({
        brief: info.project.brief || {},
        script: info.project.script || {},
        errors: audit.errors,
        warnings: audit.warnings,
        metrics: audit.metrics,
      });
      send(res, 200, { ok: !audit.errors.length, ...audit, markdown });
      return true;
    }
    if (resource === 'snapshot' && req.method === 'GET') {
      send(res, 200, buildProjectSnapshotMarkdown(dir, { writeFile: false }));
      return true;
    }
    if (resource === 'review-prompt' && req.method === 'GET') {
      const openCount = (info.project.reviewNotes || []).filter((n) => n.status !== 'resolved').length;
      send(res, 200, { prompt: formatReviewNotesPrompt(info.project, { projectPath: dir }), openCount });
      return true;
    }
    if (resource === 'delivered-qa' && req.method === 'GET') {
      const mp4 = latestExportMp4(dir);
      let report = null;
      if (url.searchParams.get('run') === '1' && mp4) {
        report = await runDeliveredVideoQa(mp4, { project: info.project });
      }
      const criticPath = join(dir, 'production', 'critic_pack.json');
      let criticPack = null;
      if (existsSync(criticPath)) {
        try { criticPack = JSON.parse(readFileSync(criticPath, 'utf8')); } catch {}
      }
      const hookSheetDataUrl = pngDataUrl(join(dir, 'production', 'hook_sheet.png'));
      const phone360SheetDataUrl = pngDataUrl(join(dir, 'production', 'phone_360_sheet.png'));
      send(res, 200, {
        available: Boolean(mp4 || criticPack || hookSheetDataUrl || phone360SheetDataUrl),
        videoSrc: mp4 ? relative(dir, mp4).replaceAll('\\', '/') : null,
        report,
        criticPack,
        hookSheetDataUrl,
        phone360SheetDataUrl,
      });
      return true;
    }
    if (resource === 'waveform' && req.method === 'GET') {
      const src = url.searchParams.get('src'); if (!/^(?:audio|camera|clips)\//.test(src || '')) throw new Error('Choose a local audio/video asset.');
      send(res, 200, await audioWaveform(resolveProjectAsset(dir, src), { bins: Number(url.searchParams.get('bins')) || 512 })); return true;
    }
    if (resource === 'audio-preview' && req.method === 'GET') {
      const key = `${info.project.projectId}:${info.project.revision}`;
      if (!audioCache.has(key)) {
        audioCache.set(key, mixProjectAudio({ project: renderProjectWithCards(info.project), projectDir: dir }));
        if (audioCache.size > 8) audioCache.delete(audioCache.keys().next().value);
      }
      let mix; try { mix = await audioCache.get(key); } catch (error) { audioCache.delete(key); throw error; }
      res.writeHead(200, { 'Content-Type': 'audio/wav', 'Cache-Control': 'private, max-age=60' }); res.end(readFileSync(mix.outputPath)); return true;
    }
    if (resource === 'scene-source' && req.method === 'GET') {
      const scene = info.project.tracks.visual.find((scene) => scene.id === url.searchParams.get('sceneId'));
      if (scene?.type !== 'code-scene' || !scene.entry) throw new Error('Choose a code scene.');
      send(res, 200, { source: readFileSync(resolveProjectAsset(dir, scene.entry), 'utf8') }); return true;
    }
    if (resource === 'actions' && req.method === 'POST') {
      const input = await body(req); if (!ACTIONS[input.tool]) throw new Error('Unsupported Studio action.');
      if (!Number.isInteger(input.expectedRevision)) throw new Error('expectedRevision is required.');
      const options = { ...input.args, expectedRevision: input.expectedRevision, configDir, updatedBy: 'studio' };
      const result = await ACTIONS[input.tool](dir, options); send(res, 200, result); return true;
    }
    if (resource === 'promote-steps' && req.method === 'POST') {
      const input = await body(req);
      send(res, 200, await autoRecorder.promoteStepsToCaptures(dir, { ...input, updatedBy: 'studio' }));
      return true;
    }
    if (resource === 'import-asset' && req.method === 'POST') {
      const input = await body(req), data = /^data:((?:image|audio|video)\/[a-z0-9.+-]+)(?:;codecs=[a-z0-9,._+-]+)?;base64,([\s\S]+)$/i.exec(input.dataUrl || '');
      if (!data) throw new Error('Import an image, audio or video file.');
      const bytes = Buffer.from(data[2], 'base64'); if (!bytes.length || bytes.length > 48 * 1024 * 1024) throw new Error('Media must be under 48MB.');
      const ext = String(input.name || '').split('.').at(-1).toLowerCase();
      const kinds = { voice: ['audio/voice', ['wav', 'mp3', 'm4a', 'ogg', 'webm']], bgm: ['audio/bgm', ['wav', 'mp3', 'm4a', 'ogg', 'flac']],
        camera: ['camera', ['webm', 'mp4']], clip: ['clips', ['mp4', 'webm']], cover: ['covers/assets', ['png', 'jpg', 'jpeg', 'webp']] };
      const kind = kinds[input.kind]; if (!kind || !kind[1].includes(ext)) throw new Error('Unsupported media format for this track.');
      let src = writeAsset(dir, kind[0], bytes, ext, input.kind);
      if (ext === 'webm') { const completed = `${kind[0]}/final_${randomUUID().replaceAll('-', '')}.webm`; await runMediaCommand('ffmpeg', ['-v', 'error', '-y', '-i', resolveProjectAsset(dir, src), '-c', 'copy', resolveProjectAsset(dir, completed)]); src = completed; }
      const media = input.kind === 'cover' ? {} : await probeMedia(resolveProjectAsset(dir, src));
      send(res, 201, { src, ...media }); return true;
    }
    return false;
  }
  const maintenance = setInterval(() => { for (const [id, session] of sessions) if (session.expires < Date.now()) { sessions.delete(id); session.host.close().catch(() => {}); } for (const [path, preview] of htmlPreviews) if (preview.expires < Date.now()) htmlPreviews.delete(path); }, 60000); maintenance.unref();
  return { staticFile, route, async close() { clearInterval(maintenance); await thumbnailWork; await Promise.allSettled([...sessions.values()].map((session) => session.host.close())); sessions.clear(); htmlPreviews.clear(); thumbnails.clear(); } };
}
