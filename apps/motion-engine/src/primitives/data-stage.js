import { resolvePalette } from './palette.js';

// Design in a constant-width viewBox. The bottom 18% belongs to captions.
export function dataStage(container, spec, ctx) {
  const palette = resolvePalette(spec.palette || ctx.palette);
  const width = 1600;
  const height = width * ctx.height / ctx.width;
  const bottom = height * 0.78;
  const root = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  root.setAttribute('viewBox', `0 0 ${width} ${height}`);
  root.setAttribute('class', 'cm-primitive cm-' + spec.primitive);
  root.style.cssText = `display:block;width:100%;height:100%;background:${palette.bg};font-family:Inter,"Noto Sans SC",sans-serif`;
  container.appendChild(root);
  function draw(tag, attrs) {
    const el = document.createElementNS(root.namespaceURI, tag);
    for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, value);
    root.appendChild(el);
    return el;
  }
  function text(value, x, y, size, fill = palette.ink, anchor = 'start', maxWidth = 1410) {
    const el = draw('text', { x, y, fill, 'font-size': size, 'text-anchor': anchor, 'font-weight': 550 });
    el.textContent = value;
    // Slots are hidden during mount, so measure with an independent canvas.
    measure.font = `550 ${size}px Inter, "Noto Sans SC", sans-serif`;
    if (measure.measureText(String(value)).width > maxWidth) {
      el.setAttribute('textLength', maxWidth);
      el.setAttribute('lengthAdjust', 'spacingAndGlyphs');
    }
    return el;
  }
  const measure = document.createElement('canvas').getContext('2d');
  const line = (x1, y1, x2, y2, stroke = palette.hairline, weight = 2) =>
    draw('line', { x1, y1, x2, y2, stroke, 'stroke-width': weight });
  return { palette, bottom, draw, text, line, destroy: () => root.remove() };
}

export function validateDataScene({ primitive, props = {}, id }) {
  const check = (ok, rule) => {
    if (!ok) throw new Error(`Segment ${id} (${primitive}): ${rule}`);
  };
  function ids(items) {
    check(Array.isArray(items) && items.length > 0, 'provide labeled entries');
    const keys = new Set();
    for (const item of items) {
      check(item?.id && item.label && !keys.has(item.id), 'each entry needs a unique id and a label');
      keys.add(item.id);
    }
    return keys;
  }
  if (primitive === 'benchmark-motion') {
    const { series, chartType = 'bar', scale = 'linear', baselineValue, revealStepMs = 450 } = props;
    ids(series);
    check(['bar', 'line', 'speedup-ruler'].includes(chartType), 'invalid chartType');
    check(['linear', 'log'].includes(scale), 'invalid scale');
    check(Number.isFinite(revealStepMs) && revealStepMs >= 0, 'invalid revealStepMs');
    check(series.every(({ value }) => Number.isFinite(value) && value >= 0 && (scale !== 'log' || value > 0)),
      'values must be nonnegative and strictly positive on log scales');
    if (chartType === 'speedup-ruler' || baselineValue != null) {
      check(Number.isFinite(baselineValue) && baselineValue > 0, 'expected positive baselineValue');
    }
  } else if (primitive === 'sequence-lane') {
    const { lanes, timeRangeMs, events } = props;
    const keys = ids(lanes);
    check(Array.isArray(timeRangeMs) && timeRangeMs.length === 2 && timeRangeMs.every(Number.isFinite)
      && timeRangeMs[0] < timeRangeMs[1], 'expected an increasing timeRangeMs pair');
    check(Array.isArray(events) && events.length, 'events required');
    for (const event of events) {
      const { kind, atMs, durationMs, lane, fromLane, toLane } = event;
      check(Number.isFinite(atMs) && Number.isFinite(durationMs) && durationMs > 0
        && atMs >= timeRangeMs[0] && atMs + durationMs <= timeRangeMs[1], 'event outside timeRangeMs');
      check(kind === 'block' ? keys.has(lane)
        : kind === 'packet' && keys.has(fromLane) && keys.has(toLane) && fromLane !== toLane, 'unknown lane or event kind');
    }
  }
}
