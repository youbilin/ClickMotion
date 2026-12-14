// Match gpu/physics.rs. Integrate only on the source clock. A seek can replay
// from any checkpoint without using the wall clock or the last displayed frame.
const hz = 240;
const clamp = (x, min, max) => Math.min(max, Math.max(min, x));
const center = (x, scale) => clamp(x, 0.5 / scale, 1 - 0.5 / scale);

function step(s, i, target, omega, zeta) {
  s[i + 1] += (omega * omega * (target - s[i]) - 2 * zeta * omega * s[i + 1]) / hz;
  s[i] += s[i + 1] / hz;
}

function latest(list, t, key) {
  let lo = 0, hi = list.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (list[mid][key] <= t) lo = mid + 1;
    else hi = mid;
  }
  return list[lo - 1];
}

export function createMotionSampler(recipe, cursorAt) {
  const zooms = [...recipe.zooms].sort((a, b) => a.startMs - b.startMs);
  const camera = recipe.cameraPhysics || {};
  const omega = clamp(camera.stiffnessOmega ?? 12, 4, 40);
  const zeta = clamp(camera.dampingZeta ?? 0.9, 0.5, 1.5);
  const opt = recipe.cursor;
  const smoothing = clamp(opt.smoothing, 0, 1);
  const cursorOmega = clamp(opt.springOmega ?? 20, 4, 60);
  const cursorZeta = clamp(opt.springZeta ?? 0.92, 0.5, 1.5);
  const initial = cursorAt(0);
  // Interleaved position and velocity for pan X/Y, zoom, cursor X/Y and press.
  let state = [0.5, 0, 0.5, 0, 1, 0, initial.nx, 0, initial.ny, 0, 1, 0];
  let tick = 0, lastMove = 0, anchor = initial;
  const checkpoints = [{ state: state.slice(), lastMove, anchor }];
  function active(t) {
    const z = latest(zooms, t, 'startMs');
    return z && t < z.endMs ? z : null;
  }
  return (ms) => {
    const time = Math.max(0, Math.round(ms));
    const end = Math.floor(time * hz / 1000);
    const second = Math.min(Math.floor(end / hz), checkpoints.length - 1);
    if (tick > end || tick < second * hz) {
      const saved = checkpoints[second];
      state = saved.state.slice();
      lastMove = saved.lastMove;
      anchor = saved.anchor;
      tick = second * hz;
    }
    while (tick < end) {
      const t = Math.round(++tick * 1000 / hz);
      const z = active(t);
      const focus = z?.source === 'auto' && z.focusPoints ? latest(z.focusPoints, t, 't') || z : z;
      const scale = clamp(z?.scale ?? 1, 1, 3);
      step(state, 0, center(focus?.fx ?? 0.5, scale), omega, zeta);
      step(state, 2, center(focus?.fy ?? 0.5, scale), omega, zeta);
      step(state, 4, scale, 10.5, 0.92);
      const c = cursorAt(t);
      if (c.down || c.visible !== anchor.visible || Math.abs(c.nx - anchor.nx) + Math.abs(c.ny - anchor.ny) > 0.002) {
        lastMove = t;
        anchor = c;
      }
      step(state, 6, c.nx, cursorOmega, cursorZeta);
      step(state, 8, c.ny, cursorOmega, cursorZeta);
      step(state, 10, c.down ? 0.8 : 1, 28, 0.65);
      if (tick % hz === 0 && tick / hz === checkpoints.length) {
        checkpoints.push({ state: state.slice(), lastMove, anchor });
      }
    }
    const c = cursorAt(time);
    const scale = clamp(state[4], 1, 3);
    return {
      fx: center(state[0], scale), fy: center(state[2], scale), scale,
      activeId: active(time)?.id ?? null, press: state[10],
      tilt: opt.velocityTilt === false ? 0 : clamp(state[7] * 0.065, -0.2, 0.2),
      cursor: {
        ...c,
        nx: clamp(c.nx + (state[6] - c.nx) * smoothing, 0, 1),
        ny: clamp(c.ny + (state[8] - c.ny) * smoothing, 0, 1),
        visible: c.visible && (c.down || !opt.hideWhenIdleMs || time - lastMove < opt.hideWhenIdleMs),
      },
    };
  };
}

// A wall-clock tick can traverse several cuts and speed changes.
export function nextOutputStepMs(recipe, current, delta) {
  let time = current;
  let remaining = Math.max(0, delta);
  for (;;) {
    const cut = recipe.cuts.find((c) => time >= c.startMs && time < c.endMs);
    if (cut) {
      time = cut.endMs;
      continue;
    }
    const ramp = recipe.speedRamps.find((r) => time >= r.startMs && time < r.endMs);
    const rate = clamp(ramp?.rate ?? 1, 0.25, 8);
    let edge = ramp?.endMs ?? Infinity;
    for (const list of [recipe.cuts, recipe.speedRamps]) {
      for (const item of list) if (item.startMs > time) edge = Math.min(edge, item.startMs);
    }
    const span = (edge - time) / rate;
    if (remaining < span) return time + remaining * rate;
    remaining -= span;
    time = edge;
  }
}

export function framePoint(frame, x, y) {
  return {
    nx: clamp(frame.fx + (clamp((x - frame.x) / frame.w, 0, 1) - 0.5) / frame.scale, 0, 1),
    ny: clamp(frame.fy + (clamp((y - frame.y) / frame.h, 0, 1) - 0.5) / frame.scale, 0, 1),
  };
}
