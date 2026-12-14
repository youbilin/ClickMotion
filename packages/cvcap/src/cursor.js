export function interpolateCursorAt(samples, timeMs) {
  if (!Array.isArray(samples) || samples.length === 0) {
    return { t: Math.max(0, Number(timeMs) || 0), nx: 0.5, ny: 0.5, visible: false, shape: 'arrow', down: false };
  }
  const t = Math.max(0, Number(timeMs) || 0);
  if (t <= samples[0].t) {
    return { ...samples[0], t };
  }
  const last = samples[samples.length - 1];
  if (t >= last.t) {
    return { ...last, t };
  }

  let lo = 0;
  let hi = samples.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    if (samples[mid].t <= t) lo = mid + 1;
    else hi = mid - 1;
  }
  const i0 = Math.max(0, hi);
  const i1 = Math.min(samples.length - 1, i0 + 1);
  const a = samples[i0];
  const b = samples[i1];
  const span = b.t - a.t;
  if (span <= 0 || !a.visible || !b.visible) {
    return { ...a, t };
  }
  const u = Math.max(0, Math.min(1, (t - a.t) / span));
  return {
    t,
    nx: a.nx + (b.nx - a.nx) * u,
    ny: a.ny + (b.ny - a.ny) * u,
    visible: a.visible,
    shape: a.shape || 'arrow',
    down: Boolean(a.down),
  };
}

/**
 * Clusters discrete click/double-click/typing events into smooth auto-focus zoom segments.
 */
export function clusterEventsToZooms(events, durationMs, { minGapMs = 1800, defaultScale = 1.65 } = {}) {
  const hold = 1400;
  if (!Number.isFinite(durationMs) || durationMs < hold) return [];
  const list = (Array.isArray(events) ? events : [])
    .filter((e) => e && ['click', 'dblclick', 'typing-burst'].includes(e.kind)
      && !(e.kind === 'typing-burst' && e.target?.isPassword) && Number.isFinite(e.t) && e.t >= 0 && e.t < durationMs
      && [e.nx, e.ny].every((n) => Number.isFinite(n) && n >= 0 && n <= 1))
    .sort((a, b) => a.t - b.t);
  const zooms = [];
  let previousT = 0;
  let lastBox;
  for (const e of list) {
    const box = e.target?.bbox;
    const bbox = box?.w > 0 && box?.h > 0 ? box : null;
    const prev = zooms.at(-1);
    const endMs = Math.min(durationMs, Math.round(e.t) + hold);
    if (prev && e.t - previousT < minGapMs) {
      previousT = e.t;
      prev.endMs = endMs;
      const { fx, fy } = prev.focusPoints?.at(-1) || prev;
      const half = 0.5 / prev.scale;
      const center = (n) => Math.max(half, Math.min(1 - half, n));
      const distance = Math.max(Math.abs(e.nx - center(fx)), Math.abs(e.ny - center(fy)));
      const sameBox = lastBox && e.nx >= lastBox.x && e.nx <= lastBox.x + lastBox.w
        && e.ny >= lastBox.y && e.ny <= lastBox.y + lastBox.h;
      if (distance > half * 0.55 && !sameBox) {
        (prev.focusPoints ??= []).push({ t: Math.round(e.t), fx: e.nx, fy: e.ny });
        lastBox = bbox;
      }
      continue;
    }
    const startMs = Math.min(Math.max(0, Math.round(e.t) - 280), endMs - hold);
    if (prev) {
      if (startMs <= previousT || startMs < prev.startMs + hold) continue;
      prev.endMs = Math.min(prev.endMs, startMs);
    }
    const area = bbox && bbox.w * bbox.h;
    const scale = area ? (area < 0.015 ? 1.95 : area < 0.05 ? 1.75 : area < 0.16 ? 1.45 : 1.25)
      : Math.max(1, Math.min(3, defaultScale));
    zooms.push({
      id: `z${zooms.length + 1}`, startMs, endMs, fx: e.nx, fy: e.ny, scale, source: 'auto',
    });
    previousT = e.t;
    lastBox = bbox;
  }
  return zooms;
}
