export const MOTION_PALETTES = Object.freeze({
  'obsidian-amber': {
    bg: '#090b10',
    surface: '#11151d',
    ink: '#f3f4f6',
    muted: '#9ca3af',
    accent: '#e5b869',
    accentSoft: 'rgba(229, 184, 105, 0.18)',
    hairline: 'rgba(255, 255, 255, 0.09)',
    light: false,
  },
  'editorial-paper': {
    bg: '#f5f2eb',
    surface: '#ebe6dc',
    ink: '#181a18',
    muted: '#5c625c',
    accent: '#c2410c',
    accentSoft: 'rgba(194, 65, 12, 0.12)',
    hairline: 'rgba(24, 26, 24, 0.12)',
    light: true,
  },
  'graphite-mint': {
    bg: '#0c0f12',
    surface: '#141920',
    ink: '#f1f5f9',
    muted: '#94a3b8',
    accent: '#34d399',
    accentSoft: 'rgba(52, 211, 153, 0.16)',
    hairline: 'rgba(255, 255, 255, 0.08)',
    light: false,
  },
  'cobalt-ink': {
    bg: '#0b0e14',
    surface: '#131923',
    ink: '#f8fafc',
    muted: '#94a3b8',
    accent: '#60a5fa',
    accentSoft: 'rgba(96, 165, 250, 0.18)',
    hairline: 'rgba(255, 255, 255, 0.08)',
    light: false,
  },
});

export function resolvePalette(idOrObj) {
  if (idOrObj && typeof idOrObj === 'object') {
    return { ...MOTION_PALETTES['obsidian-amber'], ...idOrObj };
  }
  return MOTION_PALETTES[idOrObj] || MOTION_PALETTES['obsidian-amber'];
}

export function isLightBg(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || ''));
  if (!m) return false;
  const n = parseInt(m[1], 16);
  const r = (n >> 16) & 255;
  const g = (n >> 8) & 255;
  const b = n & 255;
  return (0.299 * r + 0.587 * g + 0.114 * b) > 155;
}

export function easeInOutCubic(t) {
  const c = Math.max(0, Math.min(1, t));
  return c < 0.5 ? 4 * c * c * c : 1 - ((-2 * c + 2) ** 3) / 2;
}

export function easeOutCubic(t) {
  const c = Math.max(0, Math.min(1, t));
  return 1 - ((1 - c) ** 3);
}

export function lerp(a, b, t) {
  return a + (b - a) * t;
}
