import { cpus } from 'node:os';
import { sampleTimelineState } from '../../core/motion-engine.js';

export const RENDER_PRESETS = Object.freeze({
  draft: { maxEdge: 1280, defaultFps: 30 },
  master: { maxEdge: null, defaultFps: 60 },
});

export function resolveRenderConfig(project, options = {}) {
  const preset = options.preset === 'draft' ? 'draft' : 'master';
  const pipeline = options.pipeline === 'chromium' ? 'chromium' : 'auto';
  const baseW = Math.round(project.canvas.width || 1920);
  const baseH = Math.round(project.canvas.height || 1080);
  let width = options.width ? Math.round(options.width) : baseW;
  let height = options.height ? Math.round(options.height) : baseH;
  if (preset === 'draft' && !options.width && !options.height) {
    const maxEdge = RENDER_PRESETS.draft.maxEdge;
    if (Math.max(width, height) > maxEdge) {
      const scale = maxEdge / Math.max(width, height);
      width = Math.max(2, Math.round((width * scale) / 2) * 2);
      height = Math.max(2, Math.round((height * scale) / 2) * 2);
    }
  }
  const fps = options.fps
    ? Number(options.fps)
    : preset === 'draft'
      ? Math.min(RENDER_PRESETS.draft.defaultFps, Number(project.canvas.fps) || 30)
      : (Number(project.canvas.fps) || 60);

  const cpuHalf = Math.max(1, Math.floor((cpus()?.length || 2) / 2));
  const requestedWorkers = options.workers === undefined || options.workers === 'auto'
    ? Math.min(4, cpuHalf)
    : Math.max(1, Math.min(4, Math.round(Number(options.workers) || 1)));

  return { preset, pipeline, width, height, fps, maxWorkers: requestedWorkers };
}

const SKIA_NATIVE_TRANSITIONS = new Set(['cut', 'crossfade', 'zoom-push', 'slide-wipe', 'glow-dissolve']);

export function isSkiaScene(scene) {
  if (!scene) return false;
  return scene.type === 'capture-step' || scene.type === 'video-clip';
}

/**
 * Splits frames [0, frameCount) into contiguous Fast Track (Skia) and DOM Track (Chromium)
 * segments, optionally isolating scene/transition boundaries for deterministic segment caching,
 * then subdivides long DOM segments when parallel workers are beneficial.
 */
export function planRenderSegments(
  project,
  timeline,
  { fps, frameCount, pipeline = 'auto', maxWorkers = 2, preset = 'master', cacheSegments = false },
) {
  if (pipeline === 'chromium') {
    const allIndices = (project.tracks?.visual || []).map((_, idx) => idx);
    return {
      segments: [{ index: 0, track: 'dom', startFrame: 0, endFrame: frameCount, sceneIndices: allIndices }],
      mode: 'chromium',
      workerCount: 1,
    };
  }

  const rawSegments = [];
  for (let frame = 0; frame < frameCount; frame += 1) {
    const timeMs = (frame / fps) * 1000;
    const state = sampleTimelineState(timeline, timeMs);
    const visual = project.tracks.visual[state.sceneIndex];
    const prevVisual = state.sceneTransition?.active && state.sceneTransition.prevSceneIndex >= 0
      ? project.tracks.visual[state.sceneTransition.prevSceneIndex]
      : null;
    const advancedTransition = Boolean(state.sceneTransition?.active && !SKIA_NATIVE_TRANSITIONS.has(state.sceneTransition.type));
    const track = !advancedTransition && isSkiaScene(visual) && (!prevVisual || isSkiaScene(prevVisual)) ? 'skia' : 'dom';
    const group = cacheSegments
      ? (state.sceneTransition?.active ? `tx:${state.sceneTransition.prevSceneIndex}->${state.sceneIndex}` : `sc:${state.sceneIndex}`)
      : null;
    const last = rawSegments.at(-1);
    if (last && last.track === track && (!cacheSegments || last.group === group)) {
      last.endFrame = frame + 1;
      last.sceneIndicesSet.add(state.sceneIndex);
      if (state.sceneTransition?.active && state.sceneTransition.prevSceneIndex >= 0) {
        last.sceneIndicesSet.add(state.sceneTransition.prevSceneIndex);
      }
    } else {
      const sceneIndicesSet = new Set([state.sceneIndex]);
      if (state.sceneTransition?.active && state.sceneTransition.prevSceneIndex >= 0) {
        sceneIndicesSet.add(state.sceneTransition.prevSceneIndex);
      }
      rawSegments.push({ track, group, startFrame: frame, endFrame: frame + 1, sceneIndicesSet });
    }
  }

  const domFramesTotal = rawSegments.filter((s) => s.track === 'dom').reduce((sum, s) => sum + (s.endFrame - s.startFrame), 0);
  const skiaFramesTotal = frameCount - domFramesTotal;
  const minFramesPerWorker = preset === 'draft' ? 45 : 30;
  const effectiveMaxWorkers = domFramesTotal < minFramesPerWorker * 2
    ? 1
    : Math.min(maxWorkers, Math.max(1, Math.floor(domFramesTotal / minFramesPerWorker)));

  const segments = [];
  for (const seg of rawSegments) {
    const span = seg.endFrame - seg.startFrame;
    const sceneIndices = [...seg.sceneIndicesSet].sort((a, b) => a - b);
    if (seg.track === 'dom' && effectiveMaxWorkers > 1 && span >= minFramesPerWorker * 2) {
      const parts = Math.min(effectiveMaxWorkers, Math.max(2, Math.floor(span / minFramesPerWorker)));
      const chunk = Math.ceil(span / parts);
      for (let cursor = seg.startFrame; cursor < seg.endFrame; cursor += chunk) {
        segments.push({
          index: segments.length,
          track: 'dom',
          startFrame: cursor,
          endFrame: Math.min(seg.endFrame, cursor + chunk),
          sceneIndices,
          ...(seg.group ? { group: seg.group } : {}),
        });
      }
    } else {
      segments.push({
        index: segments.length,
        track: seg.track,
        startFrame: seg.startFrame,
        endFrame: seg.endFrame,
        sceneIndices,
        ...(seg.group ? { group: seg.group } : {}),
      });
    }
  }

  const domSegments = segments.filter((s) => s.track === 'dom');
  const workerCount = Math.min(maxWorkers, Math.max(1, domSegments.length));
  let mode = 'skia';
  if (domFramesTotal > 0 && skiaFramesTotal > 0) mode = 'hybrid';
  else if (domFramesTotal > 0) mode = workerCount > 1 ? 'dom-parallel' : 'dom-single';

  return { segments, mode, workerCount };
}
