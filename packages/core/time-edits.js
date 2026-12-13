/** Non-destructive cuts use source time, shared by picture, captions and audio. */
export function normalizeTimeCuts(input = [], durationMs = Infinity) {
  const ordered = input.filter((cut) => Number.isFinite(cut.startMs) && Number.isFinite(cut.endMs))
    .map((cut) => ({ startMs: Math.max(0, cut.startMs), endMs: Math.min(durationMs, cut.endMs), reason: String(cut.reason || 'edit').slice(0, 48) }))
    .filter((cut) => cut.endMs > cut.startMs).sort((a, b) => a.startMs - b.startMs).slice(0, 2000);
  const result = [];
  for (const cut of ordered) {
    const last = result.at(-1);
    if (last && cut.startMs <= last.endMs) last.endMs = Math.max(last.endMs, cut.endMs);
    else result.push({ ...cut });
  }
  return result;
}
export function outputTimeForSource(sourceMs, cuts = []) {
  let removed = 0;
  for (const cut of cuts) {
    if (sourceMs <= cut.startMs) break;
    removed += Math.min(sourceMs, cut.endMs) - cut.startMs;
  }
  return Math.max(0, sourceMs - removed);
}
export function sourceTimeForOutput(outputMs, cuts = []) {
  let source = Math.max(0, outputMs), removed = 0;
  for (const cut of cuts) {
    if (outputMs < cut.startMs - removed) break;
    source += cut.endMs - cut.startMs; removed += cut.endMs - cut.startMs;
  }
  return source;
}
export function cutContains(timeMs, cuts = []) { return cuts.some((cut) => timeMs >= cut.startMs && timeMs < cut.endMs); }

export function isRangeCut(cuts = [], startMs = 0, endMs = 0) {
  const s = Math.max(0, Number(startMs) || 0);
  const e = Math.max(0, Number(endMs) || 0);
  if (e <= s || !Array.isArray(cuts) || !cuts.length) return false;
  const mid = (s + e) / 2;
  if (cutContains(mid, cuts)) return true;
  let overlap = 0;
  for (const cut of cuts) {
    overlap += Math.max(0, Math.min(e, cut.endMs) - Math.max(s, cut.startMs));
  }
  return overlap / (e - s) >= 0.6;
}

export function toggleTimeCut(cuts = [], startMs = 0, endMs = 0, reason = 'transcript') {
  const s = Math.max(0, Math.round(Number(startMs) || 0));
  const e = Math.max(0, Math.round(Number(endMs) || 0));
  const normalized = normalizeTimeCuts(cuts);
  if (e <= s) return normalized;
  let overlap = 0;
  for (const cut of normalized) {
    overlap += Math.max(0, Math.min(e, cut.endMs) - Math.max(s, cut.startMs));
  }
  const mid = (s + e) / 2;
  if (cutContains(mid, normalized) || overlap / (e - s) >= 0.5) {
    const remaining = [];
    for (const cut of normalized) {
      if (cut.endMs <= s || cut.startMs >= e) {
        remaining.push(cut);
      } else {
        if (cut.startMs < s && s - cut.startMs > 1) remaining.push({ ...cut, endMs: s });
        if (cut.endMs > e && cut.endMs - e > 1) remaining.push({ ...cut, startMs: e });
      }
    }
    return normalizeTimeCuts(remaining);
  }
  return normalizeTimeCuts([...normalized, { startMs: s, endMs: e, reason }]);
}

export function cutPcm(samples, sampleRate = 48000, channels = 1, cuts = []) {
  const duration = samples.length / channels / sampleRate * 1000;
  const ranges = normalizeTimeCuts(cuts, duration).map((cut) => ({
    start: Math.round(cut.startMs * sampleRate / 1000) * channels,
    end: Math.round(cut.endMs * sampleRate / 1000) * channels,
  }));
  const count = samples.length - ranges.reduce((sum, cut) => sum + cut.end - cut.start, 0);
  const output = new Float32Array(Math.max(0, count)); let source = 0, target = 0;
  for (const range of ranges) {
    output.set(samples.subarray(source, range.start), target); target += range.start - source; source = range.end;
  }
  output.set(samples.subarray(source), target); return output;
}
