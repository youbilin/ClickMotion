import { resolvePalette } from './palette.js';

/**
 * Primitive 4: Terminal & Trace Cinema
 * Clean borderless typographic CLI & execution log replay (zero fake macOS window chrome).
 */
export async function mount(container, spec, ctx = {}) {
  const palette = resolvePalette(spec.palette || ctx.palette);
  const props = spec.props || {};

  const root = document.createElement('div');
  root.className = 'cm-primitive cm-terminal-trace';
  root.style.cssText = `
    position: relative; width: 100%; height: 100%; overflow: hidden;
    background: ${palette.bg}; display: flex; flex-direction: column;
    justify-content: center; padding: 7% 9% 18% 9%;
    font-family: "JetBrains Mono", Consolas, monospace;
  `;

  const surface = document.createElement('div');
  surface.style.cssText = `
    border-left: 2px solid ${palette.accent};
    padding: 8px 0 8px 28px;
    display: flex; flex-direction: column; gap: 14px;
    max-height: 620px; overflow: hidden;
  `;

  const cmdLine = document.createElement('div');
  cmdLine.style.cssText = `
    font-size: 28px; font-weight: 600; color: ${palette.ink};
    letter-spacing: -0.01em; white-space: pre-wrap;
  `;

  const logsWrap = document.createElement('div');
  logsWrap.style.cssText = 'display: flex; flex-direction: column; gap: 10px;';

  surface.append(cmdLine, logsWrap);
  root.appendChild(surface);
  container.appendChild(root);

  const command = String(props.command || 'node scripts/test.mjs');
  const typeEndMs = Math.max(400, Number(props.typeDurationMs) || 950);
  const lines = Array.isArray(props.lines) ? props.lines : [];

  return {
    render(localTimeMs) {
      const charRatio = Math.max(0, Math.min(1, localTimeMs / typeEndMs));
      const visibleChars = Math.round(command.length * charRatio);
      const cursor = localTimeMs < typeEndMs || (Math.floor(localTimeMs / 450) % 2 === 0 && lines.length === 0) ? ' ▋' : '';
      cmdLine.textContent = `$ ${command.slice(0, visibleChars)}${cursor}`;

      logsWrap.innerHTML = '';
      const visibleLines = lines.filter((l) => localTimeMs >= (l.atMs ?? typeEndMs + 150));
      const windowSlice = visibleLines.slice(-9);
      for (const l of windowSlice) {
        const row = document.createElement('div');
        row.style.cssText = `
          font-size: 22px; line-height: 1.45; display: flex; align-items: center; gap: 16px;
          color: ${l.highlight ? palette.accent : l.error ? '#ef4444' : palette.muted};
          font-weight: ${l.highlight ? '600' : '400'};
        `;
        const textSpan = document.createElement('span');
        textSpan.textContent = l.text;
        row.appendChild(textSpan);
        if (l.badge) {
          const badge = document.createElement('span');
          badge.textContent = l.badge;
          badge.style.cssText = `
            font-size: 16px; font-weight: 600; padding: 2px 10px; border-radius: 6px;
            background: ${palette.accentSoft}; color: ${palette.accent};
          `;
          row.appendChild(badge);
        }
        logsWrap.appendChild(row);
      }
    },
    destroy() {
      root.remove();
    },
  };
}
