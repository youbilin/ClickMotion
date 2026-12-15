import { easeOutCubic, lerp, resolvePalette } from './palette.js';

/**
 * Primitive 5: Editorial Statement
 * Full-bleed minimal typographic shot: strictly 1 sharp statement or 1 numeric contrast,
 * generous whitespace, subtle ambient drift — zero badges, zero decorative cards.
 */
export async function mount(container, spec, ctx = {}) {
  const palette = resolvePalette(spec.palette || ctx.palette);
  const props = spec.props || {};

  const root = document.createElement('div');
  root.className = 'cm-primitive cm-editorial-statement';
  root.style.cssText = `
    position: relative; width: 100%; height: 100%; overflow: hidden;
    background: radial-gradient(circle at 50% 42%, ${palette.surface}, ${palette.bg} 78%);
    display: flex; flex-direction: column; align-items: center; justify-content: center;
    padding: 8% 12% 18% 12%; text-align: center;
  `;

  const inner = document.createElement('div');
  inner.style.cssText = 'max-width: 1280px; display: flex; flex-direction: column; gap: 28px; align-items: center;';
  inner.dataset.layoutId = 'statement';
  if (props.sharedId) inner.dataset.sharedId = props.sharedId;
  root.appendChild(inner);
  container.appendChild(root);

  const isContrast = Boolean(props.metricBefore !== undefined && props.metricAfter !== undefined);

  return {
    render(localTimeMs) {
      const p = easeOutCubic(localTimeMs / 620);
      inner.style.opacity = p.toFixed(3);
      inner.style.transform = `translate3d(0, ${lerp(24, 0, p).toFixed(1)}px, 0)`;

      inner.innerHTML = '';
      if (isContrast) {
        const row = document.createElement('div');
        row.style.cssText = 'display: flex; align-items: baseline; gap: 42px; font-family: "JetBrains Mono", "Noto Sans SC", sans-serif;';
        const before = document.createElement('span');
        before.textContent = String(props.metricBefore);
        before.style.cssText = `font-size: 84px; font-weight: 700; color: ${palette.muted}; text-decoration: line-through; opacity: 0.65;`;
        const arrow = document.createElement('span');
        arrow.textContent = '→';
        arrow.style.cssText = `font-size: 56px; color: ${palette.accent};`;
        const after = document.createElement('span');
        after.textContent = String(props.metricAfter);
        after.style.cssText = `font-size: 104px; font-weight: 800; color: ${palette.ink}; letter-spacing: -0.03em;`;
        row.append(before, arrow, after);
        inner.appendChild(row);
      }

      if (props.statement) {
        const h = document.createElement('div');
        h.textContent = String(props.statement);
        h.style.cssText = `
          font-family: "Noto Serif SC", "Noto Sans SC", "Inter", Georgia, serif;
          font-size: ${isContrast ? '38px' : '64px'};
          font-weight: 700;
          line-height: 1.32;
          letter-spacing: -0.02em;
          color: ${palette.ink};
        `;
        inner.appendChild(h);
      }
    },
    destroy() {
      root.remove();
    },
  };
}
