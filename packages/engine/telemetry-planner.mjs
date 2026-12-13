import { existsSync, readFileSync } from 'node:fs';
import { clamp, createProject, normalizeCameraBlock, normalizeSpeedRamps, round } from '../core/model.js';
import { normalizeTimeCuts } from '../core/time-edits.js';
import { buildTimeline, computeCamera } from '../core/motion-engine.js';
import { readProject, resolveProjectAsset, writeProject } from './workspace.mjs';

const ACTION_KINDS = new Set([
  'click',
  'left_click',
  'right-click',
  'right_click',
  'double_click',
  'type',
  'keystroke',
  'shortcut',
]);

function eventTimeMs(ev) {
  const raw = ev?.tMs ?? ev?.t_ms ?? ev?.timeMs ?? ev?.atMs;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? Math.round(n) : null;
}

function normalizeTelemetryEvents(events = [], durationMs = Infinity) {
  const out = [];
  for (const ev of Array.isArray(events) ? events : []) {
    if (!ev || typeof ev !== 'object') continue;
    const tMs = eventTimeMs(ev);
    if (tMs === null || tMs > durationMs) continue;
    const kind = String(ev.kind || ev.type || '').toLowerCase();
    if (!ACTION_KINDS.has(kind)) continue;
    const nx = Number(ev.nx ?? ev.x);
    const ny = Number(ev.ny ?? ev.y);
    if (!Number.isFinite(nx) || !Number.isFinite(ny)) continue;
    out.push({
      tMs,
      kind,
      nx: clamp(nx, 0, 1),
      ny: clamp(ny, 0, 1),
      ...(ev.keystroke ? { keystroke: String(ev.keystroke) } : {}),
    });
  }
  return out.sort((a, b) => a.tMs - b.tMs);
}

/**
 * Pure telemetry planner:
 * - Clusters dense clicks/shortcuts in time & space into smooth Z1 camera zoom blocks
 * - Identifies dead-air gaps (`>= idleThresholdMs`) for idle speed-ramps (`speedRamps`)
 *   and optional reversible cuts (`idleCuts`).
 */
export function planTelemetryCameraAndRamps({
  events = [],
  durationMs = 0,
  sceneStartMs = 0,
  defaultScale = 1.6,
  idleThresholdMs = 2400,
  idleRate = 3.0,
  zoomHoldMs = 1300,
  clusterGapMs = 1400,
  clusterRadius = 0.22,
} = {}) {
  const safeDur = Math.max(0, Math.round(Number(durationMs) || 0));
  const safeSceneStart = Math.max(0, Math.round(Number(sceneStartMs) || 0));
  const scale = clamp(defaultScale, 1.05, 2.6);
  const validEvents = normalizeTelemetryEvents(events, safeDur || Infinity);
  if (!validEvents.length) {
    return { cameraBlocks: [], speedRamps: [], idleCuts: [], eventCount: 0 };
  }

  const effectiveDur = safeDur || (validEvents.at(-1).tMs + zoomHoldMs);
  const clusters = [];
  for (const ev of validEvents) {
    const cur = clusters.at(-1);
    if (
      cur
      && ev.tMs - cur.endMs <= clusterGapMs
      && Math.hypot(ev.nx - cur.anchorNx, ev.ny - cur.anchorNy) <= clusterRadius
    ) {
      cur.events.push(ev);
      cur.endMs = ev.tMs;
      const count = cur.events.length;
      cur.anchorNx = cur.events.reduce((s, item) => s + item.nx, 0) / count;
      cur.anchorNy = cur.events.reduce((s, item) => s + item.ny, 0) / count;
    } else {
      clusters.push({
        events: [ev],
        startMs: ev.tMs,
        endMs: ev.tMs,
        anchorNx: ev.nx,
        anchorNy: ev.ny,
      });
    }
  }

  const cameraBlocks = [];
  for (let i = 0; i < clusters.length; i += 1) {
    const c = clusters[i];
    const leadIn = Math.min(360, c.startMs);
    const localStart = Math.max(0, c.startMs - leadIn);
    const localEnd = Math.min(effectiveDur, c.endMs + zoomHoldMs);
    if (localEnd - localStart < 400) continue;

    const absStart = safeSceneStart + localStart;
    const absEnd = safeSceneStart + localEnd;
    const cam = computeCamera(c.anchorNx, c.anchorNy, scale);
    const entryEnd = Math.min(absEnd, absStart + Math.min(420, Math.round((absEnd - absStart) * 0.35)));
    const pullStart = Math.max(entryEnd, absEnd - Math.min(360, Math.round((absEnd - absStart) * 0.25)));

    const keyframes = [
      { timeMs: absStart, fx: 0.5, fy: 0.5, scale: 1, easing: 'smooth' },
      { timeMs: entryEnd, fx: cam.fx, fy: cam.fy, scale: cam.scale, easing: 'smooth' },
    ];
    for (const ev of c.events.slice(1)) {
      const evCam = computeCamera(ev.nx, ev.ny, cam.scale);
      const t = clamp(safeSceneStart + ev.tMs, entryEnd, pullStart);
      keyframes.push({ timeMs: t, fx: evCam.fx, fy: evCam.fy, scale: evCam.scale, easing: 'glide' });
    }
    keyframes.push({ timeMs: pullStart, fx: cam.fx, fy: cam.fy, scale: cam.scale, easing: 'glide' });
    keyframes.push({ timeMs: absEnd, fx: 0.5, fy: 0.5, scale: 1, easing: 'glide' });

    cameraBlocks.push(normalizeCameraBlock({
      id: `cam_tel_${i + 1}`,
      source: 'auto',
      startMs: absStart,
      endMs: absEnd,
      pullOutAfterMs: absEnd - pullStart,
      keyframes,
    }));
  }

  const speedRamps = [];
  const idleCuts = [];
  const gapPad = 350;
  const boundaries = [0, ...validEvents.map((e) => e.tMs), effectiveDur];
  for (let i = 0; i < boundaries.length - 1; i += 1) {
    const a = boundaries[i];
    const b = boundaries[i + 1];
    const span = b - a;
    if (span >= idleThresholdMs) {
      const rampStart = a + (i === 0 ? 0 : gapPad);
      const rampEnd = b - (i === boundaries.length - 2 ? 0 : gapPad);
      if (rampEnd - rampStart >= 600) {
        speedRamps.push({
          id: `ramp_idle_${speedRamps.length + 1}`,
          startMs: Math.round(rampStart),
          endMs: Math.round(rampEnd),
          rate: round(clamp(idleRate, 1.25, 8), 2),
          reason: 'idle-fast-forward',
        });
        idleCuts.push({
          startMs: safeSceneStart + Math.round(rampStart),
          endMs: safeSceneStart + Math.round(rampEnd),
          reason: 'idle-telemetry',
        });
      }
    }
  }

  return {
    cameraBlocks,
    speedRamps: normalizeSpeedRamps(speedRamps),
    idleCuts: normalizeTimeCuts(idleCuts),
    eventCount: validEvents.length,
  };
}

export function applyTelemetryPlan(
  projectPath,
  {
    sceneId = null,
    mode = 'zoom-and-ramp',
    defaultScale = 1.6,
    idleThresholdMs = 2400,
    idleRate = 3.0,
    expectedRevision,
    updatedBy = 'studio',
  } = {},
) {
  const { project, projectDir } = readProject(projectPath);
  if (expectedRevision !== undefined && expectedRevision !== project.revision) {
    throw new Error('The project changed. Reload before editing.');
  }
  const clipScene = sceneId
    ? project.tracks.visual.find((s) => s.id === sceneId)
    : project.tracks.visual.find((s) => s.type === 'video-clip' && s.eventsSrc);
  if (!clipScene || clipScene.type !== 'video-clip') {
    throw new Error('Select a video-clip scene with telemetry events.');
  }
  if (!clipScene.eventsSrc) {
    throw new Error('This video-clip scene has no telemetry eventsSrc file.');
  }

  const eventsFile = resolveProjectAsset(projectDir, clipScene.eventsSrc);
  if (!existsSync(eventsFile)) {
    throw new Error(`Telemetry file not found: ${clipScene.eventsSrc}`);
  }
  const raw = JSON.parse(readFileSync(eventsFile, 'utf8'));
  const events = Array.isArray(raw) ? raw : (Array.isArray(raw?.events) ? raw.events : []);

  const timeline = buildTimeline(project);
  const sceneTiming = timeline.scenes.find((s) => s.id === clipScene.id);
  const sceneStartMs = sceneTiming ? sceneTiming.startMs : (clipScene.startMs || 0);
  const durationMs = clipScene.durationMs || raw?.durationMs || 0;

  const plan = planTelemetryCameraAndRamps({
    events,
    durationMs,
    sceneStartMs,
    defaultScale,
    idleThresholdMs,
    idleRate,
  });

  const next = structuredClone(project);
  const manualCameras = (next.tracks.camera || []).filter((b) => b.source === 'manual');
  const otherAuto = (next.tracks.camera || []).filter((b) => b.source !== 'manual' && !b.id?.startsWith('cam_tel_'));
  next.tracks.camera = [...otherAuto, ...plan.cameraBlocks, ...manualCameras];

  const targetScene = next.tracks.visual.find((s) => s.id === clipScene.id);
  if (mode === 'zoom-only') {
    delete targetScene.speedRamps;
  } else if (mode === 'cut-idle') {
    delete targetScene.speedRamps;
    const existingCuts = (next.director?.timelineCuts || []).filter((c) => c.reason !== 'idle-telemetry');
    next.director = {
      ...next.director,
      timelineCuts: normalizeTimeCuts([...existingCuts, ...plan.idleCuts]),
    };
  } else {
    targetScene.speedRamps = plan.speedRamps;
  }

  const saved = writeProject(projectDir, createProject(next), {
    expectedRevision: project.revision,
    updatedBy,
  });

  return {
    project: saved,
    sceneId: clipScene.id,
    cameraBlocksAdded: plan.cameraBlocks.length,
    speedRamps: plan.speedRamps,
    idleCuts: mode === 'cut-idle' ? plan.idleCuts : [],
    eventCount: plan.eventCount,
  };
}
