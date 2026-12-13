import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  ART_DIRECTIONS,
  AUDIENCE_PROFILES,
  ENERGY_LEVELS,
  GROUND_VARIANTS,
  SCENE_THEMES,
  TRANSITION_SFX,
  TRANSITION_TYPES,
  createProject,
  normalizeBrief,
  normalizeScoreConfig,
} from '../packages/core/model.js';
import { applyDirectorPatch, ASPECT_RATIOS, normalizeDirector, resolveAspectViewport } from '../packages/core/director.js';
import { normalizeTimeCuts, toggleTimeCut } from '../packages/core/time-edits.js';
import { buildProjectSnapshotMarkdown } from '../packages/engine/project-snapshot.mjs';
import { addReviewNote, deleteReviewNote, formatReviewNotesPrompt, listReviewNotes, resolveReviewNote } from '../packages/engine/review-notes.mjs';
import { applyTelemetryPlan } from '../packages/engine/telemetry-planner.mjs';
import { readProject, writeProject, createCheckpoint, restoreCheckpoint } from '../packages/engine/workspace.mjs';
import { readUserConfig, getUserPresets } from '../packages/engine/config/index.mjs';
import { getDashScopeVoiceCatalog } from '../packages/engine/ai-router/dashscope-voices.mjs';
import { setScriptBlocks, setTeleprompterScript, planCameraClusters, updateInputStep, setWebcamLayout, setBgmAndSfx, dubbingStatus } from '../packages/engine/editing.mjs';
import { listVisualSkills, addCodeSceneChecked, addPresetSceneChecked } from '../packages/engine/scenes.mjs';
import { listAllStyleSkills, listBgmTracks, resolveStyleSkill } from '../packages/engine/assets-library.mjs';
import { applyStylePresetToProject } from '../packages/engine/style-resolver.mjs';
import { initProduction, gateStatus, auditProduction, updateCreativeDecision, submitGateArtifact, approveGate, planningInputs, renderRoughCut, renderCapturePreview, GATES } from '../packages/engine/production.mjs';
import { streamlinedApprove, streamlinedPlan, streamlinedPreview, streamlinedRelease } from '../packages/engine/streamlined-workflow.mjs';
import { planStoryboard } from '../packages/engine/storyboard-planner.mjs';
import { inventory, documentAsset, searchAssets, reuseAsset } from '../packages/engine/project-assets.mjs';
import { desktopFlow } from '../packages/engine/desktop-flow.mjs';
import { GENRES } from '../packages/engine/genre-resolver.mjs';
import { planStoryBrief } from '../packages/engine/story-brief.mjs';
import { planRequest, sourceKinds } from '../packages/engine/production-planner.mjs';
import { captureKinds, visualModes } from '../packages/engine/visual-plan.mjs';
import { generateSceneArt, listArtAssets } from '../packages/engine/art-pipeline.mjs';
import { import3dAsset, list3dAssets } from '../packages/engine/models-3d-library.mjs';
import { renderBlenderShot } from '../packages/engine/render/blender-runner.mjs';
import { bridgeRequest, readRuntime } from '../packages/engine/bridge/client.mjs';
import { runDoctor } from '../packages/engine/doctor.mjs';
import { mediaResult, recorderFor } from './v2-tools.mjs';

const string = { type: 'string' };
const boolean = { type: 'boolean' };
const object = { type: 'object' };
const integer = { type: 'integer', minimum: 0 };
const number = (minimum, maximum) => ({ type: 'number', minimum, maximum });
const enumeration = (values) => ({ type: 'string', enum: values });
const common = { projectPath: string, expectedRevision: integer, configDir: string };

function v3Tool(name, description, properties = {}, required = [], annotations = {}) {
  return {
    name,
    description,
    inputSchema: { type: 'object', properties: { ...common, ...properties }, required },
    annotations: {
      readOnlyHint: Boolean(annotations.readOnly),
      destructiveHint: Boolean(annotations.destructive),
      idempotentHint: Boolean(annotations.readOnly),
      openWorldHint: Boolean(annotations.openWorld),
    },
  };
}

export const V3_TOOLS = [
  v3Tool(
    'project_inspect',
    'Inspect workspaces, projects, compact context snapshots, human review notes, environment doctor diagnostics, catalogs (presets, Qwen-Audio-3.1 voices, styles, visual skills, BGM, art, 3D models), or manage checkpoints.',
    {
      action: enumeration(['list', 'project', 'snapshot', 'review_notes', 'diagnose', 'doctor', 'catalog', 'checkpoint_create', 'checkpoint_restore']),
      dir: string,
      catalog: enumeration(['all', 'presets', 'styles', 'style_guide', 'visual_skills', 'bgm', 'art', 'models_3d']),
      status: enumeration(['all', 'open', 'resolved']),
      includeScriptAudit: boolean,
      includePrompt: boolean,
      styleId: string,
      label: string,
      checkpointId: string,
    },
    [],
    { readOnly: false },
  ),
  v3Tool(
    'project_configure',
    'Create/initialize a project (streamlined 3-checkpoint mode by default, or strict/draft) and configure style preset, brandOverride, aspectRatio, director styling (cursor, highlight, motion, caption, callout, backdrop, titleCards), score/BGM/SFX, camera, webcam, or step edits in one call.',
    {
      create: boolean,
      workspaceDir: string,
      title: string,
      description: string,
      genreId: enumeration(GENRES),
      mode: enumeration(['streamlined', 'strict', 'draft']),
      creative: enumeration(['creative/1']),
      aspectRatio: enumeration(['auto', '16:9', '9:16', '3:4', '1:1', '4:3']),
      theme: enumeration(SCENE_THEMES),
      canvas: object,
      styleId: string,
      brandOverride: object,
      dials: object,
      referenceImages: { type: 'array', maxItems: 4, items: string },
      cloneStyleId: string,
      cloneStyleName: string,
      syncScenes: boolean,
      syncCapture: boolean,
      syncScore: boolean,
      syncCaptions: boolean,
      director: object,
      cursor: object,
      highlight: object,
      motion: object,
      caption: object,
      callout: object,
      backdrop: object,
      titleCards: object,
      score: object,
      bgmPath: string,
      bgmTrackId: string,
      bgm: { type: 'array', items: object },
      volume: number(0, 1),
      duckingDb: number(-40, 0),
      sfx: object,
      sceneEnergyLevels: object,
      camera: object,
      webcam: object,
      step: object,
      reorderStep: object,
      inputStep: object,
      redaction: object,
      telemetryPlan: object,
      transcriptCuts: object,
      reviewNote: object,
      resolveReviewNoteId: string,
      deleteReviewNoteId: string,
    },
    [],
  ),
  v3Tool(
    'production_plan',
    'Read-only request planning (proposal, materials, directions), creative decision updates, story brief preview/submit, or storyboard drafting/review from bindings.',
    {
      request: { ...string, maxLength: 16000 },
      requirements: object,
      purposes: { type: 'array', items: enumeration(sourceKinds), maxItems: sourceKinds.length },
      research: { type: 'array', maxItems: 100, items: object },
      interpretation: object,
      creativeDecision: object,
      brief: object,
      bindings: { type: 'array', maxItems: 400, items: object },
      storyboard: object,
      auditScript: boolean,
    },
    [],
  ),
  v3Tool(
    'production_gate',
    'Check status, submit artifacts, run measured QA audit, or approve/reject streamlined checkpoints (plan, preview, release) or strict gates (G0..G8).',
    {
      action: enumeration(['status', 'submit', 'approve', 'reject', 'audit']),
      checkpoint: enumeration(['plan', 'preview', 'release']),
      gate: enumeration(GATES),
      artifact: object,
      brief: object,
      facts: { type: 'array', items: object },
      gazetteer: object,
      blocks: { type: 'array', items: object },
      cast: { type: 'array', items: object },
      bindings: { type: 'array', items: object },
      storyboard: object,
      lookdev: object,
      roughCut: boolean,
      render: boolean,
      preset: enumeration(['draft', 'master']),
      fps: { type: 'integer', enum: [24, 25, 30, 50, 60] },
      width: number(2, 7680),
      height: number(2, 7680),
      outputPath: string,
      reviewer: string,
      scores: { type: 'array', items: number(1, 10) },
      coldRead: object,
      external: object,
      confirmed: boolean,
      autoApprove: boolean,
      reject: boolean,
      note: string,
      renderHash: string,
      withCover: boolean,
      coverOptions: object,
      noCache: boolean,
      motionBlurSamples: { type: 'integer', minimum: 1, maximum: 8 },
      shutterAngle: number(0, 360),
      clipRange: { type: 'array', minItems: 2, maxItems: 2, items: number(0, 1800000) },
      deliveredQa: boolean,
    },
    ['projectPath'],
  ),
  v3Tool(
    'web_capture',
    'Capture real webpages as 16:9 semantic packs (decluttered DOM, normalized target regions, before/after interaction states, redacted element crops, optional interactive clip), promote existing extension/flow steps into V9 captures, or run browser flow/auth.',
    {
      action: enumeration(['pack', 'promote_steps', 'flow', 'step', 'auth', 'close']),
      url: string,
      cdpUrl: string,
      authProfile: string,
      sessionId: string,
      headless: boolean,
      keepOpen: boolean,
      viewport: object,
      colorScheme: enumeration(['dark', 'light', 'no-preference']),
      privacyMode: enumeration(['public-site', 'authenticated']),
      redactionMode: enumeration(['blur', 'pixelate', 'solid']),
      declutter: boolean,
      hideSelectors: { type: 'array', items: string },
      pages: { type: 'array', maxItems: 24, items: object },
      targets: { type: 'array', maxItems: 64, items: object },
      interactions: { type: 'array', maxItems: 16, items: object },
      stepIds: { type: 'array', items: string },
      prefix: string,
      clip: object,
      id: string,
      label: string,
      waitMs: number(0, 10000),
      scrollY: number(-100000, 100000),
      scrollToSelector: string,
      actions: { type: 'array', maxItems: 300, items: object },
      stepAction: object,
      authAction: enumeration(['open', 'save', 'close']),
      close: boolean,
    },
    [],
    { openWorld: true },
  ),
  v3Tool(
    'desktop_capture',
    'Control ClickVideo Desktop native recorder (selector, status, pause, resume, result, stop) or coordinate an active native take flow.',
    {
      action: enumeration(['recording', 'flow']),
      recordingAction: enumeration(['selector', 'status', 'pause', 'resume', 'result', 'stop']),
      scope: enumeration(['window', 'display', 'region']),
      sessionId: string,
      workflow: { type: 'array', maxItems: 100, items: object },
      flowId: string,
      index: integer,
      observation: { type: 'array', maxItems: 100, items: string },
      visible: boolean,
    },
    [],
  ),
  v3Tool(
    'scene_upsert',
    'Create, replace, or rework one or a batch of checked animated scenes (code-scene from source/sourcePath with captureRefs, preset skill, shot rework, or Blender shot) and return deterministic preview frames.',
    {
      kind: enumeration(['code', 'preset', 'rework', 'blender']),
      scenes: { type: 'array', maxItems: 30, items: object },
      source: { ...string, maxLength: 2097152 },
      sourcePath: string,
      skillId: string,
      captureRefs: { type: 'array', maxItems: 32, items: string },
      props: object,
      durationMs: number(1, 1800000),
      theme: string,
      index: integer,
      replaceSceneId: string,
      transition: object,
      groundVariant: enumeration(GROUND_VARIANTS),
      energyLevel: enumeration(ENERGY_LEVELS),
      chapterId: string,
      chapterTitle: string,
      audioLeadMs: number(0, 600),
      audioTailMs: number(0, 600),
      sfxTriggers: { type: 'array', maxItems: 64, items: object },
      assets: { type: 'array', maxItems: 100, items: object },
      shotId: string,
      issue: { type: 'array', maxItems: 100, items: string },
      hashes: { type: 'array', maxItems: 3, items: string },
      script: { ...string, maxLength: 524288 },
      scriptPath: string,
      frames: { type: 'integer', minimum: 1, maximum: 3600 },
      previewFrames: { type: 'array', maxItems: 12, items: integer },
      attachToTimeline: boolean,
    },
    ['projectPath'],
  ),
  v3Tool(
    'media_assets',
    'List project assets, document source/license provenance, search/reuse verified assets across projects, generate/attach 2.5D scene art, or import .glb 3D models.',
    {
      action: enumeration(['list', 'document', 'search', 'reuse', 'generate_art', 'import_3d']),
      kind: enumeration(['image', 'video', 'audio', 'model', 'geo', 'events']),
      offset: integer,
      limit: { type: 'integer', minimum: 1, maximum: 200 },
      src: string,
      digest: string,
      source: { type: 'array', maxItems: 100, items: string },
      license: { type: 'array', maxItems: 100, items: string },
      projectPaths: { type: 'array', maxItems: 32, items: string },
      query: string,
      sourceProjectPath: string,
      sourceRevision: integer,
      rightsConfirmed: boolean,
      prompt: string,
      name: string,
      artKind: enumeration(['sprite', 'backdrop']),
      artDirection: enumeration(ART_DIRECTIONS),
      matteSubject: boolean,
      saveToLibrary: boolean,
      sourceImagePath: string,
      provider: string,
      sourcePath: string,
      id: string,
      category: string,
      screenMaterialName: string,
      scope: enumeration(['library', 'project']),
    },
    [],
  ),
  v3Tool(
    'voice_produce',
    'Set script blocks + multi-character cast and synthesize voiceovers (with word captions & timeline alignment), split a one-take recording across blocks (`split_take`), transcribe audio tracks, or control desktop teleprompter dubbing.',
    {
      action: enumeration(['script', 'synthesize', 'transcribe', 'teleprompter', 'split_take']),
      blocks: { type: 'array', maxItems: 400, items: object },
      cast: { type: 'array', maxItems: 40, items: object },
      merge: boolean,
      script: object,
      synthesize: boolean,
      blockIds: { type: 'array', items: string },
      provider: enumeration(['dashscope-tts', 'openai-compatible', 'edge-tts-builtin', 'edge-tts-python', 'custom-script']),
      model: string,
      voice: string,
      rolePreset: string,
      speed: number(0.5, 2),
      instructions: { ...string, maxLength: 2000 },
      languageHints: { type: 'array', maxItems: 1, items: string },
      enableSsml: boolean,
      alignTimeline: boolean,
      concurrency: number(1, 5),
      trackId: string,
      audioPath: string,
      sceneId: string,
      transcriptScript: string,
      asrProvider: enumeration(['script-vad', 'sensevoice-onnx', 'dashscope-asr', 'openai-compatible']),
      subtitlePath: string,
      subtitles: string,
      preferScript: boolean,
      scriptAwareCorrection: boolean,
      removeSilence: boolean,
      removeRetakes: boolean,
      transcriptWords: { type: 'array', items: object },
      language: string,
      autoDownload: boolean,
      teleprompterAction: enumeration(['set', 'launch', 'status']),
      mode: enumeration(['scene-by-scene', 'continuous', 'teleprompter']),
      blockId: string,
      teleprompter: object,
    },
    ['projectPath'],
    { openWorld: true },
  ),
  v3Tool(
    'inspect_visuals',
    'Inspect multimodal visual/audio outputs: keyframes, step screenshot, shot review, motion contact sheet, transition strip, audio spectrogram audit, cold-read audit, delivered MP4 pixel QA (`delivered_qa`), or reference style comparison (`style_compare`).',
    {
      kind: enumeration(['keyframes', 'step', 'shot_review', 'motion_audit', 'transition_strip', 'audio_audit', 'cold_read', 'delivered_qa', 'style_compare']),
      sceneId: string,
      shotId: string,
      stepIndex: integer,
      stepId: string,
      progress: { type: 'array', minItems: 1, maxItems: 12, items: number(0, 1) },
      frames: { type: 'integer', minimum: 4, maximum: 8 },
      heroProgress: number(0.05, 0.95),
      width: number(2, 7680),
      height: number(2, 7680),
      nativeWidth: number(320, 3840),
      nativeHeight: number(180, 2160),
      outputDir: string,
      spectrogram: boolean,
      privacyReviewed: boolean,
      force: boolean,
      videoPath: string,
      referenceImagePath: string,
      generatedImagePath: string,
      outputPath: string,
    },
    ['projectPath'],
    { readOnly: true },
  ),
  v3Tool(
    'render_deliverable',
    'Render final/draft MP4 video (with optional clipRange & motionBlurSamples), rough cut, capture preview, interactive HTML, portable 20s HTML sample player (`sample_html`), stream-copy audio remux (`remux_audio`), publish sidecars (`publish_pack`), or Remotion asset bundle.',
    {
      target: enumeration(['video', 'rough_cut', 'capture_preview', 'html', 'remotion', 'sample_html', 'remux_audio', 'publish_pack']),
      outputPath: string,
      outputDir: string,
      preset: enumeration(['draft', 'master']),
      fps: { type: 'integer', enum: [24, 25, 30, 50, 60] },
      width: number(2, 7680),
      height: number(2, 7680),
      audio: boolean,
      encoder: enumeration(['auto', 'libx264', 'h264_nvenc', 'h264_qsv', 'h264_amf', 'h264_videotoolbox', 'h264_vaapi']),
      workers: { type: 'integer', minimum: 1, maximum: 4 },
      pipeline: enumeration(['auto', 'chromium']),
      force: boolean,
      noCache: boolean,
      privacyReviewed: boolean,
      lang: enumeration(['zh', 'en']),
      mode: enumeration(['full', 'embed']),
      autoplay: boolean,
      showLabels: boolean,
      guided: boolean,
      theme: enumeration(['auto', 'dark', 'light']),
      hideFooter: boolean,
      clipRange: { type: 'array', minItems: 2, maxItems: 2, items: number(0, 1800000) },
      motionBlurSamples: { type: 'integer', minimum: 1, maximum: 8 },
      shutterAngle: number(0, 360),
      videoPath: string,
      durationLimitMs: number(1000, 1800000),
    },
    ['projectPath'],
  ),
  v3Tool(
    'cover_studio',
    'Select top product/camera frames, plan or attach cover background/portrait artwork, and compose multi-ratio social covers.',
    {
      action: enumeration(['select_frames', 'plan_assets', 'attach_asset', 'compose']),
      kind: enumeration(['background', 'portrait']),
      prompt: string,
      negativePrompt: string,
      aspectRatio: string,
      agentCall: boolean,
      provider: string,
      imagePath: string,
      title: string,
      subtitle: string,
      badge: string,
      metric: string,
      productSrc: string,
      backgroundSrc: string,
      portraitSrc: string,
      backgroundImagePath: string,
      portraitImagePath: string,
      mattePortrait: boolean,
      templates: { type: 'array', maxItems: 4, items: enumeration(['tech-creator-split', 'keynote-hero-float', 'github-radar-card', 'editorial-magazine']) },
      aspectRatios: { type: 'array', maxItems: 3, items: enumeration(['16:9', '3:4', '9:16']) },
    },
    ['projectPath'],
    { openWorld: true },
  ),
];

export async function handleV3Tool(name, args = {}, context = {}) {
  const { resolvePath, textResult, callLegacy, signal, onProgress } = context;
  const configDir = args.configDir || process.env.CLICKVIDEO_CONFIG_DIR;
  const path = args.projectPath ? resolvePath(args.projectPath) : null;
  const options = { ...args, configDir, updatedBy: 'mcp', signal, onProgress };

  switch (name) {
    case 'project_inspect': {
      const action = args.action || (path ? 'project' : 'list');
      if (action === 'list') return callLegacy('list_projects', { dir: args.dir });
      if (action === 'snapshot') {
        if (!path) throw new Error('projectPath is required for action="snapshot".');
        const snap = buildProjectSnapshotMarkdown(path, {
          includeScriptAudit: args.includeScriptAudit !== false,
          writeFile: true,
        });
        return textResult({ ok: true, ...snap });
      }
      if (action === 'review_notes') {
        if (!path) throw new Error('projectPath is required for action="review_notes".');
        const listed = listReviewNotes(path, { status: args.status || 'all' });
        const result = { ok: true, ...listed };
        if (args.includePrompt !== false) {
          const { project } = readProject(path);
          result.prompt = formatReviewNotesPrompt(project, {
            projectPath: path,
            onlyOpen: (args.status || 'open') !== 'all',
          });
        }
        return textResult(result);
      }
      if (action === 'diagnose') return callLegacy('diagnose_demo', { projectPath: path });
      if (action === 'doctor') return textResult(await runDoctor({ configDir, projectPath: path || undefined }));
      if (action === 'checkpoint_create') return textResult(createCheckpoint(path, args.label));
      if (action === 'checkpoint_restore') {
        const restored = restoreCheckpoint(path, args.checkpointId, options);
        return textResult({ ok: true, projectId: restored.projectId, revision: restored.revision });
      }
      if (action === 'catalog') {
        const cat = args.catalog || 'all';
        if (cat === 'style_guide') {
          if (!args.styleId) throw new Error('styleId is required when catalog="style_guide".');
          const resolved = resolveStyleSkill(args.styleId, { configDir });
          const guide = resolved.guideFile && existsSync(resolved.guideFile) ? readFileSync(resolved.guideFile, 'utf8') : '';
          return textResult({
            id: resolved.manifest.id,
            source: resolved.source,
            style: resolved.manifest,
            guideMarkdown: guide,
            kitImports: ['cv/kit', 'cv/web-stage', 'cv/icons', 'cv/motion', 'cv/style-backdrop', 'three', 'd3-shape', 'shiki'],
            supportedTransitions: TRANSITION_TYPES,
            supportedTransitionSfx: TRANSITION_SFX,
          });
        }
        const out = {};
        if (cat === 'all' || cat === 'presets') out.presets = { ...getUserPresets(configDir), ttsCatalog: getDashScopeVoiceCatalog() };
        if (cat === 'all' || cat === 'styles') out.styles = listAllStyleSkills({ configDir });
        if (cat === 'all' || cat === 'visual_skills') out.visualSkills = listVisualSkills({ configDir });
        if (cat === 'all' || cat === 'bgm') out.bgmTracks = await listBgmTracks({ configDir });
        if (cat === 'all' || cat === 'art') out.artAssets = listArtAssets({ projectDir: path || null, configDir });
        if (cat === 'all' || cat === 'models_3d') out.models3d = list3dAssets({ projectDir: path || null, configDir });
        return textResult(out);
      }
      const inspected = JSON.parse((await callLegacy('inspect_project', { projectPath: path })).content[0].text);
      const { project } = readProject(path);
      const status = project.production?.mode !== 'legacy' ? gateStatus(path) : { mode: 'legacy' };
      return textResult({ ...inspected, captures: project.captures || [], production: status });
    }

    case 'project_configure': {
      const config = readUserConfig(configDir);
      let dir = path;
      let existing = dir && (existsSync(join(dir, 'project.json')) || existsSync(join(dir, 'session.json')));
      if (!dir) {
        const created = createProject({
          title: args.title || 'New video',
          description: args.description,
          canvas: {
            aspectRatio: args.aspectRatio || config.stylePresets.defaultAspectRatio,
            theme: args.theme || config.stylePresets.defaultTheme,
            ...args.canvas,
          },
        });
        dir = join(resolvePath(args.workspaceDir || config.workspaceDir), created.projectId);
        existing = existsSync(join(dir, 'project.json')) || existsSync(join(dir, 'session.json'));
      }

      if (existing && args.expectedRevision !== undefined) {
        const cur = readProject(dir).project;
        if (cur.revision !== args.expectedRevision) throw new Error('The project changed. Reload before editing.');
      }

      const applied = [];
      if (!existing || args.create === true || (args.genreId && readProject(dir).project.production?.mode === 'legacy')) {
        const template = createProject({
          title: args.title || 'New video',
          description: args.description,
          canvas: {
            aspectRatio: args.aspectRatio || config.stylePresets.defaultAspectRatio || '16:9',
            theme: args.theme || args.styleId || config.stylePresets.defaultTheme,
            ...args.canvas,
          },
        });
        initProduction(dir, {
          project: existing ? undefined : template,
          title: args.title,
          canvas: args.canvas,
          genreId: args.genreId || 'tech-explainer',
          mode: args.mode || 'streamlined',
          creative: args.creative,
          expectedRevision: existing ? readProject(dir).project.revision : 0,
        });
        applied.push('init_production');
      }

      let curInfo = readProject(dir);
      let rev = curInfo.project.revision;

      let clonedStyleId = null;
      if (Array.isArray(args.referenceImages) && args.referenceImages.length) {
        const { cloneStyleFromReferences } = await import('../packages/engine/style-clone.mjs');
        const cloned = await cloneStyleFromReferences(args.referenceImages.map((p) => resolvePath(p)), {
          styleId: args.cloneStyleId || args.styleId || 'cloned-ref',
          name: args.cloneStyleName || null,
          configDir,
          applyToProjectPath: dir,
        });
        clonedStyleId = cloned.styleId;
        rev = readProject(dir).project.revision;
        applied.push('clone_style');
      }

      if (args.styleId && args.styleId !== clonedStyleId) {
        curInfo = readProject(dir);
        const { project: next } = applyStylePresetToProject(curInfo.project, {
          styleId: args.styleId,
          brandOverride: args.brandOverride,
          configDir,
          syncScenes: args.syncScenes !== false,
          syncCapture: args.syncCapture !== false,
          syncScore: args.syncScore !== false,
          syncCaptions: args.syncCaptions !== false,
        });
        const saved = writeProject(dir, next, { expectedRevision: rev, updatedBy: 'mcp' });
        rev = saved.revision;
        applied.push('style');
      }

      if (args.dials && typeof args.dials === 'object') {
        curInfo = readProject(dir);
        const p = curInfo.project;
        p.brief = normalizeBrief({
          ...(p.brief || {}),
          dials: { ...(p.brief?.dials || {}), ...args.dials },
        });
        const saved = writeProject(dir, createProject(p), { expectedRevision: rev, updatedBy: 'mcp' });
        rev = saved.revision;
        applied.push('dials');
      }

      const directorMerge = {
        ...(args.director || {}),
        ...(args.cursor ? { cursor: args.cursor } : {}),
        ...(args.highlight ? { highlight: args.highlight } : {}),
        ...(args.motion ? { motion: args.motion } : {}),
        ...(args.caption ? { captionStyle: args.caption } : {}),
        ...(args.callout ? { callout: args.callout } : {}),
        ...(args.backdrop ? { backdrop: args.backdrop } : {}),
        ...(args.titleCards ? { ...args.titleCards } : {}),
        ...(args.aspectRatio ? { aspectRatio: args.aspectRatio } : {}),
      };
      if (Object.keys(directorMerge).length > 0 || args.canvas || args.title || args.description) {
        curInfo = readProject(dir);
        const p = curInfo.project;
        if (args.title) p.title = args.title;
        if (args.description !== undefined) p.description = args.description;
        if (args.canvas) p.canvas = { ...p.canvas, ...args.canvas };
        if (args.aspectRatio && ASPECT_RATIOS.includes(args.aspectRatio)) {
          p.canvas.aspectRatio = args.aspectRatio;
          if (!args.canvas?.width && !args.canvas?.height && args.aspectRatio !== 'auto') {
            const dims = resolveAspectViewport(args.aspectRatio, p.viewport);
            p.canvas.width = dims.width >= 1080 || dims.height >= 1080 ? dims.width : Math.round(dims.width * 1.5);
            p.canvas.height = dims.width >= 1080 || dims.height >= 1080 ? dims.height : Math.round(dims.height * 1.5);
          }
        }
        if (Object.keys(directorMerge).length > 0) {
          const patchRes = applyDirectorPatch(p, { director: directorMerge });
          if (!patchRes.ok) throw new Error(patchRes.error || 'Failed to apply director config.');
          p.director = normalizeDirector(patchRes.session.director, { stageStyle: p.stageStyle });
        }
        const saved = writeProject(dir, createProject(p), { expectedRevision: rev, updatedBy: 'mcp' });
        rev = saved.revision;
        applied.push('director');
      }

      if (args.bgmPath || args.bgmTrackId || args.bgm || args.sfx || args.volume !== undefined || args.duckingDb !== undefined) {
        const res = await setBgmAndSfx(dir, {
          ...options,
          expectedRevision: rev,
          ...(args.bgmPath ? { bgmPath: resolvePath(args.bgmPath) } : {}),
        });
        rev = res.revision;
        applied.push('bgm_sfx');
      }

      if (args.score || args.sceneEnergyLevels) {
        curInfo = readProject(dir);
        const p = curInfo.project;
        p.tracks.audio.score = normalizeScoreConfig({ ...(p.tracks.audio.score || {}), ...(args.score || {}) });
        if (args.sceneEnergyLevels && typeof args.sceneEnergyLevels === 'object') {
          for (const scene of p.tracks.visual) {
            const lvl = args.sceneEnergyLevels[scene.id];
            if (ENERGY_LEVELS.includes(lvl)) scene.energyLevel = lvl;
          }
        }
        const saved = writeProject(dir, createProject(p), { expectedRevision: rev, updatedBy: 'mcp' });
        rev = saved.revision;
        applied.push('score');
      }

      if (args.camera) {
        const res = planCameraClusters(dir, { ...args.camera, expectedRevision: rev });
        rev = res.revision;
        applied.push('camera');
      }
      if (args.webcam) {
        const res = setWebcamLayout(dir, { ...args.webcam, expectedRevision: rev });
        rev = res.revision;
        applied.push('webcam');
      }
      if (args.step) {
        await callLegacy('update_step', { projectPath: dir, ...args.step, expectedRevision: rev });
        rev = readProject(dir).project.revision;
        applied.push('step');
      }
      if (args.reorderStep) {
        await callLegacy('reorder_steps', { projectPath: dir, ...args.reorderStep, expectedRevision: rev });
        rev = readProject(dir).project.revision;
        applied.push('reorderStep');
      }
      if (args.inputStep) {
        const res = updateInputStep(dir, { ...args.inputStep, expectedRevision: rev });
        rev = res.revision;
        applied.push('inputStep');
      }
      if (args.redaction) {
        await callLegacy('add_redaction', { projectPath: dir, ...args.redaction, expectedRevision: rev });
        rev = readProject(dir).project.revision;
        applied.push('redaction');
      }
      let telemetrySummary = null;
      if (args.telemetryPlan && typeof args.telemetryPlan === 'object') {
        const res = applyTelemetryPlan(dir, {
          ...args.telemetryPlan,
          expectedRevision: rev,
          updatedBy: 'mcp',
        });
        rev = res.project.revision;
        telemetrySummary = {
          sceneId: res.sceneId,
          cameraBlocksAdded: res.cameraBlocksAdded,
          speedRamps: res.speedRamps,
          idleCuts: res.idleCuts,
          eventCount: res.eventCount,
        };
        applied.push('telemetryPlan');
      }
      if (args.transcriptCuts) {
        curInfo = readProject(dir);
        const p = curInfo.project;
        let nextCuts = p.director?.timelineCuts || [];
        if (Array.isArray(args.transcriptCuts)) {
          nextCuts = normalizeTimeCuts(args.transcriptCuts);
        } else if (args.transcriptCuts.clear === true || args.transcriptCuts.mode === 'clear') {
          nextCuts = args.transcriptCuts.onlyTranscript === false
            ? []
            : nextCuts.filter((c) => c.reason !== 'transcript');
        } else if (
          args.transcriptCuts.mode === 'toggle'
          || (Number.isFinite(Number(args.transcriptCuts.startMs)) && Number.isFinite(Number(args.transcriptCuts.endMs)))
        ) {
          nextCuts = toggleTimeCut(
            nextCuts,
            args.transcriptCuts.startMs,
            args.transcriptCuts.endMs,
            args.transcriptCuts.reason || 'transcript',
          );
        } else if (Array.isArray(args.transcriptCuts.cuts)) {
          nextCuts = normalizeTimeCuts(args.transcriptCuts.cuts);
        }
        const saved = writeProject(dir, createProject({
          ...p,
          director: normalizeDirector({ ...(p.director || {}), timelineCuts: nextCuts }, { stageStyle: p.stageStyle }),
        }), { expectedRevision: rev, updatedBy: 'mcp' });
        rev = saved.revision;
        applied.push('transcriptCuts');
      }
      let reviewNoteResult = null;
      if (args.reviewNote && typeof args.reviewNote === 'object') {
        const res = addReviewNote(dir, args.reviewNote, {
          expectedRevision: rev,
          updatedBy: args.reviewNote.author || 'mcp',
        });
        rev = res.revision;
        reviewNoteResult = res.note;
        applied.push('reviewNote');
      }
      if (args.resolveReviewNoteId) {
        const res = resolveReviewNote(dir, args.resolveReviewNoteId, {
          resolved: true,
          expectedRevision: rev,
          updatedBy: 'mcp',
        });
        rev = res.revision;
        reviewNoteResult = res.note;
        applied.push('resolveReviewNote');
      }
      if (args.deleteReviewNoteId) {
        const res = deleteReviewNote(dir, args.deleteReviewNoteId, {
          expectedRevision: rev,
          updatedBy: 'mcp',
        });
        rev = res.revision;
        applied.push('deleteReviewNote');
      }

      const finalProject = readProject(dir).project;
      return textResult({
        ok: true,
        projectId: finalProject.projectId,
        projectPath: dir,
        revision: finalProject.revision,
        production: finalProject.production,
        canvas: finalProject.canvas,
        theme: finalProject.canvas.theme,
        dials: finalProject.brief?.dials || null,
        capturesCount: (finalProject.captures || []).length,
        timelineCutsCount: (finalProject.director?.timelineCuts || []).length,
        openReviewNotes: (finalProject.reviewNotes || []).filter((n) => n.status !== 'resolved').length,
        ...(telemetrySummary ? { telemetryPlan: telemetrySummary } : {}),
        ...(reviewNoteResult ? { reviewNote: reviewNoteResult } : {}),
        applied,
      });
    }

    case 'production_plan': {
      if (args.request != null && !path) return textResult(planRequest(args));
      if (!path) throw new Error('projectPath is required unless planning a new request.');
      if (args.creativeDecision) return textResult(updateCreativeDecision(path, { ...args.creativeDecision, expectedRevision: args.expectedRevision }));
      if (args.auditScript === true) {
        const { auditScriptGovernance } = await import('../packages/engine/script-audit.mjs');
        const { project } = readProject(path);
        return textResult(auditScriptGovernance({
          brief: project.brief,
          script: project.script,
          storyboard: args.storyboard || null,
        }));
      }
      if (args.brief) return textResult(await planStoryBrief(path, args.brief, options));
      return textResult(planStoryboard(planningInputs(path, options), { bindings: args.bindings, storyboard: args.storyboard }));
    }

    case 'production_gate': {
      const action = args.action || (args.checkpoint ? 'submit' : 'status');
      if (args.checkpoint) {
        if (action === 'status') return textResult(gateStatus(path, options));
        if (action === 'approve' || action === 'reject') {
          return textResult(streamlinedApprove(path, {
            checkpoint: args.checkpoint,
            confirmed: args.confirmed,
            reject: action === 'reject' || args.reject === true,
            note: args.note,
            expectedRevision: args.expectedRevision,
            renderHash: args.renderHash,
          }));
        }
        if (args.checkpoint === 'plan') {
          return textResult(await streamlinedPlan(path, {
            brief: args.brief || args.artifact?.brief,
            facts: args.facts || args.artifact?.facts,
            gazetteer: args.gazetteer || args.artifact?.gazetteer,
            blocks: args.blocks || args.artifact?.blocks,
            cast: args.cast || args.artifact?.cast,
            bindings: args.bindings || args.artifact?.bindings,
            storyboard: args.storyboard || args.artifact?.storyboard,
            autoApprove: args.autoApprove === true || args.confirmed === true,
            note: args.note,
            expectedRevision: args.expectedRevision,
          }));
        }
        if (args.checkpoint === 'preview') {
          return textResult(await streamlinedPreview(path, {
            lookdev: args.lookdev || args.artifact,
            roughCut: args.roughCut,
            expectedRevision: args.expectedRevision,
            signal,
            configDir,
          }));
        }
        if (args.checkpoint === 'release') {
          return textResult(await streamlinedRelease(path, {
            reviewer: args.reviewer,
            scores: args.scores,
            coldRead: args.coldRead || args.artifact,
            external: args.external,
            outputPath: args.outputPath ? resolvePath(args.outputPath) : undefined,
            preset: args.preset,
            fps: args.fps,
            width: args.width,
            height: args.height,
            noCache: args.noCache,
            render: args.render !== false,
            ...(args.motionBlurSamples !== undefined ? { motionBlurSamples: Number(args.motionBlurSamples) } : {}),
            ...(args.shutterAngle !== undefined ? { shutterAngle: Number(args.shutterAngle) } : {}),
            ...(Array.isArray(args.clipRange) ? { clipRange: args.clipRange } : {}),
            ...(args.deliveredQa !== undefined ? { deliveredQa: Boolean(args.deliveredQa) } : {}),
            confirmed: args.confirmed,
            note: args.note,
            renderHash: args.renderHash,
            cover: args.coverOptions
              ? {
                  ...args.coverOptions,
                  ...(args.coverOptions.outputPath ? { outputPath: resolvePath(args.coverOptions.outputPath) } : {}),
                }
              : args.withCover,
            expectedRevision: args.expectedRevision,
            signal,
            configDir,
            onProgress,
          }));
        }
      }
      if (action === 'status') return textResult(gateStatus(path, options));
      if (action === 'audit') return textResult(await auditProduction(path, options));
      if (action === 'submit') return textResult(await submitGateArtifact(path, { ...options, gate: args.gate, artifact: args.artifact || {} }));
      if (action === 'approve' || action === 'reject') {
        return textResult(approveGate(path, {
          ...options,
          gate: args.gate,
          reject: action === 'reject' || args.reject === true,
        }));
      }
      throw new Error(`Unsupported production_gate action: ${action}`);
    }

    case 'web_capture': {
      const action = args.action || 'pack';
      const recorder = await recorderFor(configDir);
      if (action === 'promote_steps') {
        return textResult(await recorder.promoteStepsToCaptures(path, options));
      }
      if (action === 'close') {
        if (args.sessionId) await recorder.close(args.sessionId);
        else await recorder.closeAll();
        return textResult({ status: 'closed' });
      }
      if (action === 'auth') return textResult(await recorder.openAuthBrowser({ ...options, action: args.authAction || 'open' }));
      if (action === 'flow') return textResult(await recorder.autoRecordWebFlow(path, options));
      if (action === 'step') {
        const stepAct = args.stepAction || { type: 'capture_result' };
        if (stepAct.type === 'close') { await recorder.close(args.sessionId); return textResult({ status: 'closed' }); }
        const sessionId = args.sessionId || (await recorder.open(options)).sessionId;
        const value = await recorder.recordStep(path, { ...options, sessionId, action: stepAct });
        const result = textResult({ ...value, image: undefined });
        result.content.push({ type: 'image', mimeType: value.image.mimeType, data: value.image.bytes.toString('base64') });
        return result;
      }
      return mediaResult(await recorder.captureWebPack(path, options), textResult);
    }

    case 'desktop_capture': {
      const action = args.action || (args.flowId || args.workflow || args.observation ? 'flow' : 'recording');
      if (action === 'flow') return textResult(await desktopFlow(options));
      return textResult(await bridgeRequest('/v1/desktop/recording', {
        configDir,
        method: 'POST',
        timeoutMs: 50000,
        body: { action: args.recordingAction || 'status', scope: args.scope, sessionId: args.sessionId },
      }));
    }

    case 'scene_upsert': {
      const items = Array.isArray(args.scenes) && args.scenes.length ? args.scenes : [args];
      let rev = args.expectedRevision;
      const results = [];
      const images = [];
      for (const item of items) {
        const kind = item.kind || (item.skillId ? 'preset' : item.issue ? 'rework' : item.script || item.scriptPath ? 'blender' : 'code');
        const itemOpts = {
          ...options,
          ...item,
          ...(rev !== undefined ? { expectedRevision: rev } : {}),
          ...(item.sourcePath ? { source: readFileSync(resolvePath(item.sourcePath), 'utf8') } : {}),
          ...(item.scriptPath ? { script: readFileSync(resolvePath(item.scriptPath), 'utf8') } : {}),
        };
        let res;
        if (kind === 'preset') {
          res = await addPresetSceneChecked(path, itemOpts);
        } else if (kind === 'rework') {
          const { reworkShot } = await import('../packages/engine/render/director-review.mjs');
          res = await reworkShot(path, itemOpts);
        } else if (kind === 'blender') {
          res = await renderBlenderShot(path, itemOpts);
        } else {
          res = await addCodeSceneChecked(path, itemOpts);
        }
        if (res?.revision !== undefined) rev = res.revision;
        if (Array.isArray(res?.images)) images.push(...res.images);
        results.push(JSON.parse(JSON.stringify(res, (k, v) => (k === 'bytes' || k.endsWith('Bytes') || k === 'images') ? undefined : v)));
      }
      const payload = items.length === 1 ? { ...results[0], images } : { ok: true, count: results.length, revision: rev, scenes: results, images };
      return mediaResult(payload, textResult);
    }

    case 'media_assets': {
      const action = args.action || 'list';
      if (action === 'list') return textResult(inventory(path, options));
      if (action === 'document') return textResult(documentAsset(path, options));
      if (action === 'search') return textResult(searchAssets({ ...options, projectPaths: (args.projectPaths || []).map((p) => resolvePath(p)) }));
      if (action === 'reuse') return textResult(reuseAsset(path, { ...options, sourceProjectPath: resolvePath(args.sourceProjectPath) }));
      if (action === 'generate_art') {
        return mediaResult(await generateSceneArt(path, {
          ...options,
          kind: args.artKind || (['sprite', 'backdrop'].includes(args.kind) ? args.kind : 'sprite'),
          ...(args.sourceImagePath ? { sourceImagePath: resolvePath(args.sourceImagePath) } : {}),
        }), textResult);
      }
      if (action === 'import_3d') {
        return textResult(import3dAsset({ ...options, sourcePath: resolvePath(args.sourcePath), projectDir: path || null }));
      }
      throw new Error(`Unsupported media_assets action: ${action}`);
    }

    case 'voice_produce': {
      const action = args.action || (args.audioPath || args.subtitlePath || args.subtitles ? 'transcribe' : args.teleprompterAction ? 'teleprompter' : 'script');
      if (action === 'split_take') {
        if (!args.audioPath) throw new Error('audioPath is required for voice_produce action="split_take".');
        const { applySplitTakeToProject } = await import('../packages/engine/ai-router/split-take.mjs');
        return textResult(await applySplitTakeToProject(path, {
          audioPath: resolvePath(args.audioPath),
          transcriptWords: args.transcriptWords,
          alignTimeline: args.alignTimeline !== false,
          signal,
        }));
      }
      if (action === 'transcribe') {
        const { transcribeAudioTrack } = await import('../packages/engine/ai-router/asr.mjs');
        return textResult(await transcribeAudioTrack(path, {
          ...options,
          provider: args.asrProvider || args.provider,
          script: args.transcriptScript ?? (typeof args.script === 'string' ? args.script : undefined),
          ...(args.audioPath ? { audioPath: resolvePath(args.audioPath) } : {}),
          ...(args.subtitlePath ? { subtitlePath: resolvePath(args.subtitlePath) } : {}),
        }));
      }
      if (action === 'teleprompter') {
        const sub = args.teleprompterAction || 'status';
        if (sub === 'status') return textResult(dubbingStatus(path));
        if (sub === 'set') {
          const { project, ...rest } = setTeleprompterScript(path, options);
          return textResult(rest);
        }
        const { project } = readProject(path);
        const runtime = readRuntime(configDir);
        if (!runtime) throw new Error('Open desktop Studio before launching the recording room.');
        return textResult(await bridgeRequest('/v1/teleprompter/launch', {
          runtime,
          method: 'POST',
          body: { projectId: project.projectId, mode: args.mode || project.script.teleprompter.dubbingMode, blockId: args.blockId },
        }));
      }

      let rev = args.expectedRevision;
      let scriptOut = null;
      if (Array.isArray(args.blocks)) {
        const { project, ...rest } = setScriptBlocks(path, { ...options, ...(rev !== undefined ? { expectedRevision: rev } : {}) });
        rev = rest.revision;
        scriptOut = rest;
      }
      const shouldSynth = action === 'synthesize' || args.synthesize === true || (!action && Boolean(args.provider || args.voice || args.rolePreset));
      if (shouldSynth || (action === 'script' && args.synthesize === true)) {
        const { synthesizeVoiceover } = await import('../packages/engine/ai-router/tts.mjs');
        const synthRes = await synthesizeVoiceover(path, { ...options, ...(rev !== undefined ? { expectedRevision: rev } : {}) });
        return textResult({ ...(scriptOut || {}), ...synthRes });
      }
      return textResult(scriptOut || { ok: true, revision: readProject(path).project.revision });
    }

    case 'inspect_visuals': {
      const kind = args.kind || 'keyframes';
      if (kind === 'step') return callLegacy('get_step_screenshot', { projectPath: path, stepIndex: args.stepIndex, stepId: args.stepId });
      if (kind === 'shot_review') {
        const { reviewShot } = await import('../packages/engine/render/director-review.mjs');
        return mediaResult(await reviewShot(path, options), textResult);
      }
      if (kind === 'motion_audit') {
        const { auditSceneMotion } = await import('../packages/engine/render/stage-composer.mjs');
        return mediaResult(await auditSceneMotion(path, { ...options, ...(args.outputDir ? { outputDir: resolvePath(args.outputDir) } : {}) }), textResult);
      }
      if (kind === 'transition_strip') {
        const { renderTransitionStrip } = await import('../packages/engine/render/stage-composer.mjs');
        return mediaResult(await renderTransitionStrip(path, { ...options, ...(args.outputDir ? { outputDir: resolvePath(args.outputDir) } : {}) }), textResult);
      }
      if (kind === 'audio_audit') {
        const { auditProjectAudio } = await import('../packages/engine/render/audio-audit.mjs');
        return mediaResult(await auditProjectAudio(path, { ...options, ...(args.outputDir ? { outputDir: resolvePath(args.outputDir) } : {}) }), textResult);
      }
      if (kind === 'cold_read') {
        const { coldReadAudit } = await import('../packages/engine/render/stage-composer.mjs');
        return mediaResult(await coldReadAudit(path, { ...options, ...(args.outputDir ? { outputDir: resolvePath(args.outputDir) } : {}) }), textResult);
      }
      if (kind === 'delivered_qa') {
        const { runDeliveredVideoQa } = await import('../packages/engine/render/pixel-qa.mjs');
        const { project } = readProject(path);
        const targetVideo = args.videoPath ? resolvePath(args.videoPath) : project.production?.render?.outputPath;
        if (!targetVideo) throw new Error('videoPath is required for inspect_visuals kind="delivered_qa" (or render a release video first).');
        const qaRes = await runDeliveredVideoQa(targetVideo, {
          project,
          ...(args.outputDir ? { outputDir: resolvePath(args.outputDir) } : {}),
          signal,
        });
        return mediaResult({
          ...qaRes,
          images: [
            ...(qaRes.hookSheetBytes ? [{ label: 'hook_sheet', mimeType: 'image/png', bytes: qaRes.hookSheetBytes }] : []),
            ...(qaRes.phoneSheetBytes ? [{ label: 'phone_360_sheet', mimeType: 'image/png', bytes: qaRes.phoneSheetBytes }] : []),
          ],
        }, textResult);
      }
      if (kind === 'style_compare') {
        if (!args.referenceImagePath || !args.generatedImagePath) {
          throw new Error('referenceImagePath and generatedImagePath are required for inspect_visuals kind="style_compare".');
        }
        const { renderStyleCompareSheet } = await import('../packages/engine/style-clone.mjs');
        const res = await renderStyleCompareSheet(
          resolvePath(args.referenceImagePath),
          resolvePath(args.generatedImagePath),
          args.outputPath ? resolvePath(args.outputPath) : join(path, 'exports', 'style-compare.png'),
        );
        return mediaResult({
          outputPath: res.outputPath,
          style: res.style,
          images: [{ label: 'style_compare', mimeType: 'image/png', bytes: res.bytes }],
        }, textResult);
      }
      const { renderSceneKeyframes } = await import('../packages/engine/render/stage-composer.mjs');
      return mediaResult(await renderSceneKeyframes(path, { ...options, ...(args.outputDir ? { outputDir: resolvePath(args.outputDir) } : {}) }), textResult);
    }

    case 'render_deliverable': {
      const target = args.target || 'video';
      if (target === 'html') return callLegacy('export_html', { ...args, projectPath: path });
      if (target === 'remotion') return callLegacy('export_remotion_assets', { ...args, projectPath: path });
      if (target === 'rough_cut') return textResult(await renderRoughCut(path, options));
      if (target === 'capture_preview') return textResult(await renderCapturePreview(path, options));
      if (target === 'sample_html') {
        const { exportStageSamplePlayer } = await import('../packages/engine/render/sample-player.mjs');
        return textResult(await exportStageSamplePlayer(path, {
          ...(args.outputDir ? { outputDir: resolvePath(args.outputDir) } : {}),
          ...(args.durationLimitMs !== undefined ? { durationLimitMs: Number(args.durationLimitMs) } : {}),
        }));
      }
      if (target === 'remux_audio') {
        if (!args.videoPath) throw new Error('videoPath is required for render_deliverable target="remux_audio".');
        const { remuxAudio } = await import('../packages/engine/render/stage-composer.mjs');
        return textResult(await remuxAudio(
          resolvePath(args.videoPath),
          path,
          args.outputPath ? resolvePath(args.outputPath) : undefined,
          { signal },
        ));
      }
      if (target === 'publish_pack') {
        const { exportPublishPack } = await import('../packages/engine/render/deliverables.mjs');
        return textResult(await exportPublishPack(path, {
          videoPath: args.videoPath ? resolvePath(args.videoPath) : null,
          outputDir: args.outputDir ? resolvePath(args.outputDir) : null,
        }));
      }
      const { renderVideo } = await import('../packages/engine/render/stage-composer.mjs');
      return textResult(await renderVideo(path, {
        ...options,
        noCache: args.noCache,
        fps: args.fps ? Number(args.fps) : undefined,
        ...(Array.isArray(args.clipRange) ? { clipRange: args.clipRange } : {}),
        ...(args.motionBlurSamples !== undefined ? { motionBlurSamples: Number(args.motionBlurSamples) } : {}),
        ...(args.shutterAngle !== undefined ? { shutterAngle: Number(args.shutterAngle) } : {}),
        ...(args.outputPath ? { outputPath: resolvePath(args.outputPath) } : {}),
      }));
    }

    case 'cover_studio': {
      const action = args.action || 'compose';
      if (action === 'select_frames') {
        const { selectBestCoverFrames } = await import('../packages/engine/cover-engine/index.mjs');
        return mediaResult(await selectBestCoverFrames(path, options), textResult);
      }
      if (action === 'plan_assets' || action === 'attach_asset') {
        const { planCoverAssets, attachCoverAsset } = await import('../packages/engine/ai-router/image.mjs');
        return textResult(action === 'attach_asset'
          ? await attachCoverAsset(path, resolvePath(args.imagePath), options)
          : await planCoverAssets(path, { ...options, agentCall: args.agentCall !== false }));
      }
      const { composeCover } = await import('../packages/engine/cover-engine/index.mjs');
      return mediaResult(await composeCover(path, {
        ...options,
        ...(args.backgroundImagePath ? { backgroundImagePath: resolvePath(args.backgroundImagePath) } : {}),
        ...(args.portraitImagePath ? { portraitImagePath: resolvePath(args.portraitImagePath) } : {}),
      }), textResult);
    }

    default:
      throw new Error(`Unknown v3 tool: ${name}`);
  }
}
