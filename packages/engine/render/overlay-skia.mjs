import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCanvas, GlobalFonts, ImageData } from '@napi-rs/canvas';
import { formatCaptionLines } from '../../core/captions.js';
import { registerCustomFontsForSkia } from '../fonts-library.mjs';
import { probeMedia } from './media.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const FONTS_DIR = join(ROOT, 'packages/scene-runtime/dist/fonts');
let fontsLoaded = false;

export function ensureSkiaFonts({ projectDir = null, configDir = null } = {}) {
  if (!fontsLoaded) {
    fontsLoaded = true;
    if (existsSync(FONTS_DIR)) {
      try { GlobalFonts.loadFontsFromDir(FONTS_DIR); } catch { /* Fall back to system fonts. */ }
    }
  }
  registerCustomFontsForSkia(GlobalFonts, { projectDir, configDir });
}

function smooth(x) {
  const c = Math.max(0, Math.min(1, x));
  return c * c * (3 - 2 * c);
}

function parseHexRgb(hex) {
  const clean = String(hex || '#38bdf8').replace('#', '').trim();
  const full = clean.length === 3 ? clean.split('').map((ch) => ch + ch).join('') : clean.padEnd(6, '0').slice(0, 6);
  const num = Number.parseInt(full, 16);
  if (!Number.isFinite(num)) return [56, 189, 248];
  return [(num >> 16) & 255, (num >> 8) & 255, num & 255];
}

function mixRgb(hexA, hexB, ratio) {
  const [r1, g1, b1] = parseHexRgb(hexA);
  const [r2, g2, b2] = parseHexRgb(hexB);
  const t = Math.max(0, Math.min(1, ratio));
  return `rgb(${Math.round(r1 + (r2 - r1) * t)}, ${Math.round(g1 + (g2 - g1) * t)}, ${Math.round(b1 + (b2 - b1) * t)})`;
}

function drawRoundedRectPath(ctx, x, y, w, h, r) {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.lineTo(x + w - rr, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rr);
  ctx.lineTo(x + w, y + h - rr);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
  ctx.lineTo(x + rr, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rr);
  ctx.lineTo(x, y + rr);
  ctx.quadraticCurveTo(x, y, x + rr, y);
  ctx.closePath();
}

function intersection(a, b) {
  return Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x))
    * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
}

/**
 * Sequential raw-RGBA FFmpeg frame reader to avoid per-frame seeking overhead.
 */
export function createVideoFrameReader(filePath, {
  width, height, fps, trimStartMs = 0, playbackRate = 1, fit = 'contain', ffmpeg = 'ffmpeg', signal,
}) {
  const w = Math.max(2, Math.round(width));
  const h = Math.max(2, Math.round(height));
  const frameBytes = w * h * 4;
  const filters = [];
  if (Number.isFinite(playbackRate) && playbackRate > 0 && Math.abs(playbackRate - 1) > 0.001) {
    filters.push(`setpts=PTS/${playbackRate.toFixed(6)}`);
  }
  filters.push(`fps=${fps}`);
  if (fit === 'contain') {
    filters.push(`scale=${w}:${h}:force_original_aspect_ratio=decrease`, `pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2:color=#090d16`);
  } else {
    filters.push(`scale=${w}:${h}`);
  }
  const args = [
    '-v', 'error',
    ...(trimStartMs > 0 ? ['-ss', (trimStartMs / 1000).toFixed(4)] : []),
    '-i', resolve(filePath),
    '-an', '-sn', '-dn',
    '-vf', filters.join(','),
    '-f', 'rawvideo',
    '-pix_fmt', 'rgba',
    'pipe:1',
  ];

  const child = spawn(ffmpeg, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  const chunks = [];
  let buffered = 0;
  let ended = false;
  let closed = false;
  let error = null;
  let stderr = '';
  let lastFrame = null;
  let frameIndex = 0;
  let waiter = null;

  const notify = () => {
    if (!waiter) return;
    const fn = waiter;
    waiter = null;
    fn();
  };

  child.stderr.on('data', (chunk) => { stderr = (stderr + chunk.toString()).slice(-4000); });
  child.on('error', (err) => { error = err; ended = true; notify(); });
  child.on('close', (code) => {
    ended = true;
    if (code !== 0 && !closed && !error && !lastFrame) {
      error = new Error(`Video decode failed (${code}): ${stderr}`);
    }
    notify();
  });
  child.stdout.on('data', (chunk) => {
    chunks.push(chunk);
    buffered += chunk.length;
    if (buffered >= frameBytes * 3) child.stdout.pause();
    if (buffered >= frameBytes) notify();
  });
  child.stdout.on('end', () => { ended = true; notify(); });

  const onAbort = () => close();
  signal?.addEventListener('abort', onAbort, { once: true });

  function pullBytes() {
    if (buffered < frameBytes) return null;
    const out = Buffer.allocUnsafe(frameBytes);
    let copied = 0;
    while (copied < frameBytes && chunks.length) {
      const head = chunks[0];
      const need = frameBytes - copied;
      if (head.length <= need) {
        head.copy(out, copied);
        copied += head.length;
        chunks.shift();
      } else {
        head.copy(out, copied, 0, need);
        chunks[0] = head.subarray(need);
        copied += need;
      }
    }
    buffered -= frameBytes;
    if (buffered < frameBytes * 2 && !ended && !closed) child.stdout.resume();
    return out;
  }

  async function nextFrame() {
    if (signal?.aborted) throw new Error('Render cancelled.');
    while (buffered < frameBytes && !ended && !closed) {
      await new Promise((resolveWait) => { waiter = resolveWait; });
    }
    if (error && !lastFrame) throw error;
    const bytes = pullBytes();
    if (bytes) {
      lastFrame = bytes;
      frameIndex += 1;
      return bytes;
    }
    frameIndex += 1;
    return lastFrame;
  }

  let closePromise = null;
  const exited = new Promise((resolveExit) => {
    child.once('close', () => resolveExit());
    child.once('error', () => resolveExit());
  });
  function close() {
    if (closed) return closePromise || exited;
    closed = true;
    signal?.removeEventListener('abort', onAbort);
    try { child.kill(); } catch {}
    notify();
    closePromise = Promise.race([exited, new Promise((r) => setTimeout(r, 1500))]);
    return closePromise;
  }

  return {
    width: w,
    height: h,
    get frameIndex() { return frameIndex; },
    nextFrame,
    close,
  };
}

/**
 * Manages webcam decoders across a Skia render segment, keeping source time in sync
 * even across timelineCuts jumps.
 */
export function createWebcamManager(project, projectDir, { width, height, fps, ffmpeg = 'ffmpeg', signal, resolveAsset }) {
  const tracks = (project.tracks?.webcam || []).filter((track) => !track.hidden && track.src);
  const entries = new Map();

  async function frameForTrack(track, trackTimeMs) {
    let entry = entries.get(track.id);
    const desiredFps = fps;
    const targetFrame = Math.max(0, Math.round(trackTimeMs * desiredFps / 1000));
    const file = resolveAsset(projectDir, track.src);

    if (!entry) {
      let vw = 320, vh = 240;
      try {
        const info = await probeMedia(file, { ffprobe: ffmpeg.replace(/ffmpeg(\.exe)?$/i, 'ffprobe$1') });
        const stream = info.streams.find((s) => s.codec_type === 'video');
        if (stream?.width && stream?.height) {
          const scale = Math.min(1, width / stream.width, height / stream.height);
          vw = Math.max(2, Math.round(stream.width * scale / 2) * 2);
          vh = Math.max(2, Math.round(stream.height * scale / 2) * 2);
        }
      } catch { /* Use safe fallback size. */ }
      const scratch = createCanvas(vw, vh);
      const reader = createVideoFrameReader(file, {
        width: vw, height: vh, fps: desiredFps, trimStartMs: Math.max(0, trackTimeMs), fit: 'stretch', ffmpeg, signal,
      });
      entry = { vw, vh, scratch, scratchCtx: scratch.getContext('2d'), reader, baseFrame: targetFrame, lastBytes: null, file };
      entries.set(track.id, entry);
    }

    const currentExpected = entry.baseFrame + entry.reader.frameIndex - 1;
    // If time jumped backward or far forward (e.g. timelineCut), reopen from the exact position.
    if (entry.reader.frameIndex > 0 && (targetFrame < currentExpected || targetFrame - currentExpected > Math.max(15, desiredFps))) {
      entry.reader.close();
      entry.reader = createVideoFrameReader(entry.file, {
        width: entry.vw, height: entry.vh, fps: desiredFps, trimStartMs: Math.max(0, trackTimeMs), fit: 'stretch', ffmpeg, signal,
      });
      entry.baseFrame = targetFrame;
    }

    let steps = entry.reader.frameIndex === 0 ? 1 : Math.max(0, targetFrame - (entry.baseFrame + entry.reader.frameIndex - 1));
    for (let i = 0; i < steps; i += 1) {
      const bytes = await entry.reader.nextFrame();
      if (bytes) entry.lastBytes = bytes;
    }
    if (!entry.lastBytes) return null;
    const img = new ImageData(new Uint8ClampedArray(entry.lastBytes.buffer, entry.lastBytes.byteOffset, entry.lastBytes.byteLength), entry.vw, entry.vh);
    entry.scratchCtx.putImageData(img, 0, 0);
    return { canvas: entry.scratch, width: entry.vw, height: entry.vh };
  }

  async function draw(ctx, sourceTimeMs, state) {
    if (!tracks.length) return;
    for (const track of tracks) {
      if (sourceTimeMs < track.startMs || sourceTimeMs >= track.endMs) continue;
      const trackTimeMs = (track.trimStartMs || 0) + (sourceTimeMs - track.startMs);
      const video = await frameForTrack(track, trackTimeMs);
      if (!video) continue;

      const layout = {
        defaultCorner: 'bottom-right',
        sizeFraction: 0.22,
        autoDodgeTarget: true,
        ...track.layout,
        ...track.layout?.overrides?.find((item) => sourceTimeMs >= item.startMs && sourceTimeMs < item.endMs),
      };
      const size = Math.min(width, height) * layout.sizeFraction;
      const pad = Math.min(width, height) * 0.035;
      const boxes = [
        { x: pad, y: pad },
        { x: width - size - pad, y: pad },
        { x: pad, y: height - size - pad },
        { x: width - size - pad, y: height - size - pad },
      ].map((box) => ({ ...box, w: size, h: size }));
      const names = ['top-left', 'top-right', 'bottom-left', 'bottom-right'];
      let box = boxes[Math.max(0, names.indexOf(layout.defaultCorner))];
      if (layout.mode === 'full-screen') {
        box = { x: 0, y: 0, w: width, h: height };
      } else if (layout.mode === 'split-left' || layout.mode === 'split-right') {
        box = { x: layout.mode === 'split-right' ? width * 0.55 : 0, y: 0, w: width * 0.45, h: height };
      } else if (layout.autoDodgeTarget && state?.targetRectStage) {
        const target = state.targetRectStage;
        const avoid = { x: target.x * width, y: target.y * height, w: target.w * width, h: target.h * height };
        if (intersection(box, avoid) > 0) {
          box = boxes.reduce((best, item) => (intersection(item, avoid) < intersection(best, avoid) ? item : best), box);
        }
      }

      ctx.save();
      if (track.mask === 'circle' && Math.abs(box.w - box.h) < 0.5) {
        ctx.beginPath();
        ctx.arc(box.x + box.w / 2, box.y + box.h / 2, box.w / 2, 0, Math.PI * 2);
      } else {
        drawRoundedRectPath(ctx, box.x, box.y, box.w, box.h, track.radiusPx ?? 24);
      }
      ctx.clip();
      const scale = Math.max(box.w / video.width, box.h / video.height);
      const dw = video.width * scale;
      const dh = video.height * scale;
      ctx.drawImage(video.canvas, box.x + (box.w - dw) / 2, box.y + (box.h - dh) / 2, dw, dh);
      ctx.restore();
    }
  }

  async function close() {
    await Promise.allSettled([...entries.values()].map((entry) => entry.reader.close()));
    entries.clear();
  }

  return { hasTracks: tracks.length > 0, draw, close };
}

function resolveSkiaLightGround(style, project, state) {
  if (style.colorScheme === 'light') return true;
  if (style.colorScheme === 'dark') return false;
  const activeScene = project?.tracks?.visual?.[state?.sceneIndex];
  const skinLight = Boolean(project?.director?.styleSkin?.light);
  const gv = activeScene?.groundVariant;
  if (gv === 'contrast') return !skinLight;
  if (gv === 'dark') return false;
  if (gv === 'light') return true;
  return skinLight;
}

function computeSkiaLineSweepX(tokens, lineStartX, sourceTimeMs) {
  let cursor = lineStartX;
  for (const tok of tokens) {
    if (sourceTimeMs < tok.startMs) return cursor;
    if (sourceTimeMs < tok.endMs) {
      const frac = Math.max(0, Math.min(1, (sourceTimeMs - tok.startMs) / Math.max(1, tok.endMs - tok.startMs)));
      return cursor + tok.width * frac;
    }
    cursor += tok.width;
  }
  return cursor;
}

/**
 * Draws cinema-grade / editorial / broadcast captions on Skia canvas with 1:1 parity
 * to packages/scene-runtime/stage.js + stage.css (rock-steady phrase-calm default,
 * adaptive single-line-first layout, light/dark auto-adaptation, opt-in pixel-smooth sweep).
 */
export function drawSkiaCaptions(ctx, project, timeline, sourceTimeMs, state, width, height, { projectDir = null, configDir = null } = {}) {
  const cue = (project.tracks?.captions || []).find((item) => sourceTimeMs >= item.startMs && sourceTimeMs < item.endMs);
  if (!cue) return null;

  ensureSkiaFonts({ projectDir, configDir });
  const style = timeline?.director?.captionStyle || {};
  const template = style.template || 'cinema-subtitle';
  const syncMode = style.syncMode || 'phrase-calm';
  const lightGround = resolveSkiaLightGround(style, project, state);
  const isEditorial = template === 'editorial-serif' || template === 'editorial-kai';
  const isBold = template === 'broadcast-bold' || template === 'kinetic-pop';
  const isFrameless = template === 'cinema-subtitle' || isBold || template === 'minimal-outline';

  const refWidth = Math.min(width, height * (16 / 9));
  const fontSize = Math.max(15, (Number(style.fontSize) || 44) * (refWidth / 1920));
  const fontFamily = style.fontFamily || (
    template === 'editorial-kai'
      ? "'LXGW WenKai', 'STKaiti', 'KaiTi', 'Kaiti SC', 'Noto Serif SC', serif"
      : isBold
        ? "'HYZhongHeiTi', 'Noto Sans SC', 'Inter', sans-serif"
        : "'STZhongsong', 'Source Han Serif SC', 'Noto Serif SC', 'Songti SC', Georgia, serif"
  );
  const baseWeight = Number(style.fontWeight) || (isBold ? 800 : isEditorial ? 500 : 600);
  const emphasisWeight = Math.min(900, Math.max(700, baseWeight + 200));
  const accent = style.accentColor || (lightGround ? '#B44728' : '#F5B841');
  const baseInk = lightGround ? (isEditorial ? '#1C211D' : isBold ? '#141922' : '#1A1E24') : '#FAF7F0';
  const position = style.position || 'bottom-center';
  const autoAvoid = style.autoAvoidTarget !== false;

  const inP = smooth((sourceTimeMs - cue.startMs) / 180);
  const outP = smooth((cue.endMs - sourceTimeMs) / 150);
  const cueAlpha = inP * outP;
  if (cueAlpha <= 0.005) return null;

  const slideY = (1 - inP) * 3 * (refWidth / 1920);
  const maxBoxWidth = width * 0.90;
  const padX = isFrameless ? fontSize * 0.42 : fontSize * 0.86;
  const padY = isFrameless ? fontSize * 0.18 : fontSize * 0.36;
  const lineHeight = fontSize * 1.42;
  const radius = isEditorial ? fontSize * 0.24 : fontSize * 0.56;

  const words = Array.isArray(cue.words) && cue.words.length
    ? cue.words
    : [{ word: String(cue.text || ''), startMs: cue.startMs, endMs: cue.endMs, emphasis: false }];

  ctx.save();
  ctx.font = `${baseWeight} ${fontSize}px ${fontFamily}`;

  // Use shared single-line-first adaptive layout, wrapping only if still exceeding max canvas content width
  const maxContentW = Math.max(fontSize * 4, maxBoxWidth - padX * 2);
  const speakerPrefix = style.showSpeakerLabel && (cue.speakerName || cue.speaker)
    ? `${cue.speakerName || cue.speaker}：`
    : '';
  const formattedLines = formatCaptionLines(words, {
    aspectRatio: project?.canvas?.aspectRatio,
    width,
    height,
    maxUnits: style.lineBudget,
    stripTrailingPunct: true,
  });
  if (speakerPrefix && formattedLines.length) {
    formattedLines[0] = [
      { word: speakerPrefix, displayWord: speakerPrefix, renderedText: speakerPrefix, startMs: cue.startMs, endMs: cue.startMs, emphasis: false, isSpeakerLabel: true },
      ...formattedLines[0],
    ];
  }

  const lines = [];
  for (const group of formattedLines) {
    let currentLine = [];
    let currentW = 0;
    for (const word of group) {
      const rawText = word.renderedText;
      ctx.font = `${word.emphasis ? emphasisWeight : baseWeight} ${fontSize}px ${fontFamily}`;
      const rawW = ctx.measureText(rawText).width;
      if (currentLine.length && currentW + rawW > maxContentW) {
        lines.push({ tokens: currentLine, width: currentW });
        currentLine = [];
        currentW = 0;
      }
      const cleanText = !currentLine.length ? rawText.replace(/^\s+/, '') : rawText;
      const widthAdj = cleanText === rawText ? rawW : ctx.measureText(cleanText).width;
      currentLine.push({ ...word, text: cleanText, width: widthAdj });
      currentW += widthAdj;
    }
    if (currentLine.length) lines.push({ tokens: currentLine, width: currentW });
  }

  const translationText = template === 'dual-lang' && cue.translation ? String(cue.translation) : '';
  const transFontSize = fontSize * 0.64;
  let transWidth = 0;
  if (translationText) {
    ctx.font = `500 ${transFontSize}px ${fontFamily}`;
    transWidth = Math.min(maxContentW, ctx.measureText(translationText).width);
  }

  const contentW = Math.max(...lines.map((l) => l.width), transWidth, fontSize * 2);
  const boxW = Math.min(maxBoxWidth, contentW + padX * 2);
  const transExtraH = translationText ? transFontSize * 1.35 + fontSize * 0.32 : 0;
  const boxH = lines.length * lineHeight + padY * 2 + transExtraH;

  const showTop = position.startsWith('top') || (autoAvoid && (state?.targetRectStage?.y || 0) > 0.68);
  const boxX = (width - boxW) / 2;
  const boxY = (showTop ? height * 0.062 : height * 0.94 - boxH) + slideY;

  ctx.globalAlpha = cueAlpha;

  if (!isFrameless) {
    ctx.save();
    ctx.shadowColor = lightGround ? 'rgba(30, 26, 20, 0.14)' : 'rgba(0, 0, 0, 0.34)';
    ctx.shadowBlur = (isEditorial ? 24 : 28) * (refWidth / 1920);
    ctx.shadowOffsetY = 9 * (refWidth / 1920);
    if (isEditorial) {
      ctx.fillStyle = lightGround ? 'rgba(251, 248, 240, 0.90)' : 'rgba(13, 17, 25, 0.82)';
    } else {
      ctx.fillStyle = lightGround ? 'rgba(255, 255, 255, 0.86)' : 'rgba(14, 20, 34, 0.74)';
    }
    drawRoundedRectPath(ctx, boxX, boxY, boxW, boxH, radius);
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.shadowOffsetY = 0;
    ctx.strokeStyle = lightGround ? 'rgba(28, 33, 29, 0.14)' : 'rgba(255, 255, 255, 0.15)';
    ctx.lineWidth = Math.max(1, refWidth / 1920);
    ctx.stroke();

    // Editorial bookmark left accent stripe
    if (isEditorial) {
      ctx.fillStyle = accent;
      ctx.fillRect(boxX, boxY + radius * 0.35, Math.max(2.5, 3 * (refWidth / 1920)), Math.max(4, boxH - radius * 0.7));
    }
    ctx.restore();
  }

  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  ctx.miterLimit = 2;

  let activeWord = null;
  const strokeWidth = isBold ? fontSize * 0.13 : isFrameless ? fontSize * 0.075 : 0;
  const strokeColor = lightGround
    ? (isBold ? 'rgba(252, 249, 242, 0.96)' : 'rgba(250, 246, 238, 0.94)')
    : (isBold ? 'rgba(8, 12, 22, 0.94)' : 'rgba(8, 12, 20, 0.88)');

  for (let lineIdx = 0; lineIdx < lines.length; lineIdx += 1) {
    const line = lines[lineIdx];
    const lineStartX = boxX + (boxW - line.width) / 2;
    const centerY = boxY + padY + lineHeight * (lineIdx + 0.5);
    for (const tok of line.tokens) {
      if (sourceTimeMs >= tok.startMs && sourceTimeMs < tok.endMs) activeWord = tok.word;
    }

    if (syncMode === 'smooth-sweep') {
      // Continuous pixel-smooth gradient glide across the entire line (ZERO 2-char stuttering!)
      const lineText = line.tokens.map((t) => t.text).join('');
      const sweepX = computeSkiaLineSweepX(line.tokens, lineStartX, sourceTimeMs);
      const frac = Math.max(0, Math.min(1, (sweepX - lineStartX) / Math.max(1, line.width)));
      const feather = Math.min(1, frac + 0.07);
      const dimInk = lightGround ? 'rgba(26, 30, 36, 0.48)' : 'rgba(250, 247, 240, 0.52)';
      const grad = ctx.createLinearGradient(lineStartX, 0, lineStartX + Math.max(1, line.width), 0);
      grad.addColorStop(0, baseInk);
      grad.addColorStop(frac, accent);
      grad.addColorStop(feather, dimInk);
      grad.addColorStop(1, dimInk);

      ctx.save();
      ctx.font = `${baseWeight} ${fontSize}px ${fontFamily}`;
      if (isFrameless) {
        ctx.shadowColor = lightGround ? 'rgba(250, 246, 238, 0.92)' : 'rgba(4, 7, 15, 0.84)';
        ctx.shadowBlur = Math.max(4, (isBold ? 16 : 13) * (refWidth / 1920));
        ctx.shadowOffsetY = Math.max(1, (isBold ? 4 : 3) * (refWidth / 1920));
        ctx.strokeStyle = strokeColor;
        ctx.lineWidth = Math.max(1.5, strokeWidth);
        ctx.strokeText(lineText, lineStartX, centerY);
        ctx.shadowBlur = 0;
        ctx.shadowOffsetY = 0;
      }
      ctx.fillStyle = grad;
      ctx.fillText(lineText, lineStartX, centerY);
      ctx.restore();
      continue;
    }

    // Default `phrase-calm` & `off`: rock-steady cinema typography, ZERO per-word jumping or flicker!
    let cursorX = lineStartX;
    for (const token of line.tokens) {
      ctx.save();
      ctx.font = `${token.emphasis ? emphasisWeight : baseWeight} ${fontSize}px ${fontFamily}`;
      if (isFrameless) {
        ctx.shadowColor = lightGround ? 'rgba(250, 246, 238, 0.92)' : 'rgba(4, 7, 15, 0.84)';
        ctx.shadowBlur = Math.max(4, (isBold ? 16 : 13) * (refWidth / 1920));
        ctx.shadowOffsetY = Math.max(1, (isBold ? 4 : 3) * (refWidth / 1920));
        ctx.strokeStyle = strokeColor;
        ctx.lineWidth = Math.max(1.5, strokeWidth);
        ctx.strokeText(token.text, cursorX, centerY);
        ctx.shadowBlur = 0;
        ctx.shadowOffsetY = 0;
      } else if (!lightGround) {
        ctx.shadowColor = 'rgba(0, 0, 0, 0.36)';
        ctx.shadowBlur = Math.max(2, 5 * (refWidth / 1920));
        ctx.shadowOffsetY = Math.max(1, refWidth / 1920);
      }

      ctx.fillStyle = (token.emphasis || token.isSpeakerLabel) ? accent : baseInk;
      ctx.fillText(token.text, cursorX, centerY);

      if (token.emphasis && !token.isSpeakerLabel) {
        const ulY = centerY + fontSize * 0.54;
        ctx.shadowBlur = 0;
        ctx.shadowOffsetY = 0;
        ctx.strokeStyle = accent;
        ctx.lineWidth = Math.max(1.6, fontSize * 0.065);
        ctx.beginPath();
        ctx.moveTo(cursorX + (token.text.startsWith(' ') ? fontSize * 0.22 : 0), ulY);
        ctx.lineTo(cursorX + token.width, ulY);
        ctx.stroke();
      }
      ctx.restore();
      cursorX += token.width;
    }
  }

  if (translationText) {
    ctx.save();
    ctx.font = `500 ${transFontSize}px ${fontFamily}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = lightGround ? 'rgba(26, 30, 36, 0.78)' : 'rgba(250, 247, 240, 0.82)';
    const transY = boxY + padY + lines.length * lineHeight + fontSize * 0.32 + transFontSize * 0.5;
    ctx.fillText(translationText, width / 2, transY, maxContentW);
    ctx.restore();
  }

  ctx.restore();
  return activeWord;
}
