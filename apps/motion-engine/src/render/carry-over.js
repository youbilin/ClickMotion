import { easeInOutCubic, lerp } from '../primitives/palette.js';

export function transitionDuration(segment) {
  const { mechanism, transitionMs = 360 } = segment?.carryOver || {};
  if (!mechanism || mechanism === 'hard-contrast-cut') return 0;
  return Math.max(0, Math.min(transitionMs, segment.durationMs));
}

// Repeated identifiers have no unambiguous counterpart. Leave them in the background.
function uniqueElements(slot) {
  const elements = new Map();
  for (const el of slot.querySelectorAll('[data-shared-id]')) {
    const id = el.dataset.sharedId.trim();
    if (id) elements.set(id, elements.has(id) ? null : el);
  }
  return elements;
}

function measure(owner, labelOnly) {
  // A node's circle can be several times taller than its label. When the
  // counterpart is text, move the label and let the ring fade in its own shot.
  const el = labelOnly && owner.matches('.cm-node') ? owner.querySelector('text') : owner;
  if (!el) return null;
  const rect = el.getBoundingClientRect();
  if (!rect.width || !rect.height) return null;
  if (el.closest('.cm-code-magic-move')) {
    const clip = el.parentElement.parentElement.getBoundingClientRect();
    if (rect.left < clip.left || rect.top < clip.top || rect.right > clip.right || rect.bottom > clip.bottom) return null;
  }
  const style = getComputedStyle(el);
  return { el, rect, box: el.getBBox?.(), opacity: Number(getComputedStyle(owner).opacity),
    font: style.fontFamily, align: style.textAlign };
}

// Rebase each original into the same interpolated viewport rectangle. The two
// isolated layers blend without inheriting blur, transforms or clipping from a shot.
function makeLayer({ el, rect, box, font, align }, width, height, opacity) {
  const copy = el.cloneNode(true);
  copy.removeAttribute('data-shared-id');
  copy.style.opacity = '1';
  let layer = copy;
  if (box) {
    copy.removeAttribute('transform');
    layer = document.createElementNS(el.namespaceURI, 'svg');
    layer.setAttribute('viewBox', `${box.x} ${box.y} ${box.width} ${box.height}`);
    layer.setAttribute('preserveAspectRatio', 'none');
    layer.style.overflow = 'visible';
    layer.appendChild(copy);
  }
  Object.assign(layer.style, {
    position: 'absolute', top: '0', left: '0', width: `${rect.width}px`, height: `${rect.height}px`,
    transformOrigin: '0 0', transform: `scale(${width / rect.width}, ${height / rect.height})`,
    opacity: String(opacity), mixBlendMode: 'plus-lighter', fontFamily: font, textAlign: align,
  });
  return layer;
}

export async function bridgeSharedElements(stage, outgoing, incoming, u) {
  const sources = uniqueElements(outgoing);
  if (!sources.size) return;
  const pairs = [...uniqueElements(incoming)].filter(([id, el]) =>
    sources.get(id) && el && !el.dataset.sharedStartMs);
  if (!pairs.length) return;

  // Force font discovery before reading any bounds, including on a cold direct seek.
  void stage.offsetHeight;
  await document.fonts.ready;
  const poses = pairs.map(([id, el]) => {
    const source = sources.get(id);
    const labelOnly = !source.matches('.cm-node') || !el.matches('.cm-node');
    return { id, labelOnly, from: measure(source, labelOnly), to: measure(el, labelOnly) };
  });
  const t = easeInOutCubic(u);
  const hidden = [];
  const overlay = document.createElement('div');
  overlay.className = 'cm-shared-overlay';
  overlay.dataset.segmentId = incoming.dataset.segmentId;
  overlay.style.cssText = 'position:absolute;inset:0;pointer-events:none;z-index:3;';
  for (const { id, labelOnly, from, to } of poses) {
    if (!from?.opacity || !to) continue;
    const between = (key) => lerp(from.rect[key], to.rect[key], t);
    const width = between('width');
    const height = between('height');
    const item = document.createElement('div');
    item.dataset.layoutId = 'shared:' + id;
    item.dataset.sharedId = id;
    Object.assign(item.style, {
      position: 'absolute', isolation: 'isolate', width: `${width}px`, height: `${height}px`,
      transform: `translate(${between('x')}px, ${between('y')}px)`,
    });
    if (labelOnly && from.el.textContent.trim() === to.el.textContent.trim()) {
      // Hand over the typeface at maximum velocity without double-printing glyphs.
      item.append(makeLayer(t < 0.5 ? from : to, width, height, lerp(from.opacity, to.opacity, t)));
    } else {
      item.append(makeLayer(from, width, height, (1 - t) * from.opacity), makeLayer(to, width, height, t * to.opacity));
    }
    overlay.appendChild(item);
    hidden.push(from.el, to.el);
  }
  if (!hidden.length) return;
  for (const el of hidden) el.style.visibility = 'hidden';
  // Keep the defocused planes at unit scale. Chromium can reuse a different
  // raster scale after a zoom and change background pixels on reverse seeks.
  outgoing.style.opacity = String(1 - t);
  incoming.style.opacity = String(t);
  outgoing.style.filter = `blur(${t * 6}px)`;
  incoming.style.filter = `blur(${(1 - t) * 6}px)`;
  stage.appendChild(overlay);
  return () => {
    overlay.remove();
    outgoing.style.filter = incoming.style.filter = '';
    for (const el of hidden) el.style.visibility = '';
  };
}
