/**
 * ClickVideo v11 Reference-to-Style Cloner & Side-by-Side Look Proof Sheet.
 *
 * Extracts dominant palette tokens (primary bg, surface, ink, muted, accent,
 * dark/light contrast ground), register motion personality, and caption/backdrop
 * defaults from 1-4 reference frames/screenshots — registering cleanly as a user
 * style via `importUserStyleSkill()` without altering the 9 built-in styles.
 */

import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { DEFAULT_CONFIG_DIR } from './config/index.mjs';
import { importUserStyleSkill } from './assets-library.mjs';
import { applyStylePresetToProject, ensureContrast, relativeLuminance } from './style-resolver.mjs';
import { atomicWrite, readProject, writeProject } from './workspace.mjs';

const requireEngine = createRequire(new URL('./package.json', import.meta.url));
const { createCanvas, loadImage } = requireEngine('@napi-rs/canvas');

function toHex(r, g, b) {
  const ch = (v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
  return `#${ch(r)}${ch(g)}${ch(b)}`.toUpperCase();
}

function rgbDist(a, b) {
  return Math.hypot(a.r - b.r, a.g - b.g, a.b - b.b);
}

function rgbToSatLum(r, g, b) {
  const rn = r / 255; const gn = g / 255; const bn = b / 255;
  const max = Math.max(rn, gn, bn); const min = Math.min(rn, gn, bn);
  const l = (max + min) * 0.5;
  const d = max - min;
  const s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1) || 1e-6);
  return { sat: s, lum: l };
}

function shiftHexLightness(hex, deltaRgb) {
  const clean = hex.replace('#', '');
  const r = Math.max(0, Math.min(255, parseInt(clean.slice(0, 2), 16) + deltaRgb));
  const g = Math.max(0, Math.min(255, parseInt(clean.slice(2, 4), 16) + deltaRgb));
  const b = Math.max(0, Math.min(255, parseInt(clean.slice(4, 6), 16) + deltaRgb));
  return toHex(r, g, b);
}

/**
 * Quantizes 1-4 reference images into coherent ClickVideo style tokens & register metadata.
 */
export async function measureReferenceStyle(imagePaths = [], { styleId = 'cloned-ref', name = null } = {}) {
  const paths = (Array.isArray(imagePaths) ? imagePaths : [imagePaths]).filter(Boolean).slice(0, 4);
  if (!paths.length) throw new Error('Provide at least one reference image path.');

  const buckets = new Map();
  let totalWeight = 0;

  for (const p of paths) {
    const abs = resolve(p);
    if (!existsSync(abs)) throw new Error(`Reference image not found: ${abs}`);
    const img = await loadImage(readFileSync(abs));
    const sw = 120;
    const sh = Math.max(40, Math.round((sw * (img.height || 9)) / (img.width || 16)));
    const canvas = createCanvas(sw, sh);
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0, sw, sh);
    const data = ctx.getImageData(0, 0, sw, sh).data;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] < 64) continue;
      const r = data[i]; const g = data[i + 1]; const b = data[i + 2];
      const kr = Math.min(255, Math.round(r / 12) * 12);
      const kg = Math.min(255, Math.round(g / 12) * 12);
      const kb = Math.min(255, Math.round(b / 12) * 12);
      const key = `${kr},${kg},${kb}`;
      const cur = buckets.get(key) || { rSum: 0, gSum: 0, bSum: 0, count: 0 };
      cur.rSum += r; cur.gSum += g; cur.bSum += b; cur.count += 1;
      buckets.set(key, cur);
      totalWeight += 1;
    }
  }

  const clusters = [...buckets.values()]
    .map((b) => {
      const r = Math.round(b.rSum / b.count);
      const g = Math.round(b.gSum / b.count);
      const bVal = Math.round(b.bSum / b.count);
      const { sat, lum } = rgbToSatLum(r, g, bVal);
      return {
        r, g, b: bVal,
        hex: toHex(r, g, bVal),
        count: b.count,
        share: b.count / Math.max(1, totalWeight),
        sat,
        lum,
        relLum: relativeLuminance(toHex(r, g, bVal)),
      };
    })
    .sort((a, b) => b.count - a.count);

  if (!clusters.length) throw new Error('Reference images contain no opaque pixels.');

  const bgCluster = clusters[0];
  const bgHex = bgCluster.hex;
  const isLight = bgCluster.relLum > 0.45;

  // Pick surface distinct enough to layer cleanly above bg
  const neutralCandidate = clusters.find((c) => rgbDist(c, bgCluster) >= 12 && rgbDist(c, bgCluster) <= 75 && c.sat < 0.35 && c.share >= 0.01);
  const surfaceHex = neutralCandidate
    ? neutralCandidate.hex
    : shiftHexLightness(bgHex, isLight ? 10 : 16);

  // Pick accent: vivid chroma cluster distinct from background
  const accentCandidates = clusters
    .filter((c) => rgbDist(c, bgCluster) >= 52 && c.sat >= 0.25 && c.lum >= 0.14 && c.lum <= 0.86)
    .sort((a, b) => (b.sat * Math.log1p(b.count)) - (a.sat * Math.log1p(a.count)));
  const rawAccent = accentCandidates[0]?.hex || (isLight ? '#B44728' : '#E8C568');
  const primaryAccent = ensureContrast(rawAccent, bgHex, 3.2);

  // Pick ink: highest-contrast cluster matching opposite polarity
  const inkCandidates = clusters
    .filter((c) => (isLight ? c.relLum < 0.25 : c.relLum > 0.65) && rgbDist(c, bgCluster) >= 85)
    .sort((a, b) => b.count - a.count);
  const rawInk = inkCandidates[0]?.hex || (isLight ? '#1C211D' : '#F4F0E6');
  const primaryInk = ensureContrast(rawInk, bgHex, 7.0);
  const primaryMuted = ensureContrast(shiftHexLightness(primaryInk, isLight ? 52 : -48), bgHex, 4.5);
  const primaryLine = shiftHexLightness(bgHex, isLight ? -24 : 26);

  // Counter-ground contrast variant
  const contrastBg = isLight ? '#1B2420' : '#F4F0E6';
  const contrastSurface = isLight ? '#24312B' : '#FBF9F2';
  const contrastInk = isLight ? '#F4F0E6' : '#1C211D';
  const contrastAccent = ensureContrast(rawAccent, contrastBg, 4.5);

  const altBg = shiftHexLightness(bgHex, isLight ? -10 : 12);
  const register = isLight
    ? (accentCandidates[0]?.sat > 0.55 ? 'editorial' : 'clean')
    : (accentCandidates[0]?.sat > 0.65 ? 'kinetic' : 'editorial');

  const safeId = String(styleId || 'cloned-ref').replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 64) || 'cloned-ref';
  const displayName = name || `Cloned · ${safeId}`;

  const style = {
    id: safeId,
    name: displayName,
    tagline: `Reference-cloned ${isLight ? 'light' : 'dark'} visual grammar (${register})`,
    contractVersion: 2,
    bestFor: ['reference-matched', register, isLight ? 'warm-editorial' : 'high-contrast'],
    register,
    grounds: {
      primary: {
        bg: bgHex,
        surface: surfaceHex,
        ink: primaryInk,
        muted: primaryMuted,
        accent: primaryAccent,
        line: primaryLine,
        danger: '#C53A2B',
        mark: rawAccent,
      },
      alt: {
        bg: altBg,
        surface: surfaceHex,
        ink: primaryInk,
        muted: primaryMuted,
        accent: primaryAccent,
        line: primaryLine,
        danger: '#C53A2B',
        mark: rawAccent,
      },
      contrast: {
        bg: contrastBg,
        surface: contrastSurface,
        ink: contrastInk,
        muted: isLight ? '#9FAEA6' : '#5A655D',
        accent: contrastAccent,
        line: isLight ? 'rgba(255,255,255,0.14)' : '#DCD5C5',
        danger: '#EF4444',
        mark: contrastAccent,
      },
      accent: {
        bg: ensureContrast(rawAccent, '#FFFFFF', 4.5) === rawAccent && relativeLuminance(rawAccent) < 0.35 ? rawAccent : contrastBg,
        surface: contrastSurface,
        ink: '#FBF9F2',
        muted: '#D5E0D9',
        accent: isLight ? '#E8C568' : rawAccent,
        line: 'rgba(255,255,255,0.16)',
        danger: '#FCA5A5',
        mark: '#E8C568',
      },
    },
    groundRotation: ['primary', 'alt', 'primary', 'contrast'],
    transitions: ['shape-morph', 'zoom-through', 'ink-wipe', 'cut'],
    caption: {
      template: isLight ? 'editorial-serif' : 'cinema-subtitle',
      accentColor: primaryAccent,
    },
    motionPersonality: {
      springPreset: register === 'kinetic' ? 'punch-slam' : register === 'clean' ? 'apple-smooth' : 'editorial-calm',
      grain: register === 'clean' ? 0 : 0.08,
    },
    extractedPalette: clusters.slice(0, 6).map((c) => ({ hex: c.hex, share: Math.round(c.share * 1000) / 1000 })),
  };

  const backdropJs = `export function drawBackdrop(ctx, width, height, { timeMs = 0, ground = {} } = {}) {
  const bg = ground.bg || '${bgHex}';
  const surface = ground.surface || '${surfaceHex}';
  const accent = ground.accent || '${primaryAccent}';
  const g = ctx.createRadialGradient(width * 0.48, height * 0.36, 40, width * 0.5, height * 0.5, width * 0.85);
  g.addColorStop(0, surface);
  g.addColorStop(0.65, bg);
  g.addColorStop(1, bg);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, width, height);
  ctx.save();
  ctx.globalAlpha = 0.06;
  ctx.fillStyle = accent;
  const r = 180 + Math.sin(timeMs * 0.001) * 16;
  ctx.beginPath();
  ctx.arc(width * 0.86, height * 0.16, r, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}
`;

  const tokensCss = `:root {
  --cv-bg: ${bgHex};
  --cv-surface: ${surfaceHex};
  --cv-ink: ${primaryInk};
  --cv-muted: ${primaryMuted};
  --cv-accent: ${primaryAccent};
  --cv-line: ${primaryLine};
}
`;

  const styleMd = [
    `# ${displayName} (${safeId})`,
    '',
    `- **Polarity:** ${isLight ? 'Light' : 'Dark'} · **Recommended Register:** \`${register}\``,
    `- **Ground BG:** \`${bgHex}\` · **Surface:** \`${surfaceHex}\` · **Ink:** \`${primaryInk}\` · **Accent:** \`${primaryAccent}\``,
    `- **Reference Inputs:** ${paths.map((p) => `\`${p.replaceAll('\\', '/')}\``).join(', ')}`,
  ].join('\n');

  return { styleId: safeId, style, tokensCss, backdropJs, styleMd };
}

/**
 * Clones reference frame visual grammar into a user style stored cleanly in `configDir/styles/`,
 * and optionally applies it directly to `applyToProjectPath`.
 */
export async function cloneStyleFromReferences(imagePaths, {
  styleId = 'cloned-ref',
  name = null,
  configDir = DEFAULT_CONFIG_DIR,
  applyToProjectPath = null,
} = {}) {
  const measured = await measureReferenceStyle(imagePaths, { styleId, name });
  const savedStyle = importUserStyleSkill({
    configDir,
    id: measured.styleId,
    style: measured.style,
    tokensCss: measured.tokensCss,
    backdropJs: measured.backdropJs,
    styleMd: measured.styleMd,
  });

  let applied = null;
  if (applyToProjectPath) {
    const loaded = readProject(applyToProjectPath);
    const { project: updated } = applyStylePresetToProject(loaded.project, { styleId: savedStyle.id, configDir, syncScenes: true, syncCaptions: true });
    const saved = writeProject(loaded.projectDir, updated, { expectedRevision: loaded.project.revision, updatedBy: 'style-clone' });
    applied = { styleId: savedStyle.id, revision: saved.revision };
  }

  return {
    styleId: savedStyle.id,
    manifest: savedStyle,
    style: measured.style,
    styleMd: measured.styleMd,
    applied,
  };
}

/**
 * Renders a 1920x1080 side-by-side Look Proof comparison sheet (REFERENCE vs GENERATED + color swatches).
 */
export async function renderStyleCompareSheet(referencePath, generatedPath, outputPath) {
  const refAbs = resolve(referencePath);
  const genAbs = resolve(generatedPath);
  if (!existsSync(refAbs)) throw new Error(`Reference image missing: ${refAbs}`);
  if (!existsSync(genAbs)) throw new Error(`Generated frame missing: ${genAbs}`);

  const [refImg, genImg] = await Promise.all([loadImage(readFileSync(refAbs)), loadImage(readFileSync(genAbs))]);
  const measured = await measureReferenceStyle([refAbs]);
  const W = 1920; const H = 1080;
  const canvas = createCanvas(W, H);
  const ctx = canvas.getContext('2d');

  ctx.fillStyle = '#0D1210';
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = '#18211E';
  ctx.fillRect(0, 0, W, 64);
  ctx.fillStyle = '#FBF9F2';
  ctx.font = 'bold 22px sans-serif';
  ctx.fillText('V11 LOOK PROOF COMPARISON · REFERENCE vs GENERATED', 32, 40);

  const boxW = 890;
  const boxH = 500;
  const drawPane = (img, x, label, borderColor) => {
    const y = 140;
    ctx.fillStyle = '#141B18';
    ctx.fillRect(x, y - 38, boxW, 38);
    ctx.fillStyle = '#E8F0EC';
    ctx.font = 'bold 17px monospace';
    ctx.fillText(label, x + 12, y - 13);

    const scale = Math.min(boxW / img.width, boxH / img.height);
    const dw = img.width * scale;
    const dh = img.height * scale;
    ctx.fillStyle = '#090D0B';
    ctx.fillRect(x, y, boxW, boxH);
    ctx.drawImage(img, x + (boxW - dw) * 0.5, y + (boxH - dh) * 0.5, dw, dh);
    ctx.strokeStyle = borderColor;
    ctx.lineWidth = 3;
    ctx.strokeRect(x, y, boxW, boxH);
  };

  drawPane(refImg, 48, 'REFERENCE TARGET', '#E8C568');
  drawPane(genImg, W - 48 - boxW, 'GENERATED STAGE', '#34D399');

  // Swatch strip along bottom
  const swatches = [
    { name: 'PRIMARY BG', hex: measured.style.grounds.primary.bg },
    { name: 'SURFACE', hex: measured.style.grounds.primary.surface },
    { name: 'INK', hex: measured.style.grounds.primary.ink },
    { name: 'ACCENT', hex: measured.style.grounds.primary.accent },
    { name: 'CONTRAST BG', hex: measured.style.grounds.contrast.bg },
  ];
  const swW = 330;
  const swY = 740;
  for (let i = 0; i < swatches.length; i += 1) {
    const s = swatches[i];
    const sx = 48 + i * (swW + 40);
    ctx.fillStyle = s.hex;
    ctx.fillRect(sx, swY, swW, 130);
    ctx.strokeStyle = 'rgba(255,255,255,0.22)';
    ctx.lineWidth = 2;
    ctx.strokeRect(sx, swY, swW, 130);
    ctx.fillStyle = '#E8F0EC';
    ctx.font = 'bold 16px monospace';
    ctx.fillText(`${s.name}  ${s.hex}`, sx, swY + 160);
  }

  const outAbs = resolve(outputPath);
  mkdirSync(dirname(outAbs), { recursive: true });
  const bytes = canvas.toBuffer('image/png');
  atomicWrite(outAbs, bytes);
  return { outputPath: outAbs, style: measured.style, bytes };
}
