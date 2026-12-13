import { createHash } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  utimesSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sampleTimelineState } from '../../core/motion-engine.js';
import { resolveProjectAsset } from '../workspace.mjs';

export const SEGMENT_CACHE_SCHEMA = 'clickvideo.render-segment-cache/1';

const SKILL_SCENES_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../visual-skills/scenes');

export function renderCacheDir(projectDir) {
  return join(resolve(projectDir), '.cache', 'render-segments');
}

function digestFile(absPath) {
  if (!absPath || !existsSync(absPath)) return null;
  const st = statSync(absPath);
  if (!st.isFile()) return null;
  return 'sha256:' + createHash('sha256').update(readFileSync(absPath)).digest('hex');
}

function digestDir(absDir) {
  if (!absDir || !existsSync(absDir) || !statSync(absDir).isDirectory()) return null;
  const items = [];
  for (const entry of readdirSync(absDir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
    if (entry.name === 'node_modules' || entry.name === '.git' || entry.name.startsWith('.')) continue;
    const child = join(absDir, entry.name);
    if (entry.isDirectory()) items.push([entry.name, digestDir(child)]);
    else if (entry.isFile()) items.push([entry.name, digestFile(child)]);
  }
  return items;
}

function digestValue(val) {
  if (val == null) return null;
  return createHash('sha256').update(String(val)).digest('hex');
}

function captureDigest(projectDir, cap) {
  if (!cap) return null;
  const crops = {};
  for (const [k, v] of Object.entries(cap.crops || {}).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    crops[k] = {
      ...v,
      fileDigest: v?.src ? digestFile(resolveProjectAsset(projectDir, v.src)) : null,
    };
  }
  const interactions = (cap.interactions || []).map((it) => ({
    ...it,
    beforeDigest: it?.beforeSrc ? digestFile(resolveProjectAsset(projectDir, it.beforeSrc)) : null,
    afterDigest: it?.afterSrc ? digestFile(resolveProjectAsset(projectDir, it.afterSrc)) : null,
  }));
  return {
    id: cap.id,
    kind: cap.kind,
    pageUrl: cap.pageUrl,
    width: cap.width,
    height: cap.height,
    regions: cap.regions || {},
    srcDigest: cap.src ? digestFile(resolveProjectAsset(projectDir, cap.src)) : null,
    afterDigest: cap.afterSrc ? digestFile(resolveProjectAsset(projectDir, cap.afterSrc)) : null,
    clipDigest: cap.clipSrc ? digestFile(resolveProjectAsset(projectDir, cap.clipSrc)) : null,
    clipDurationMs: cap.clipDurationMs || 0,
    crops,
    interactions,
  };
}

function resolveTouchedSceneIndices(timeline, segment, fps) {
  if (Array.isArray(segment.sceneIndices) && segment.sceneIndices.length) {
    return [...new Set(segment.sceneIndices)].sort((a, b) => a - b);
  }
  const set = new Set();
  const sampleFrames = [
    segment.startFrame,
    Math.floor((segment.startFrame + segment.endFrame - 1) / 2),
    Math.max(segment.startFrame, segment.endFrame - 1),
  ];
  for (const frame of sampleFrames) {
    const state = sampleTimelineState(timeline, (frame / fps) * 1000);
    if (Number.isInteger(state.sceneIndex)) set.add(state.sceneIndex);
    if (state.sceneTransition?.active && state.sceneTransition.prevSceneIndex >= 0) {
      set.add(state.sceneTransition.prevSceneIndex);
    }
  }
  return [...set].sort((a, b) => a - b);
}

/**
 * Computes a deterministic SHA-256 content key for one render segment so unchanged
 * scenes hit disk cache cleanly while any visual, timing, capture, style, or caption edit misses.
 */
export function computeSegmentCacheKey({
  project,
  timeline,
  projectDir,
  safeFrames = {},
  segment,
  frameCount,
  fps,
  width,
  height,
  encoder,
  preset,
  watermark = null,
  style = null,
  energy = [],
  beatGrid = null,
  gpuAccelerated = false,
  motionBlurSamples = 1,
  shutterAngle = 180,
}) {
  const touchedIndices = resolveTouchedSceneIndices(timeline, segment, fps);
  const segStartMs = (segment.startFrame / fps) * 1000;
  const segEndMs = (segment.endFrame / fps) * 1000;

  const referencedCaptureIds = new Set();
  let needsAllCaptures = false;

  const touchedScenes = touchedIndices.map((idx) => {
    const scene = project.tracks?.visual?.[idx] || null;
    const tlScene = timeline.scenes?.[idx] || null;
    if (scene?.type === 'code-scene') {
      if (Array.isArray(scene.captureRefs) && scene.captureRefs.length) {
        for (const id of scene.captureRefs) referencedCaptureIds.add(id);
      } else {
        needsAllCaptures = true;
      }
    }

    let entryDigest = null;
    if (scene?.entry) {
      const absEntry = resolveProjectAsset(projectDir, scene.entry);
      const norm = String(scene.entry).replaceAll('\\', '/');
      entryDigest = norm.startsWith('scenes/') ? digestDir(dirname(absEntry)) : digestFile(absEntry);
    } else if (scene?.skillId && !scene.skillId.startsWith('user:')) {
      entryDigest = digestDir(join(SKILL_SCENES_ROOT, scene.skillId));
    } else if (scene?.virtualSkill) {
      entryDigest = digestDir(join(SKILL_SCENES_ROOT, scene.virtualSkill));
    }

    const framesDigest = scene?.type === 'capture-step'
      ? [digestValue(safeFrames[scene.id]), digestValue(safeFrames[`${scene.id}:after`])]
      : null;

    const clipDigest = scene?.type === 'video-clip' && scene.src
      ? digestFile(resolveProjectAsset(projectDir, scene.src))
      : null;

    const blocks = (project.script?.blocks || []).filter((b) => b.sceneId === scene?.id);
    const voiceCues = (project.tracks?.audio?.voiceovers || [])
      .filter((v) => v.sceneId === scene?.id)
      .map((v) => ({ id: v.id, startMs: v.startMs, cues: v.cues || [] }));

    return {
      idx,
      scene,
      timelineScene: tlScene ? { startMs: tlScene.startMs, endMs: tlScene.endMs, sceneTransition: tlScene.sceneTransition || null } : null,
      entryDigest,
      framesDigest,
      clipDigest,
      blocks,
      voiceCues,
    };
  });

  const captures = (project.captures || [])
    .filter((cap) => needsAllCaptures || referencedCaptureIds.has(cap.id))
    .map((cap) => captureDigest(projectDir, cap));

  const captions = (project.tracks?.captions || []).filter(
    (c) => (c.endMs ?? Infinity) >= segStartMs - 100 && (c.startMs ?? 0) <= segEndMs + 100,
  );

  const camera = (project.tracks?.camera || []).filter(
    (c) => (c.endMs ?? Infinity) >= segStartMs - 100 && (c.startMs ?? 0) <= segEndMs + 100,
  );

  const webcam = (project.tracks?.webcam || [])
    .filter((w) => ((w.startMs || 0) + (w.durationMs || 0)) >= segStartMs - 100 && (w.startMs || 0) <= segEndMs + 100)
    .map((w) => ({ ...w, fileDigest: w.src ? digestFile(resolveProjectAsset(projectDir, w.src)) : null }));

  const director = project.director
    ? {
        aspectRatio: project.director.aspectRatio,
        backdrop: project.director.backdrop,
        cursor: project.director.cursor,
        highlight: project.director.highlight,
        motion: project.director.motion,
        captionStyle: project.director.captionStyle,
        callout: project.director.callout,
        timelineCuts: project.director.timelineCuts,
        intro: project.director.intro,
        outro: project.director.outro,
      }
    : null;

  const chapterIds = [];
  for (const s of timeline.scenes || []) {
    const cid = s.chapterId || s.id;
    if (!chapterIds.includes(cid)) chapterIds.push(cid);
  }

  const payload = {
    schema: SEGMENT_CACHE_SCHEMA,
    track: segment.track,
    startFrame: segment.startFrame,
    endFrame: segment.endFrame,
    frameCount,
    fps,
    width,
    height,
    encoder,
    preset,
    watermark: watermark || null,
    gpuAccelerated: Boolean(gpuAccelerated),
    motionBlurSamples: Math.max(1, Math.round(Number(motionBlurSamples) || 1)),
    shutterAngle: Math.round(Number(shutterAngle) || 180),
    style,
    beatGrid: beatGrid || null,
    director,
    timelineContext: {
      totalScenes: (project.tracks?.visual || []).length,
      sourceTotalMs: timeline.sourceTotalMs || timeline.totalMs || 0,
      totalMs: timeline.totalMs || 0,
      chapterIds,
    },
    scenes: touchedScenes,
    captures,
    captions,
    camera,
    webcam,
    energySlice: (energy || []).slice(segment.startFrame, segment.endFrame).map((v) => Math.round((Number(v) || 0) * 1000)),
  };

  return createHash('sha256').update(JSON.stringify(payload)).digest('hex').slice(0, 32);
}

export function lookupCachedSegment(projectDir, key) {
  if (!projectDir || !key) return null;
  const cachedPath = join(renderCacheDir(projectDir), `${key}.mp4`);
  try {
    const st = statSync(cachedPath);
    if (!st.isFile() || st.size <= 0) return null;
    const now = new Date();
    try { utimesSync(cachedPath, now, now); } catch {}
    return cachedPath;
  } catch {
    return null;
  }
}

export function pruneRenderCache(projectDir, { maxFiles = 64, maxBytes = 512 * 1024 * 1024 } = {}) {
  const dir = renderCacheDir(projectDir);
  if (!existsSync(dir)) return { kept: 0, removed: 0 };
  const entries = readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isFile() && d.name.endsWith('.mp4') && !d.name.startsWith('.tmp_'))
    .map((d) => {
      const path = join(dir, d.name);
      const st = statSync(path);
      return { path, size: st.size, mtimeMs: st.mtimeMs };
    })
    .sort((a, b) => b.mtimeMs - a.mtimeMs);

  let totalBytes = 0;
  let kept = 0;
  let removed = 0;
  for (let i = 0; i < entries.length; i += 1) {
    const item = entries[i];
    if (i < maxFiles && totalBytes + item.size <= maxBytes) {
      totalBytes += item.size;
      kept += 1;
    } else {
      try { unlinkSync(item.path); removed += 1; } catch {}
    }
  }
  return { kept, removed };
}

export function commitCachedSegment(projectDir, key, tempFilePath) {
  const dir = renderCacheDir(projectDir);
  mkdirSync(dir, { recursive: true });
  const dest = join(dir, `${key}.mp4`);
  try {
    renameSync(tempFilePath, dest);
  } catch (err) {
    if (err?.code === 'EXDEV' || err?.code === 'EEXIST' || err?.code === 'EPERM') {
      copyFileSync(tempFilePath, dest);
      try { unlinkSync(tempFilePath); } catch {}
    } else {
      throw err;
    }
  }
  pruneRenderCache(projectDir);
  return dest;
}
