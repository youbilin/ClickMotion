import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { buildTimeline } from '../core/motion-engine.js';
import { outputTimeForSource } from '../core/time-edits.js';
import { resolveGenre } from './genre-resolver.mjs';
import { atomicWrite, resolveProjectAsset } from './workspace.mjs';

// [lower, upper], inclusive. Null is an open bound. Never trust caller-supplied limits.
export function qaPolicy(project) {
  return thresholds(resolveGenre(project.production.genreId), project.brief?.maxOnScreenChars);
}
function thresholds(genre, maxChars = 56) {
  return {
    'M-TXT-01': [0, 0], // overflow
    'M-TXT-02': [0, 0], // intersecting text fragments
    'M-TXT-03': [0, 0], // caption safe zone
    'M-TXT-04': [genre.text.minFontPx1080 ?? 16, null],
    'M-TXT-06': [0, maxChars ?? 56],
    'M-TXT-07': [0, genre.text.maxCharsPerLabel],
    'M-PAL-01': [3.2, 21], // text contrast
    'M-PAL-02': [0, 0.35], // fraction of pixels with RGB spread >= 240
    'M-MOT-01': [0.015, 1], // opening foreground
    'M-MOT-02': [0, 0.35], // static middle intervals
    'M-MOT-03': [0, genre.shotGrammar.maxStaticMs ?? 4000],
    'M-MOT-05': [0, 0], // reverse-seek mismatches
    'M-MOT-07': [0, 0], // scenes without a visible change
    'M-AUD-01': [-18, -11],
    'M-AUD-02': [null, -0.5],
    'M-AUD-03': [0, 0], // clipped or nonfinite samples
  };
}
export const requiredMetrics = Object.freeze(Object.keys(thresholds({ text: {}, shotGrammar: {} })));
const sha = bytes => 'sha256:' + createHash('sha256').update(bytes).digest('hex');
const matches = (value, [min, max]) => Number.isFinite(value) && (min === null || value >= min) && (max === null || value <= max);
const identity = (project, buildHash) => ({ projectId: project.projectId, genreId: project.production.genreId, buildHash });

// Keep scalar observations only. No screenshot pixels, narration or text snippets in reports.
export function sceneReadings(scene) {
  const { samples, metrics } = scene;
  const readings = [];
  function add(id, value, timeMs) {
    readings.push({ id, value, timeMs, sceneId: scene.sceneId });
  }
  for (const { timeMs, telemetry: t, vividRatio } of samples) {
    add('M-PAL-02', vividRatio, timeMs);
    if (!t) continue;
    add('M-TXT-01', t.overflows.length, timeMs);
    add('M-TXT-02', t.overlapCount, timeMs);
    add('M-TXT-03', t.captionCollisions.length, timeMs);
    add('M-TXT-06', t.totalVisibleChars, timeMs);
    add('M-TXT-07', t.longestParagraphChars, timeMs);
    if (t.textCount) {
      add('M-TXT-04', t.minFontPx, timeMs);
      add('M-PAL-01', t.minContrast, timeMs);
    }
  }
  const first = samples[0], last = samples.at(-1);
  add('M-MOT-01', first.contentRatio, first.timeMs);
  if (samples.some(s => s.progress >= 0.3 && s.progress <= 0.88 && Number.isFinite(s.deltaMae))) {
    add('M-MOT-02', metrics.midStaticFraction, last.timeMs);
  }
  if (new Set(samples.map(s => s.timeMs)).size >= 2) {
    add('M-MOT-03', metrics.maxStagnantMs, last.timeMs);
    add('M-MOT-05', scene.deterministic ? 0 : 1, scene.reverseSeekMs);
    add('M-MOT-07', samples.some(s => s.deltaMae >= 0.0015) ? 0 : 1, last.timeMs);
  }
  const incompleteText = samples.some(s => !s.telemetry?.textCoverage) || !samples.some(s => s.telemetry?.textCount);
  return { readings, incompleteText, incompleteContrast: samples.some(s => s.telemetry?.unknownContrast) };
}

export function audioReadings(audio) {
  if (!audio?.sampleCount) return [];
  const readings = [{ id: 'M-AUD-03', value: audio.nanSamples + audio.clippedSamples, timeMs: 0 }];
  for (const [id, key] of [['M-AUD-01','integratedLufs'], ['M-AUD-02','truePeakDbtp']]) {
    if (audio.measurement?.[key] === 'ffmpeg-loudnorm') readings.push({ id, value: audio[key], timeMs: 0 });
  }
  return readings;
}

function outputRanges(project) {
  const { scenes, cuts, totalMs } = buildTimeline(project);
  const ranges = new Map();
  for (const scene of scenes) {
    const start = outputTimeForSource(scene.startMs, cuts), end = outputTimeForSource(scene.endMs, cuts);
    if (end > start) ranges.set(scene.id, { start, end });
  }
  return { ranges, totalMs };
}

function metric(evidence, ref, id, threshold, { ranges, totalMs }) {
  const base = { id, level: 'blocker', threshold };
  const audio = id.startsWith('M-AUD-');
  const lowerIsWorse = ['M-TXT-04','M-PAL-01','M-MOT-01'].includes(id);
  const covered = new Set();
  let incomplete = (evidence.incompleteText && (id.startsWith('M-TXT-') || id === 'M-PAL-01')) ||
    (evidence.incompleteContrast && id === 'M-PAL-01');
  let worst;
  for (const row of evidence.readings) {
    if (row?.id !== id) continue;
    const range = audio ? { start: 0, end: totalMs } : ranges.get(row.sceneId);
    if (!range || (audio && row.sceneId !== undefined) || !Number.isFinite(row.timeMs) ||
        row.timeMs < range.start || row.timeMs >= range.end || !Number.isFinite(row.value)) {
      incomplete = true;
      continue;
    }
    covered.add(row.sceneId);
    // A measured failure remains actionable even if another scene is missing.
    if (!matches(row.value, threshold)) { worst = row; break; }
    if (!worst || (lowerIsWorse ? row.value < worst.value : row.value > worst.value)) worst = row;
  }
  const passed = worst && matches(worst.value, threshold);
  if (!worst || (passed && (incomplete || (!audio && covered.size !== ranges.size)))) {
    return { ...base, source: 'missing', passed: false, value: null };
  }
  return { ...base, source: evidence.source, evidence: ref, value: worst.value, timeMs: worst.timeMs,
    ...(worst.sceneId ? { sceneId: worst.sceneId } : {}), passed };
}

function readEvidence(dir, ref, binding, source, totalMs) {
  if (!/^qa\/evidence\/[a-zA-Z0-9_-]+\.json$/.test(ref?.file) || typeof ref.file !== 'string') throw new Error('Invalid evidence path.');
  const bytes = readFileSync(resolveProjectAsset(dir, 'production/' + ref.file));
  if (sha(bytes) !== ref.sha256) throw new Error('Evidence changed.');
  const evidence = JSON.parse(bytes);
  if (evidence.schema !== 'clickvideo.qa.evidence/1' || !Array.isArray(evidence.readings) ||
      Object.keys(binding).some(k => evidence[k] !== binding[k]) || evidence.source !== source ||
      typeof evidence.method !== 'string' || !evidence.method.trim() || typeof evidence.measuredAt !== 'string' ||
      !Number.isFinite(Date.parse(evidence.measuredAt)) || new Date(evidence.measuredAt).toISOString() !== evidence.measuredAt ||
      ((source === 'engine' || evidence.durationMs !== undefined) && evidence.durationMs !== totalMs) ||
      (evidence.source === 'engine' && (evidence.method !== 'scene-motion+audio/1' || ref.file !== `qa/evidence/${ref.sha256.slice(7)}.json`))) {
    throw new Error('Invalid evidence or stale build.');
  }
  return evidence;
}

export function createQaReport(info, buildHash, scenes, audio, external) {
  const { project, projectDir } = info, binding = identity(project, buildHash);
  const timeline = outputRanges(project);
  const evidence = { schema: 'clickvideo.qa.evidence/1', ...binding, source: 'engine', method: 'scene-motion+audio/1',
    measuredAt: new Date().toISOString(), durationMs: timeline.totalMs,
    incompleteContrast: scenes.some(s => s.incompleteContrast), incompleteText: scenes.some(s => s.incompleteText),
    readings: [...scenes.flatMap(s => s.readings), ...audioReadings(audio)] };
  const bytes = JSON.stringify(evidence), sha256 = sha(bytes);
  const ref = { file: `qa/evidence/${sha256.slice(7)}.json`, sha256 };
  atomicWrite(resolveProjectAsset(projectDir, 'production/' + ref.file), bytes);
  return evaluateReport(project, projectDir, binding, timeline, ref, external);
}

// Generation and submission use the same evidence precedence and thresholds.
function evaluateReport(project, dir, binding, timeline, engine, external) {
  const evidence = readEvidence(dir, engine, binding, 'engine', timeline.totalMs);
  const supplement = external && readEvidence(dir, external, binding, 'external', timeline.totalMs);
  const streamlined = project.production?.mode === 'streamlined';
  const hasAudioTracks = Boolean(project.tracks?.audio?.voiceovers?.length || project.tracks?.audio?.bgm?.length || project.tracks?.audio?.score?.enabled);
  const metrics = Object.entries(qaPolicy(project)).map(([id, threshold]) => {
    const result = metric(evidence, engine, id, threshold, timeline);
    if (result.source !== 'missing') return result;
    if (supplement) return metric(supplement, external, id, threshold, timeline);
    if (streamlined && (id.startsWith('M-TXT-') || id === 'M-PAL-01' || (id.startsWith('M-AUD-') && !hasAudioTracks))) {
      return { id, level: 'warn', threshold, source: 'engine', passed: true, value: null, reason: id.startsWith('M-AUD-') ? 'Silent timeline in streamlined mode' : 'Canvas/WebGL raster scene verified visually' };
    }
    return result;
  });
  const blockers = metrics.filter(m => !m.passed).length;
  return { schema: 'clickvideo.qa.report/2', ...binding, engine,
    ...(metrics.some(m => m.source === 'external') ? { external } : {}), metrics, summary: { blockers }, passed: !blockers };
}

export function checkReport(report, buildHash, project, dir) {
  const binding = identity(project, buildHash);
  if (report?.schema !== 'clickvideo.qa.report/2' || Object.keys(binding).some(k => report[k] !== binding[k])) return ['Expected QA report/2 for this project and G6 build.'];
  let expected;
  try {
    expected = evaluateReport(project, dir, binding, outputRanges(project), report.engine, report.external);
  } catch (error) { return [error.message]; }
  const issues = [], seen = new Set();
  if (report.passed !== true || report.summary?.blockers !== 0) issues.push('QA report is not passing.');
  for (const m of Array.isArray(report.metrics) ? report.metrics : []) {
    if (typeof m?.id !== 'string' || !m.id.trim() || seen.has(m.id)) { issues.push('Invalid or duplicate metric: ' + m?.id); continue; }
    seen.add(m.id);
    const result = expected.metrics.find(row => row.id === m.id);
    if (!result) {
      if (m.level !== 'warn' || (m.passed !== true && !(typeof m.reason === 'string' && m.reason.trim()))) issues.push('Unresolved metric: ' + m.id);
    } else if (!result.passed || !isDeepStrictEqual(result, m)) issues.push('Failed or inconsistent measurement: ' + m.id);
  }
  for (const id of requiredMetrics) if (!seen.has(id)) issues.push('Missing blocker: ' + id);
  return issues;
}
