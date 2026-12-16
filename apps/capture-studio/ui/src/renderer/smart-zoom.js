/**
 * V4-2 Smart Camera & Zoom Planner (Z1–Z9).
 * Keeps CVCap's baseline `clusterEventsToZooms` intact for legacy compatibility,
 * while providing region-stable, lookahead-aware, lock/suppression-safe planning.
 */

const VALID_KINDS = new Set(['click', 'dblclick', 'typing-burst']);

function overlaps(aStart, aEnd, bStart, bEnd) {
  return aStart < bEnd && bStart < aEnd;
}

function clampCenter(n, scale) {
  const half = 0.5 / Math.max(1, scale);
  return Math.max(half, Math.min(1 - half, n));
}

function chooseScale(bbox, defaultScale) {
  const area = bbox && bbox.w > 0 && bbox.h > 0 ? bbox.w * bbox.h : 0;
  if (area > 0) {
    if (area < 0.015) return 1.95;
    if (area < 0.05) return 1.75;
    if (area < 0.16) return 1.45;
    return 1.25;
  }
  return Math.max(1, Math.min(3, defaultScale));
}

/**
 * Plan smart zoom segments from recorded interaction events.
 *
 * Key improvements over V3 baseline:
 * - Z1/Z2: Same-region pauses up to `sameRegionHoldMs` (default 4800 ms) stay zoomed
 *          without dropping back to 1.0x or oscillating scale.
 * - Z4:    Cross-region transitions insert a lookahead focusPoint (`lookaheadMs` before
 *          the next click) so the new target enters the viewport >= 150 ms before impact.
 *          Rapid back-and-forth ping-pong pulls back to frame both targets.
 * - Z5:    Scroll events are ignored so fast scrolling does not chase the cursor.
 * - Z6:    Password targets (`target.isPassword`) never trigger auto-zoom.
 */
export function planSmartZooms(
  events,
  durationMs,
  {
    sameRegionHoldMs = 4800,
    crossRegionGapMs = 2400,
    tailHoldMs = 1400,
    lookaheadMs = 340,
    pingPongWindowMs = 1200,
    defaultScale = 1.65,
  } = {},
) {
  if (!Number.isFinite(durationMs) || durationMs < tailHoldMs) return [];

  const list = (Array.isArray(events) ? events : [])
    .filter(
      (e) =>
        e &&
        VALID_KINDS.has(e.kind) &&
        !e.target?.isPassword &&
        Number.isFinite(e.t) &&
        e.t >= 0 &&
        e.t < durationMs &&
        Number.isFinite(e.nx) &&
        e.nx >= 0 &&
        e.nx <= 1 &&
        Number.isFinite(e.ny) &&
        e.ny >= 0 &&
        e.ny <= 1,
    )
    .sort((a, b) => a.t - b.t);

  const zooms = [];
  let prevEventT = 0;
  let prevFocusT = 0;
  let lastBox = null;

  for (const e of list) {
    const box = e.target?.bbox;
    const bbox = box && box.w > 0 && box.h > 0 ? box : null;
    const prev = zooms.at(-1);
    const endMs = Math.min(durationMs, Math.round(e.t) + tailHoldMs);

    if (prev) {
      const gap = e.t - prevEventT;
      const currentFocus = prev.focusPoints?.at(-1) || prev;
      const half = 0.5 / prev.scale;
      const cx = clampCenter(currentFocus.fx, prev.scale);
      const cy = clampCenter(currentFocus.fy, prev.scale);
      const distance = Math.max(Math.abs(e.nx - cx), Math.abs(e.ny - cy));
      const inSameRegion =
        distance <= half * 0.65 ||
        (lastBox &&
          e.nx >= lastBox.x &&
          e.nx <= lastBox.x + lastBox.w &&
          e.ny >= lastBox.y &&
          e.ny <= lastBox.y + lastBox.h);

      // Z1 & Z2: Stay stably zoomed when continuing in the same region within sameRegionHoldMs
      if (inSameRegion && gap <= sameRegionHoldMs) {
        prevEventT = e.t;
        prev.endMs = Math.max(prev.endMs, endMs);
        if (bbox) lastBox = bbox;
        continue;
      }

      // Z4: Cross-region move within crossRegionGapMs -> lookahead pan (or pull back on ping-pong)
      if (!inSameRegion && gap <= crossRegionGapMs) {
        const isPingPong =
          prev.focusPoints &&
          prev.focusPoints.length > 0 &&
          e.t - prevFocusT <= pingPongWindowMs;

        prevEventT = e.t;
        prev.endMs = Math.max(prev.endMs, endMs);

        if (isPingPong) {
          const midX = (cx + e.nx) * 0.5;
          const midY = (cy + e.ny) * 0.5;
          const span = Math.max(Math.abs(e.nx - cx), Math.abs(e.ny - cy));
          prev.scale = Math.max(1.0, Math.min(prev.scale, span > 0.45 ? 1.15 : 1.3));
          const leadT = Math.max(Math.round(prevFocusT) + 60, Math.round(e.t) - lookaheadMs);
          (prev.focusPoints ??= []).push({ t: leadT, fx: midX, fy: midY });
          prevFocusT = e.t;
        } else {
          // Insert lookahead focus point before the click so the spring camera frames the target early
          const leadT = Math.max(
            Math.round(prevEventT - gap) + 120,
            Math.round(e.t) - lookaheadMs,
          );
          (prev.focusPoints ??= []).push({
            t: Math.min(Math.round(e.t), Math.max(prev.startMs + 1, leadT)),
            fx: e.nx,
            fy: e.ny,
          });
          prevFocusT = e.t;
        }
        lastBox = bbox;
        continue;
      }
    }

    const startMs = Math.min(Math.max(0, Math.round(e.t) - 280), endMs - tailHoldMs);
    if (prev) {
      if (startMs <= prevEventT || startMs < prev.startMs + tailHoldMs) continue;
      prev.endMs = Math.min(prev.endMs, startMs);
    }

    const scale = chooseScale(bbox, defaultScale);
    zooms.push({
      id: `z${zooms.length + 1}`,
      startMs,
      endMs,
      fx: e.nx,
      fy: e.ny,
      scale,
      source: 'auto',
    });
    prevEventT = e.t;
    prevFocusT = e.t;
    lastBox = bbox;
  }

  return zooms;
}

/**
 * Z8: Recalculate auto zooms while preserving manual/locked zooms and respecting
 * user-deleted (suppressed) ranges.
 *
 * @param {Array<any>} events
 * @param {number} durationMs
 * @param {Array<any>} [existingZooms]
 * @param {{ suppressedRanges?: Array<{ startMs: number; endMs: number }>, [key: string]: any }} [options]
 */
export function recalculateSmartZoomsWithProtection(
  events,
  durationMs,
  existingZooms = [],
  { suppressedRanges = [], ...plannerOpts } = {},
) {
  const preserved = (Array.isArray(existingZooms) ? existingZooms : []).filter(
    (z) => z && (z.locked === true || z.source === 'manual'),
  );
  const suppressed = (Array.isArray(suppressedRanges) ? suppressedRanges : []).filter(
    (r) => r && Number.isFinite(r.startMs) && Number.isFinite(r.endMs) && r.endMs > r.startMs,
  );

  const candidates = planSmartZooms(events, durationMs, plannerOpts);
  const usedIds = new Set(preserved.map((z) => z.id).filter(Boolean));
  let nextIdNum = 1;
  const allocateId = () => {
    while (usedIds.has(`z${nextIdNum}`)) nextIdNum += 1;
    const id = `z${nextIdNum}`;
    usedIds.add(id);
    nextIdNum += 1;
    return id;
  };

  const keptAuto = candidates
    .filter((cand) => {
      const hitsPreserved = preserved.some((p) => overlaps(cand.startMs, cand.endMs, p.startMs, p.endMs));
      if (hitsPreserved) return false;
      const hitsSuppressed = suppressed.some((r) => overlaps(cand.startMs, cand.endMs, r.startMs, r.endMs));
      if (hitsSuppressed) return false;
      return true;
    })
    .map((cand) => ({
      ...cand,
      id: usedIds.has(cand.id) ? allocateId() : (usedIds.add(cand.id), cand.id),
    }));

  return [...preserved, ...keptAuto].sort((a, b) => a.startMs - b.startMs);
}
