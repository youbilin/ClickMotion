/**
 * ClickVideo Lightweight Custom Font Hot-Discovery & Skia CJK Font Loader.
 *
 * Keeps the repository free of heavy font binaries while enabling unlimited typography:
 * - Auto-discovers user fonts (`~/.clickvideo/fonts/`) and project fonts (`<projectDir>/assets/fonts/`)
 * - Validates binary font magic bytes (TTF / OTF / WOFF / WOFF2) and prevents path traversal
 * - Generates `@font-face` CSS for Chromium (`asset-host.mjs`) AND registers into Skia `GlobalFonts`
 * - Registers curated local OS CJK fonts (STZhongsong, STKaiti, STFangsong, Source Han Serif, etc.) for Skia parity
 */

import { existsSync, openSync, closeSync, readdirSync, readSync, realpathSync, statSync } from 'node:fs';
import { basename, extname, isAbsolute, join, relative, resolve } from 'node:path';
import { DEFAULT_CONFIG_DIR } from './config/index.mjs';

const MAX_FONT_BYTES = 32 * 1024 * 1024;
const FONT_FORMATS = Object.freeze({
  '.ttf': { format: 'truetype', mime: 'font/ttf' },
  '.otf': { format: 'opentype', mime: 'font/otf' },
  '.woff': { format: 'woff', mime: 'font/woff' },
  '.woff2': { format: 'woff2', mime: 'font/woff2' },
});

function insideRoot(root, candidate) {
  const r = existsSync(root) ? realpathSync(root) : resolve(root);
  const c = existsSync(candidate) ? realpathSync(candidate) : resolve(candidate);
  const rel = relative(r, c);
  return !rel.startsWith('..') && !isAbsolute(rel);
}

/** Checks leading 4-byte font magic header (TrueType, OpenType CFF, WOFF, WOFF2, TTC). */
export function isValidFontFile(filePath) {
  try {
    const st = statSync(filePath);
    if (!st.isFile() || st.size < 16 || st.size > MAX_FONT_BYTES) return false;
    const buf = Buffer.alloc(4);
    const fd = openSync(filePath, 'r');
    try { readSync(fd, buf, 0, 4, 0); } finally { closeSync(fd); }
    const tag = buf.toString('ascii');
    if (['OTTO', 'wOFF', 'wOF2', 'ttcf', 'true'].includes(tag)) return true;
    if (buf[0] === 0x00 && buf[1] === 0x01 && buf[2] === 0x00 && buf[3] === 0x00) return true;
    return false;
  } catch {
    return false;
  }
}

function inferFontMeta(filename) {
  const ext = extname(filename).toLowerCase();
  const stem = basename(filename, ext);
  let weight = 400;
  let style = 'normal';
  if (/italic|oblique/i.test(stem)) style = 'italic';
  if (/black|heavy|ultra/i.test(stem)) weight = 900;
  else if (/extrabold|ultrabold/i.test(stem)) weight = 800;
  else if (/semibold|demibold/i.test(stem)) weight = 600;
  else if (/bold/i.test(stem)) weight = 700;
  else if (/medium/i.test(stem)) weight = 500;
  else if (/light|thin/i.test(stem)) weight = 300;
  const cleaned = stem
    .replace(/[-_ ]?(?:regular|normal|bold|semibold|demibold|extrabold|ultrabold|medium|light|thin|heavy|black|italic|oblique)$/i, '')
    .replace(/[_]+/g, ' ')
    .replace(/[^a-zA-Z0-9\u4e00-\u9fff -]/g, '')
    .trim();
  return {
    family: cleaned || stem.replace(/[^a-zA-Z0-9\u4e00-\u9fff-]/g, '') || 'CustomFont',
    weight,
    style,
    ...(FONT_FORMATS[ext] || FONT_FORMATS['.ttf']),
  };
}

export function userFontsDir(configDir = DEFAULT_CONFIG_DIR) {
  return join(resolve(configDir || DEFAULT_CONFIG_DIR), 'fonts');
}

function scanFontDir(dir, source) {
  if (!dir || !existsSync(dir)) return [];
  const items = [];
  for (const name of readdirSync(dir).sort()) {
    if (name.startsWith('.')) continue;
    const ext = extname(name).toLowerCase();
    if (!FONT_FORMATS[ext]) continue;
    const full = join(dir, name);
    if (!insideRoot(dir, full) || !isValidFontFile(full)) continue;
    const meta = inferFontMeta(name);
    items.push({
      source,
      file: name,
      filePath: full,
      urlPath: `custom-fonts/${source}/${encodeURIComponent(name)}`,
      ...meta,
    });
  }
  return items;
}

/** Lists validated custom fonts from `~/.clickvideo/fonts/` and optional `<projectDir>/assets/fonts/`. */
export function listCustomFonts({ projectDir = null, configDir = DEFAULT_CONFIG_DIR } = {}) {
  const out = [...scanFontDir(userFontsDir(configDir), 'user')];
  if (projectDir) {
    out.push(...scanFontDir(join(resolve(projectDir), 'assets/fonts'), 'project'));
  }
  return out;
}

export function resolveCustomFontFile(source, fileName, { projectDir = null, configDir = DEFAULT_CONFIG_DIR } = {}) {
  const cleanName = basename(String(fileName || ''));
  const ext = extname(cleanName).toLowerCase();
  if (!cleanName || cleanName !== fileName || !FONT_FORMATS[ext]) throw new Error('Invalid font filename.');
  const root = source === 'project'
    ? (projectDir ? join(resolve(projectDir), 'assets/fonts') : null)
    : source === 'user' ? userFontsDir(configDir) : null;
  if (!root || !existsSync(root)) throw new Error('Font directory not available.');
  const filePath = join(root, cleanName);
  if (!insideRoot(root, filePath) || !isValidFontFile(filePath)) throw new Error('Unknown or invalid custom font.');
  return { filePath, ...FONT_FORMATS[ext] };
}

/** Builds a CSS `@font-face` stylesheet for Chromium stage & scene documents. */
export function buildCustomFontsCss(fonts = [], baseUrl = '') {
  if (!Array.isArray(fonts) || !fonts.length) return '';
  return fonts.map((f) => {
    const safeFamily = String(f.family || 'CustomFont').replace(/['"\\\r\n]/g, '');
    const href = `${baseUrl}${f.urlPath}`;
    return `@font-face { font-family: '${safeFamily}'; src: url('${href}') format('${f.format}'); font-weight: ${f.weight}; font-style: ${f.style}; font-display: block; }`;
  }).join('\n') + '\n';
}

const WINDOWS_CURATED_CJK_FONTS = [
  ['STZHONGS.TTF', 'STZhongsong'],
  ['STKAITI.TTF', 'STKaiti'],
  ['simkai.ttf', 'KaiTi'],
  ['STFANGSO.TTF', 'STFangsong'],
  ['simfang.ttf', 'FangSong'],
  ['STSONG.TTF', 'STSong'],
  ['Source Han Serif SC Heavy (TrueType).ttf', 'Source Han Serif SC Heavy'],
  ['HYZhongHeiTi-197.ttf', 'HYZhongHeiTi'],
  ['LXGWWenKai-Regular.ttf', 'LXGW WenKai'],
  ['LXGWWenKai-Bold.ttf', 'LXGW WenKai'],
];

let systemFontsRegistered = false;
const registeredCustomPaths = new Set();

/** Registers curated local OS CJK fonts (Windows/macOS) into Skia GlobalFonts once so Skia matches Chromium typography. */
export function registerSystemCjkFontsForSkia(GlobalFonts) {
  if (systemFontsRegistered || !GlobalFonts?.registerFromPath) return;
  systemFontsRegistered = true;
  if (process.platform === 'win32') {
    const winFonts = 'C:\\Windows\\Fonts';
    if (existsSync(winFonts)) {
      for (const [file, alias] of WINDOWS_CURATED_CJK_FONTS) {
        const full = join(winFonts, file);
        if (existsSync(full)) {
          try { GlobalFonts.registerFromPath(full, alias); } catch {}
        }
      }
    }
  } else if (process.platform === 'darwin') {
    for (const [full, alias] of [
      ['/System/Library/Fonts/Supplemental/Songti.ttc', 'Songti SC'],
      ['/System/Library/Fonts/Supplemental/Kaiti.ttc', 'Kaiti SC'],
      ['/System/Library/Fonts/PingFang.ttc', 'PingFang SC'],
    ]) {
      if (existsSync(full)) {
        try { GlobalFonts.registerFromPath(full, alias); } catch {}
      }
    }
  }
}

/** Registers user (`~/.clickvideo/fonts/`) and project (`assets/fonts/`) fonts into Skia GlobalFonts. */
export function registerCustomFontsForSkia(GlobalFonts, { projectDir = null, configDir = DEFAULT_CONFIG_DIR } = {}) {
  registerSystemCjkFontsForSkia(GlobalFonts);
  if (!GlobalFonts?.registerFromPath) return [];
  const fonts = listCustomFonts({ projectDir, configDir });
  for (const f of fonts) {
    if (registeredCustomPaths.has(f.filePath)) continue;
    try {
      GlobalFonts.registerFromPath(f.filePath, f.family);
      registeredCustomPaths.add(f.filePath);
    } catch {}
  }
  return fonts;
}
