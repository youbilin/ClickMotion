import { easeInOutCubic, easeOutCubic, lerp, resolvePalette } from './palette.js';

/**
 * Primitive 2: Continuous Canvas
 * Runs inside ONE infinite world coordinate space (SVG + virtual pan/zoom camera)
 * with progressive node growth, animated signal edges, and topology morphing —
 * zero page-flipping or card grids.
 */
export async function mount(container, spec, ctx = {}) {
  const palette = resolvePalette(spec.palette || ctx.palette);
  const props = spec.props || {};
  const width = ctx.width || 1920;
  const height = ctx.height || 1080;

  const root = document.createElement('div');
  root.className = 'cm-primitive cm-continuous-canvas';
  root.style.cssText = `
    position: relative; width: 100%; height: 100%; overflow: hidden;
    background: radial-gradient(circle at 50% 42%, ${palette.surface}, ${palette.bg} 78%);
    padding-bottom: 18%;
  `;

  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('font-family', 'Inter, "Noto Sans SC", sans-serif');
  svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
  svg.style.cssText = 'position: absolute; inset: 0; width: 100%; height: 100%;';

  // Subtle world dot grid
  const gridId = 'cm-world-grid-' + ctx.slotIndex;
  const defs = document.createElementNS('http://www.w3.org/2000/svg', 'defs');
  defs.innerHTML = `
    <pattern id="${gridId}" width="60" height="60" patternUnits="userSpaceOnUse">
      <circle cx="2" cy="2" r="1.4" fill="${palette.hairline}" />
    </pattern>
  `;
  const worldGroup = document.createElementNS('http://www.w3.org/2000/svg', 'g');
  const gridBg = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
  gridBg.setAttribute('x', '-2000');
  gridBg.setAttribute('y', '-2000');
  gridBg.setAttribute('width', '6400');
  gridBg.setAttribute('height', '4800');
  gridBg.setAttribute('fill', 'url(#' + gridId + ')');
  const edgesGroup = document.createElementNS('http://www.w3.org/2000/svg', 'g');
  const nodesGroup = document.createElementNS('http://www.w3.org/2000/svg', 'g');

  worldGroup.append(gridBg, edgesGroup, nodesGroup);
  svg.append(defs, worldGroup);
  root.appendChild(svg);
  container.appendChild(root);

  const nodes = Array.isArray(props.nodes) ? props.nodes : [];
  const edges = Array.isArray(props.edges) ? props.edges : [];
  const cameraKeyframes = Array.isArray(props.cameraKeyframes) && props.cameraKeyframes.length
    ? [...props.cameraKeyframes].sort((a, b) => a.atMs - b.atMs)
    : [{ atMs: 0, x: 960, y: 460, zoom: 1 }];

  function sampleCamera(tMs) {
    if (tMs <= cameraKeyframes[0].atMs) return cameraKeyframes[0];
    const last = cameraKeyframes[cameraKeyframes.length - 1];
    if (tMs >= last.atMs) return last;
    for (let i = 0; i < cameraKeyframes.length - 1; i += 1) {
      const a = cameraKeyframes[i];
      const b = cameraKeyframes[i + 1];
      if (tMs >= a.atMs && tMs <= b.atMs) {
        const u = easeInOutCubic((tMs - a.atMs) / Math.max(1, b.atMs - a.atMs));
        return {
          x: lerp(a.x, b.x, u),
          y: lerp(a.y, b.y, u),
          zoom: lerp(a.zoom || 1, b.zoom || 1, u),
        };
      }
    }
    return last;
  }

  function resolveNodePos(node, tMs) {
    if (!node.morphTo || tMs < (node.morphAtMs ?? Infinity)) {
      return { x: node.x, y: node.y };
    }
    const u = easeInOutCubic((tMs - node.morphAtMs) / (node.morphDurationMs || 700));
    return {
      x: lerp(node.x, node.morphTo.x, u),
      y: lerp(node.y, node.morphTo.y, u),
    };
  }

  return {
    render(localTimeMs) {
      const cam = sampleCamera(localTimeMs);
      // Center camera in upper 82% safe zone (0.41H)
      const cx = width * 0.5;
      const cy = height * 0.41;
      worldGroup.setAttribute(
        'transform',
        `translate(${cx.toFixed(2)}, ${cy.toFixed(2)}) scale(${(cam.zoom || 1).toFixed(4)}) translate(${(-cam.x).toFixed(2)}, ${(-cam.y).toFixed(2)})`,
      );

      edgesGroup.innerHTML = '';
      nodesGroup.innerHTML = '';
      const posById = new Map();
      for (const n of nodes) posById.set(n.id, resolveNodePos(n, localTimeMs));

      for (const edge of edges) {
        const appear = edge.appearAtMs ?? 0;
        if (localTimeMs < appear) continue;
        const a = posById.get(edge.from);
        const b = posById.get(edge.to);
        if (!a || !b) continue;
        const grow = easeOutCubic((localTimeMs - appear) / 480);
        const mx = lerp(a.x, b.x, 0.5);
        const pathD = `M ${a.x} ${a.y} C ${mx} ${a.y}, ${mx} ${b.y}, ${b.x} ${b.y}`;
        const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        p.setAttribute('d', pathD);
        p.setAttribute('fill', 'none');
        p.setAttribute('stroke', edge.accent ? palette.accent : palette.muted);
        p.setAttribute('stroke-width', edge.accent ? '3.2' : '2.2');
        p.setAttribute('stroke-opacity', String(0.85 * grow));
        p.setAttribute('stroke-dasharray', '1200');
        p.setAttribute('stroke-dashoffset', String(Math.round(1200 * (1 - grow))));
        edgesGroup.appendChild(p);

        if (edge.pulse && grow > 0.8) {
          const phase = ((localTimeMs - appear) % 1400) / 1400;
          const pt = lerp(0, 1, phase);
          const u = 1 - pt;
          // Cubic Bezier evaluation matching M a -> C (mx,ay) (mx,by) -> b
          const px = u ** 3 * a.x + 3 * u ** 2 * pt * mx + 3 * u * pt ** 2 * mx + pt ** 3 * b.x;
          const py = u ** 3 * a.y + 3 * u ** 2 * pt * a.y + 3 * u * pt ** 2 * b.y + pt ** 3 * b.y;
          const dot = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
          dot.setAttribute('cx', px.toFixed(1));
          dot.setAttribute('cy', py.toFixed(1));
          dot.setAttribute('r', '5.5');
          dot.setAttribute('fill', palette.accent);
          edgesGroup.appendChild(dot);
        }

        if (edge.label && grow > 0.6) {
          const lbl = document.createElementNS('http://www.w3.org/2000/svg', 'text');
          lbl.setAttribute('x', String(mx));
          lbl.setAttribute('y', String((a.y + b.y) * 0.5 - 12));
          lbl.setAttribute('text-anchor', 'middle');
          lbl.setAttribute('fill', palette.muted);
          lbl.setAttribute('font-size', '18');
          lbl.textContent = edge.label;
          edgesGroup.appendChild(lbl);
        }
      }

      for (const n of nodes) {
        const appear = n.appearAtMs ?? 0;
        if (localTimeMs < appear) continue;
        const p = easeOutCubic((localTimeMs - appear) / 360);
        const pos = posById.get(n.id);
        const g = document.createElementNS('http://www.w3.org/2000/svg', 'g');
        g.setAttribute('data-layout-id', n.id);
        if (n.sharedId) {
          g.dataset.sharedId = n.sharedId;
          if (appear > 0) g.dataset.sharedStartMs = appear;
        }
        g.setAttribute('class', 'cm-node');
        g.setAttribute('transform', `translate(${pos.x}, ${pos.y}) scale(${lerp(0.84, 1, p).toFixed(3)})`);
        g.setAttribute('opacity', p.toFixed(3));

        const active = n.highlightAtMs !== undefined && localTimeMs >= n.highlightAtMs;
        const r = n.radius || 48;
        const ring = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
        ring.setAttribute('r', String(r));
        ring.setAttribute('fill', palette.surface);
        ring.setAttribute('stroke', active || n.accent ? palette.accent : palette.hairline);
        ring.setAttribute('stroke-width', active || n.accent ? '3' : '2');
        g.appendChild(ring);

        const text = document.createElementNS('http://www.w3.org/2000/svg', 'text');
        text.setAttribute('y', '6');
        text.setAttribute('text-anchor', 'middle');
        text.setAttribute('fill', palette.ink);
        text.setAttribute('font-size', '22');
        text.setAttribute('font-weight', '600');
        text.textContent = n.label;
        g.appendChild(text);

        if (n.sublabel) {
          const sub = document.createElementNS('http://www.w3.org/2000/svg', 'text');
          sub.setAttribute('y', String(r + 28));
          sub.setAttribute('text-anchor', 'middle');
          sub.setAttribute('fill', palette.muted);
          sub.setAttribute('font-size', '16');
          sub.textContent = n.sublabel;
          g.appendChild(sub);
        }
        nodesGroup.appendChild(g);
      }
    },
    destroy() {
      root.remove();
    },
  };
}
