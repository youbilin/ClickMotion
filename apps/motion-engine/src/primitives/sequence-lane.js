import { dataStage, validateDataScene } from './data-stage.js';
import { lerp } from './palette.js';

export function mount(container, spec, ctx) {
  validateDataScene(spec);
  const { title, lanes, timeRangeMs: [start, end], events } = spec.props;
  const { palette: p, bottom, draw, text, line, destroy } = dataStage(container, spec, ctx);
  const x = (ms) => 400 + 1050 * (ms - start) / (end - start);
  const top = bottom * 0.27;
  const spacing = (bottom - top) / lanes.length;
  const centers = new Map();
  text(title || 'Sequence', 90, 92, 52);
  for (let i = 0; i <= 5; i++) {
    const ms = lerp(start, end, i / 5);
    line(x(ms), top, x(ms), bottom);
    text(Number(ms.toPrecision(5)) + ' ms', x(ms), top - 24, 24, p.muted, 'middle', 176);
  }
  lanes.forEach((lane, i) => {
    const y = top + spacing * (i + 0.5);
    centers.set(lane.id, y);
    text(lane.label, 90, y + 10, 29, lane.accent ? p.accent : p.ink, 'start', 276);
    line(400, y, 1450, y);
  });

  const cursor = line(400, top, 400, bottom, p.accent);
  const animate = events.map((event) => {
    const packet = event.kind === 'packet';
    const y1 = centers.get(packet ? event.fromLane : event.lane);
    const y2 = centers.get(packet ? event.toLane : event.lane);
    const left = x(event.atMs);
    const right = x(event.atMs + event.durationMs);
    const color = event.highlight || packet ? p.accent : p.ink;
    const mark = line(left, y1, left, y1, color, packet ? 4 : Math.min(spacing / 4, 32));
    const head = packet && draw('path', { d: 'M -14 -9 L 2 0 L -14 9 Z', fill: color });
    const flip = packet && (left + right) / 2 > 1180;
    const labelX = packet ? (left + right) / 2 + (flip ? -30 : 30) : Math.min(1210, left);
    const label = event.label && text(event.label, labelX,
      packet ? (y1 + y2) / 2 + 7 : y1 - Math.min(spacing * 0.2, 32),
      Math.min(24, spacing * 0.28), color, flip ? 'end' : 'start', 295);
    return (time) => {
      const progress = Math.max(0, Math.min(1, (time - event.atMs) / event.durationMs));
      const px = lerp(left, right, progress);
      const py = lerp(y1, y2, progress);
      mark.setAttribute('x2', px);
      mark.setAttribute('y2', py);
      if (head) {
        const angle = Math.atan2(y2 - y1, right - left) * 180 / Math.PI;
        head.setAttribute('transform', `translate(${px} ${py}) rotate(${angle})`);
        head.setAttribute('opacity', progress > 0 ? 1 : 0);
      }
      if (label) label.setAttribute('opacity', Math.min(1, progress * 3));
    };
  });
  return {
    render(ms) {
      const time = lerp(start, end, Math.max(0, Math.min(1, ms / (spec.durationMs * 0.9))));
      cursor.setAttribute('transform', `translate(${x(time) - 400} 0)`);
      for (const update of animate) update(time);
    },
    destroy,
  };
}
