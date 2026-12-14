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
export function clusterEventsToZooms(events, durationMs, { minGapMs = 1400, defaultScale = 1.65 } = {}) {
  const list = (Array.isArray(events) ? events : [])
    .filter((e) => e && (e.kind === 'click' || e.kind === 'dblclick' || e.kind === 'typing-burst'))
    .sort((a, b) => a.t - b.t);

  if (list.length === 0 || durationMs <= 400) return [];

  const clusters = [];
  for (const ev of list) {
    const prev = clusters[clusters.length - 1];
    const dist = prev ? Math.hypot(ev.nx - prev.fx, ev.ny - prev.fy) : Infinity;
    if (prev && ev.t - prev.lastT <= minGapMs && dist < 0.24) {
      prev.lastT = ev.t;
      prev.endMs = Math.min(durationMs, ev.t + 1300);
      prev.fx = (prev.fx * prev.count + ev.nx) / (prev.count + 1);
      prev.fy = (prev.fy * prev.count + ev.ny) / (prev.count + 1);
      prev.count += 1;
      if (ev.target?.bbox) prev.bbox = ev.target.bbox;
    } else {
      const startMs = Math.max(0, ev.t - 280);
      const endMs = Math.min(durationMs, ev.t + 1600);
      if (endMs - startMs >= 350) {
        clusters.push({
          fx: ev.nx,
          fy: ev.ny,
          lastT: ev.t,
          startMs,
          endMs,
          count: 1,
          bbox: ev.target?.bbox || null,
        });
      }
    }
  }

  // Resolve overlaps cleanly and compute adaptive scale from target bbox when available
  const zooms = [];
  for (let i = 0; i < clusters.length; i += 1) {
    const c = clusters[i];
    let startMs = Math.round(c.startMs);
    let endMs = Math.round(c.endMs);
    if (zooms.length > 0 && startMs < zooms[zooms.length - 1].endMs + 120) {
      const prev = zooms[zooms.length - 1];
      if (Math.hypot(c.fx - prev.fx, c.fy - prev.fy) < 0.28) {
        prev.endMs = Math.max(prev.endMs, endMs);
        continue;
      }
      startMs = Math.min(endMs - 200, prev.endMs + 120);
    }
    if (endMs - startMs < 300) continue;

    let scale = defaultScale;
    if (c.bbox && c.bbox.w > 0 && c.bbox.h > 0) {
      const area = c.bbox.w * c.bbox.h;
      if (area < 0.015) scale = 1.95;
      else if (area < 0.05) scale = 1.75;
      else if (area < 0.16) scale = 1.45;
      else scale = 1.25;
    }

    zooms.push({
      id: `z${zooms.length + 1}`,
      startMs,
      endMs,
      fx: Math.round(Math.max(0.05, Math.min(0.95, c.fx)) * 10000) / 10000,
      fy: Math.round(Math.max(0.05, Math.min(0.95, c.fy)) * 10000) / 10000,
      scale: Math.round(scale * 100) / 100,
      source: 'auto',
    });
  }

  return zooms;
}
