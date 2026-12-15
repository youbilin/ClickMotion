import { dataStage, validateDataScene } from './data-stage.js';
import { easeOutCubic, lerp } from './palette.js';

export function mount(container, spec, ctx) {
  validateDataScene(spec);
  const { series, title, unit, scale, baselineValue, baselineLabel, chartType = 'bar', revealStepMs = 450 } = spec.props;
  const { palette: p, bottom, draw, text, line, destroy } = dataStage(container, spec, ctx);
  const ruler = chartType === 'speedup-ruler';
  const log = scale === 'log';
  const values = series.map((row) => row.value);
  if (baselineValue) values.push(baselineValue);
  const high = Math.max(...values) || 1;
  const low = log ? Math.min(...values) / 2 : 0;
  const fraction = (n) => log ? (Math.log(n) - Math.log(low)) / (Math.log(high) - Math.log(low)) : n / high;
  const step = Math.min(revealStepMs, spec.durationMs * 0.72 / Math.max(1, series.length - 1));
  const duration = Math.min(550, spec.durationMs * 0.26);
  const top = bottom * 0.30;
  const axis = bottom * 0.91;
  const amount = (n) => ruler ? Number((n / baselineValue).toPrecision(4)) + '×' : String(n);
  text(title || unit || 'Benchmark', 90, 92, 52, p.ink, 'start', 1400);
  text([unit, log ? 'log' : 'linear', baselineLabel || (baselineValue && 'ref ' + baselineValue)]
    .filter(Boolean).join('   /   '), 92, 150, 26, p.muted);
  const animate = [];
  if (chartType === 'line') {
    const x = (i) => series.length === 1 ? 800 : 190 + i * 1220 / (series.length - 1);
    const y = (n) => lerp(axis, top + 36, fraction(n));
    line(120, axis, 1480, axis, p.muted);
    if (baselineValue) line(120, y(baselineValue), 1480, y(baselineValue), p.muted).setAttribute('stroke-dasharray', '7 10');
    series.forEach((row, i) => {
      const color = row.muted ? p.muted : row.accent ? p.accent : p.ink;
      const end = y(row.value);
      const segment = i && line(x(i - 1), y(series[i - 1].value), x(i), end, p.accent, 5);
      const dot = draw('circle', { cx: x(i), cy: end, r: 10, fill: color });
      const label = text([amount(row.value), row.badge].filter(Boolean).join(' · '), x(i), end - 24, 30, color, 'middle', Math.min(330, 1200 / series.length));
      text(row.label, x(i), axis + 50, 26, p.muted, 'middle', Math.min(310, 1220 / series.length));
      animate.push((t) => {
        if (i) {
          segment.setAttribute('x2', lerp(x(i - 1), x(i), t));
          segment.setAttribute('y2', lerp(y(series[i - 1].value), end, t));
        }
        label.setAttribute('opacity', t);
        dot.setAttribute('r', 10 * t);
      });
    });
  } else {
    const x = (n) => 387 + 800 * fraction(n);
    const spacing = (bottom - top) / series.length;
    const height = Math.min(68, spacing * 0.48);
    if (baselineValue) line(x(baselineValue), top, x(baselineValue), bottom, p.muted).setAttribute('stroke-dasharray', '7 9');
    series.forEach((row, i) => {
      const color = row.muted ? p.muted : row.accent ? p.accent : p.ink;
      const y = top + (i + 0.5) * spacing;
      text(row.label, 90, y + 9, 29, color, 'start', 265);
      line(387, y, 1187, y);
      const bar = line(387, y, 387, y, color, ruler ? 5 : height);
      const tick = ruler && line(387, y - height / 2, 387, y + height / 2, color, 6);
      const label = text(amount(row.value), 1215, y + 11, 36, color, 'start', 126);
      const badge = row.badge && row.badge !== amount(row.value) && text(row.badge, 1508, y + 9, 24, p.accent, 'end', 150);
      animate.push((t) => {
        const pos = lerp(387, x(row.value), t);
        bar.setAttribute('x2', pos);
        if (tick) tick.setAttribute('transform', `translate(${pos - 387} 0)`);
        label.setAttribute('opacity', t);
        if (badge) badge.setAttribute('opacity', t);
      });
    });
  }
  return {
    render(ms) {
      animate.forEach((update, i) => update(easeOutCubic((ms - i * step) / duration)));
    },
    destroy,
  };
}
