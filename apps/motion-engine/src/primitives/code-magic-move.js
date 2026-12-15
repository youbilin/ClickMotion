import { easeInOutCubic, lerp, resolvePalette } from './palette.js';

const KEYWORDS = new Set([
  'import', 'export', 'from', 'const', 'let', 'var', 'function', 'async', 'await', 'return',
  'if', 'else', 'for', 'while', 'switch', 'case', 'pub', 'fn', 'struct', 'impl', 'match', 'true', 'false', 'null',
]);

function tokenizeLine(line) {
  const tokens = [];
  const re = /(\/\/.*$|"(?:\\.|[^"])*"|'(?:\\.|[^'])*'|`(?:\\.|[^`])*`|\b\d+(?:\.\d+)?\b|\b[A-Za-z_][A-Za-z0-9_]*\b|\s+|[^\sA-Za-z0-9_]+)/g;
  let m;
  while ((m = re.exec(line)) !== null) {
    const text = m[0];
    let kind = 'plain';
    if (text.startsWith('//')) kind = 'comment';
    else if (text.startsWith('"') || text.startsWith("'") || text.startsWith('`')) kind = 'string';
    else if (/^\d/.test(text)) kind = 'number';
    else if (KEYWORDS.has(text)) kind = 'keyword';
    else if (/^[A-Za-z_]/.test(text)) kind = 'ident';
    else if (/^\s+$/.test(text)) kind = 'ws';
    tokens.push({ text, kind });
  }
  return tokens;
}

function layoutCodeStep(step) {
  const lines = String(step.code || '').split('\n');
  const items = [];
  const lineH = 44;
  const charW = 15.2;
  if (Array.isArray(step.tokens)) {
    let start = 0;
    let line = 0;
    for (const { content, offset, color, key } of step.tokens) {
      if (!content.trim()) continue;
      while (line < lines.length - 1 && offset > start + lines[line].length) {
        start += lines[line++].length + 1;
      }
      const prefix = lines[line].slice(0, offset - start);
      const col = [...prefix].reduce((n, ch) => n + (ch.codePointAt(0) > 0x2fff ? 2 : 1), 0);
      items.push({ key, text: content, color, line, x: col * charW, y: line * lineH });
    }
    return { items, lineCount: lines.length };
  }
  // V2 timelines may predate Node-side token compilation.
  lines.forEach((rawLine, lineIdx) => {
    const tokens = tokenizeLine(rawLine);
    let col = 0;
    tokens.forEach((tok, tokIdx) => {
      if (tok.kind !== 'ws') {
        items.push({
          key: `${tok.text}`,
          text: tok.text,
          kind: tok.kind,
          line: lineIdx,
          x: col * charW,
          y: lineIdx * lineH,
          uid: `${lineIdx}:${tokIdx}:${tok.text}`,
        });
      }
      col += tok.text.length;
    });
  });
  return { items, lineCount: lines.length };
}

function matchTokensBetween(prevItems, nextItems) {
  const usedPrev = new Set();
  const matched = [];
  const added = [];
  for (const nextTok of nextItems) {
    let bestIdx = -1;
    let bestDist = Infinity;
    for (let i = 0; i < prevItems.length; i += 1) {
      if (usedPrev.has(i)) continue;
      if (prevItems[i].key !== nextTok.key) continue;
      const dist = Math.abs(prevItems[i].line - nextTok.line) * 40 + Math.abs(prevItems[i].x - nextTok.x) * 0.2;
      if (dist < bestDist) {
        bestDist = dist;
        bestIdx = i;
      }
    }
    if (bestIdx >= 0) {
      usedPrev.add(bestIdx);
      matched.push({ from: prevItems[bestIdx], to: nextTok });
    } else {
      added.push(nextTok);
    }
  }
  const removed = prevItems.filter((_, idx) => !usedPrev.has(idx));
  return { matched, added, removed };
}

/**
 * Primitive 3: Code Magic Move
 * Token-level fluid morphing across code revisions with dimmed context,
 * voice-cued execution pointer, and inline state badges.
 */
export async function mount(container, spec, ctx = {}) {
  const palette = resolvePalette(spec.palette || ctx.palette);
  const props = spec.props || {};
  const steps = Array.isArray(props.steps) && props.steps.length
    ? [...props.steps].sort((a, b) => (a.atMs || 0) - (b.atMs || 0))
    : [{ atMs: 0, code: props.code || '// empty', focusLines: [] }];

  const root = document.createElement('div');
  root.className = 'cm-primitive cm-code-magic-move';
  root.style.cssText = `
    position: relative; width: 100%; height: 100%; overflow: hidden;
    background: ${palette.bg}; display: flex; flex-direction: column;
    justify-content: center; padding: 6% 8% 18% 8%;
    font-family: "JetBrains Mono", Consolas, monospace;
  `;

  const header = document.createElement('div');
  header.style.cssText = `
    font-size: 16px; color: ${palette.muted}; margin-bottom: 18px;
    letter-spacing: 0.04em; font-weight: 500;
  `;

  const stage = document.createElement('div');
  stage.style.cssText = 'position: relative; width: 100%; height: 520px;';

  const execBar = document.createElement('div');
  execBar.style.cssText = `
    position: absolute; left: 0; right: 0; height: 38px;
    border-left: 3px solid ${palette.accent};
    background: ${palette.accentSoft};
    border-radius: 0 8px 8px 0;
    pointer-events: none; transition: none;
  `;
  stage.appendChild(execBar);

  const tokensLayer = document.createElement('div');
  tokensLayer.style.cssText = 'position: relative; width: 100%; height: 100%;';
  stage.appendChild(tokensLayer);

  root.append(header, stage);
  container.appendChild(root);

  const laidOut = steps.map((step) => ({
    step,
    ...layoutCodeStep(step),
  }));

  const tokenColor = (kind) => {
    if (palette.light) {
      if (kind === 'keyword') return '#c2410c';
      if (kind === 'string') return '#15803d';
      if (kind === 'number') return '#0369a1';
      if (kind === 'comment') return '#6b7280';
      return '#181a18';
    }
    if (kind === 'keyword') return '#f472b6';
    if (kind === 'string') return '#34d399';
    if (kind === 'number') return '#fbbf24';
    if (kind === 'comment') return '#64748b';
    return '#f1f5f9';
  };

  const sharedTokens = new Map(Object.entries(props.sharedTokens || {}));
  const renderSpan = (text, x, y, color, opacity) => {
    const el = document.createElement('span');
    el.textContent = text;
    const sharedId = sharedTokens.get(text.trim());
    if (sharedId) el.dataset.sharedId = sharedId;
    el.style.cssText = `
      position: absolute; left: 0; top: 0;
      transform: translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0);
      font-size: 25px; line-height: 36px; font-weight: 500;
      color: ${color}; opacity: ${opacity.toFixed(3)}; white-space: pre;
    `;
    if (opacity <= 0.28) el.style.filter = 'blur(0.6px)';
    tokensLayer.appendChild(el);
  };

  return {
    render(localTimeMs) {
      let stepIdx = 0;
      for (let i = 0; i < laidOut.length; i += 1) {
        if (localTimeMs >= (laidOut[i].step.atMs || 0)) stepIdx = i;
      }
      const cur = laidOut[stepIdx];
      const prev = stepIdx > 0 ? laidOut[stepIdx - 1] : null;
      const transMs = cur.step.transitionMs || 520;
      const sinceStep = localTimeMs - (cur.step.atMs || 0);
      const inTransition = Boolean(prev && sinceStep >= 0 && sinceStep < transMs);
      const u = inTransition ? easeInOutCubic(sinceStep / transMs) : 1;

      const scroll = (s) => {
        const line = s.step.activeLine || s.step.focusLines?.[0] || 1;
        const height = stage.clientHeight;
        return Math.max(0, Math.min((line - 0.5) * 44 - height / 2, s.lineCount * 44 - height));
      };
      const offset = inTransition ? lerp(scroll(prev), scroll(cur), u) : scroll(cur);
      tokensLayer.style.transform = `translateY(${-offset}px)`;
      stage.style.overflow = 'hidden';
      header.textContent = cur.step.title || '';
      tokensLayer.innerHTML = '';

      const focusSet = Array.isArray(cur.step.focusLines) && cur.step.focusLines.length
        ? new Set(cur.step.focusLines)
        : null;

      if (inTransition && prev) {
        const diff = matchTokensBetween(prev.items, cur.items);
        for (const m of diff.matched) {
          const x = lerp(m.from.x, m.to.x, u);
          const y = lerp(m.from.y, m.to.y, u);
          const op = focusSet ? (focusSet.has(m.to.line + 1) ? 1 : 0.28) : 1;
          renderSpan(m.to.text, x, y, m.to.color || tokenColor(m.to.kind), op);
        }
        for (const r of diff.removed) {
          renderSpan(r.text, r.x, r.y, r.color || tokenColor(r.kind), (1 - u) * 0.7);
        }
        for (const a of diff.added) {
          const op = (focusSet && !focusSet.has(a.line + 1) ? 0.28 : 1) * u;
          renderSpan(a.text, a.x, a.y - (1 - u) * 8, a.color || tokenColor(a.kind), op);
        }
      } else {
        for (const tok of cur.items) {
          const op = focusSet ? (focusSet.has(tok.line + 1) ? 1 : 0.28) : 1;
          renderSpan(tok.text, tok.x, tok.y, tok.color || tokenColor(tok.kind), op);
        }
      }

      if (cur.step.activeLine) {
        execBar.style.display = 'block';
        execBar.style.top = `${(cur.step.activeLine - 1) * 44 - 2 - offset}px`;
      } else {
        execBar.style.display = 'none';
      }
    },
    destroy() {
      root.remove();
    },
  };
}
