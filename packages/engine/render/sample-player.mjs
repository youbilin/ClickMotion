/**
 * ClickVideo v11 Portable HTML Sample Player Exporter.
 *
 * Packages a self-contained static preview directory (`index.html`, `stage.html`,
 * interactive scrubber, `?t=seconds` freeze-frame deep links, speed control,
 * and synced sample audio) with ZERO absolute OS paths so creators can inspect
 * pacing, motion, and styling in seconds before spending GPU time on a full MP4.
 */

import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createProject } from '../../core/model.js';
import { buildTimeline } from '../../core/motion-engine.js';
import { prepareExportFrames } from '../../core/export-safety.js';
import { redactMetadata } from '../../core/privacy-metadata.js';
import { renderProjectWithCards } from '../../core/render-project.js';
import { readProject, readProjectFrames, resolveProjectAsset } from '../workspace.mjs';
import { resolveProjectStyle, resolveStyleSkill } from '../style-resolver.mjs';
import { renderRedactedFrame } from '../raster.mjs';
import { SKILLS_ROOT } from '../scenes.mjs';
import { buildCustomFontsCss, listCustomFonts, resolveCustomFontFile } from '../fonts-library.mjs';
import { sceneDocument } from './asset-host.mjs';
import { mixProjectAudio } from './audio-mixer.mjs';
import { defaultFfmpegBinary, runMediaCommand } from './media.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const RUNTIME_DIR = join(ROOT, 'packages', 'scene-runtime');
const CORE_DIR = join(ROOT, 'packages', 'core');

function copySafe(src, dest) {
  if (!existsSync(src)) return false;
  mkdirSync(dirname(dest), { recursive: true });
  cpSync(src, dest, { recursive: true, force: true });
  return true;
}

function collectReferencedAssetPaths(project) {
  const rels = new Set();
  for (const cap of project.captures || []) {
    if (cap.src) rels.add(cap.src);
    if (cap.afterSrc) rels.add(cap.afterSrc);
    if (cap.clipSrc) rels.add(cap.clipSrc);
    for (const crop of Object.values(cap.crops || {})) {
      if (crop?.src) rels.add(crop.src);
    }
    for (const it of cap.interactions || []) {
      if (it?.beforeSrc) rels.add(it.beforeSrc);
      if (it?.afterSrc) rels.add(it.afterSrc);
    }
  }
  for (const sc of project.tracks?.visual || []) {
    if (sc.type === 'video-clip' && sc.src) rels.add(sc.src);
    if (sc.assetsBase) rels.add(String(sc.assetsBase).replace(/\/+$/, ''));
  }
  return [...rels];
}

function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function buildStageHtml() {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <link rel="stylesheet" href="./runtime/dist/fonts.css" />
  <link rel="stylesheet" href="./custom-fonts.css" />
  <link rel="stylesheet" href="./runtime/stage.css" />
</head>
<body>
  <div id="visual"><canvas id="capture"></canvas><video id="clip" muted playsinline></video></div>
  <canvas id="webcam"></canvas>
  <div id="captions"></div>
  <script type="module" src="./runtime/stage.js"></script>
  <script type="module">
    function waitStageReady() {
      return new Promise((resolve) => {
        if (window.__CV_STAGE__) return resolve(window.__CV_STAGE__);
        const timer = setInterval(() => {
          if (window.__CV_STAGE__) {
            clearInterval(timer);
            resolve(window.__CV_STAGE__);
          }
        }, 16);
      });
    }

    async function boot() {
      const stage = await waitStageReady();
      const res = await fetch('./project-bundle.json', { cache: 'no-store' });
      const bundle = await res.json();
      const base = new URL('./', location.href).href;
      await stage.init({
        project: bundle.project,
        frames: bundle.frames,
        baseUrl: base,
        width: bundle.width,
        height: bundle.height,
        runtimeMeta: bundle.runtimeMeta,
      });

      let queue = Promise.resolve();
      const seekTo = (ms) => {
        const clamped = Math.max(0, Math.min(Math.max(0, bundle.sampleLimitMs - 1), Number(ms) || 0));
        queue = queue.then(async () => {
          await stage.prepare(clamped);
          const frameIdx = Math.round((clamped / 1000) * (bundle.project?.canvas?.fps || 30));
          await stage.seek(clamped, frameIdx, 0, true, false);
        });
        return queue;
      };

      window.addEventListener('message', async (event) => {
        if (event.data?.type !== 'cv-player-seek') return;
        await seekTo(event.data.timeMs);
        event.source?.postMessage({ type: 'cv-player-seeked', timeMs: event.data.timeMs, seq: event.data.seq }, '*');
      });

      const qTime = Number(new URLSearchParams(location.search).get('t'));
      const initMs = Number.isFinite(qTime) && qTime >= 0 ? qTime * 1000 : 0;
      await seekTo(initMs);
      window.__CV_SAMPLE_READY__ = true;
      window.parent?.postMessage({ type: 'cv-stage-ready', durationMs: bundle.sampleLimitMs, totalDurationMs: bundle.durationMs }, '*');
    }
    boot().catch((err) => {
      document.body.innerHTML = '<pre style="color:#fca5a5;padding:20px">' + String(err?.stack || err) + '</pre>';
    });
  </script>
</body>
</html>
`;
}

function buildPlayerHtml({ title, sampleLimitMs, fullDurationMs, hasAudio, chapters, width, height }) {
  const chapJson = JSON.stringify(chapters || []);
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(title)} — ClickVideo V11 Interactive Sample</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { background: #101413; color: #F4F0E6; font-family: system-ui, -apple-system, sans-serif; min-height: 100vh; display: flex; flex-direction: column; }
    header { padding: 12px 24px; display: flex; align-items: center; justify-content: space-between; border-bottom: 1px solid rgba(255,255,255,0.08); background: #151B18; }
    .badge { font-size: 12px; font-weight: 700; letter-spacing: 0.08em; padding: 4px 10px; border-radius: 999px; background: #1E5649; color: #FBF9F2; }
    .meta { font-size: 13px; color: #A6B0A8; }
    main { flex: 1; display: flex; align-items: center; justify-content: center; padding: 16px 24px; }
    .viewport-shell { position: relative; width: 100%; max-width: 1120px; aspect-ratio: ${width} / ${height}; border-radius: 12px; overflow: hidden; box-shadow: 0 24px 60px rgba(0,0,0,0.45); border: 1px solid rgba(255,255,255,0.1); background: #090d16; }
    iframe { width: 100%; height: 100%; border: 0; display: block; }
    footer { padding: 14px 24px 18px; background: #151B18; border-top: 1px solid rgba(255,255,255,0.08); display: flex; flex-direction: column; gap: 10px; max-width: 1168px; width: 100%; margin: 0 auto; }
    .controls { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
    button { background: #232D29; color: #F4F0E6; border: 1px solid rgba(255,255,255,0.14); padding: 7px 14px; border-radius: 8px; cursor: pointer; font-weight: 600; font-size: 13px; }
    button.primary { background: #1E5649; border-color: #2D7C6A; }
    button:hover { filter: brightness(1.1); }
    .scrubber-wrap { flex: 1; display: flex; flex-direction: column; gap: 4px; min-width: 240px; }
    input[type=range] { width: 100%; accent-color: #E8C568; cursor: pointer; }
    .chapters { display: flex; gap: 8px; flex-wrap: wrap; }
    .chap-btn { font-size: 12px; padding: 4px 10px; border-radius: 999px; background: rgba(255,255,255,0.06); border: 1px solid rgba(255,255,255,0.1); color: #CBD5CD; }
    .chap-btn.active { background: #E8C568; color: #151B18; border-color: #E8C568; }
    .mono { font-family: ui-monospace, monospace; font-size: 13px; color: #E8C568; min-width: 112px; }
  </style>
</head>
<body>
  <header>
    <div style="display:flex;align-items:center;gap:12px">
      <span class="badge">V11 HTML 样片预览</span>
      <strong>${escapeHtml(title)}</strong>
    </div>
    <span class="meta">样片范围 ${(sampleLimitMs / 1000).toFixed(1)}s / 全片 ${(fullDurationMs / 1000).toFixed(1)}s · 空格播放/暂停 · 传参 <code>?t=秒数</code> 冻结单帧</span>
  </header>
  <main>
    <div class="viewport-shell">
      <iframe id="stageFrame" src="./stage.html"></iframe>
    </div>
  </main>
  <footer>
    <div class="controls">
      <button id="playBtn" class="primary">▶ 播放 (Space)</button>
      <div class="scrubber-wrap">
        <input id="scrub" type="range" min="0" max="${sampleLimitMs}" step="33" value="0" />
      </div>
      <span id="timeLbl" class="mono">00.0s / ${(sampleLimitMs / 1000).toFixed(1)}s</span>
      <button id="speedBtn">1.0x</button>
      ${hasAudio ? '<button id="muteBtn">🔊 声音开 (M)</button>' : ''}
    </div>
    <div id="chapters" class="chapters"></div>
  </footer>
  ${hasAudio ? '<audio id="bgmAudio" src="./audio/sample.wav" preload="auto"></audio>' : ''}
  <script type="module">
    const LIMIT_MS = ${sampleLimitMs};
    const CHAPTERS = ${chapJson};
    const frame = document.getElementById('stageFrame');
    const playBtn = document.getElementById('playBtn');
    const scrub = document.getElementById('scrub');
    const timeLbl = document.getElementById('timeLbl');
    const speedBtn = document.getElementById('speedBtn');
    const muteBtn = document.getElementById('muteBtn');
    const chaptersEl = document.getElementById('chapters');
    const audio = document.getElementById('bgmAudio');

    let playing = false;
    let curMs = 0;
    let speed = 1;
    let muted = false;
    let lastTs = 0;
    let seekSeq = 0;

    function fmt(ms) { return (ms / 1000).toFixed(1).padStart(4, '0') + 's'; }
    function updateUi() {
      scrub.value = String(Math.round(curMs));
      timeLbl.textContent = fmt(curMs) + ' / ' + (LIMIT_MS / 1000).toFixed(1) + 's';
      for (const btn of chaptersEl.querySelectorAll('.chap-btn')) {
        const s = Number(btn.dataset.startMs);
        const e = Number(btn.dataset.endMs);
        btn.classList.toggle('active', curMs >= s && curMs < e);
      }
    }

    function sendSeek(ms) {
      curMs = Math.max(0, Math.min(LIMIT_MS - 1, ms));
      updateUi();
      frame.contentWindow?.postMessage({ type: 'cv-player-seek', timeMs: curMs, seq: ++seekSeq }, '*');
    }

    CHAPTERS.forEach((ch) => {
      const b = document.createElement('button');
      b.className = 'chap-btn';
      b.textContent = ch.label + ' (' + (ch.startMs / 1000).toFixed(1) + 's)';
      b.dataset.startMs = String(ch.startMs);
      b.dataset.endMs = String(ch.endMs);
      b.onclick = () => {
        if (audio) audio.currentTime = ch.startMs / 1000;
        sendSeek(ch.startMs);
      };
      chaptersEl.appendChild(b);
    });

    function tick(now) {
      if (!playing) return;
      const dt = lastTs ? (now - lastTs) * speed : 16;
      lastTs = now;
      curMs += dt;
      if (curMs >= LIMIT_MS) {
        curMs = LIMIT_MS - 1;
        setPlaying(false);
      } else {
        sendSeek(curMs);
        requestAnimationFrame(tick);
      }
    }

    function setPlaying(next) {
      playing = Boolean(next);
      playBtn.textContent = playing ? '⏸ 暂停 (Space)' : '▶ 播放 (Space)';
      if (audio) {
        audio.playbackRate = speed;
        audio.muted = muted;
        if (playing) {
          audio.currentTime = curMs / 1000;
          audio.play().catch(() => {});
        } else {
          audio.pause();
        }
      }
      if (playing) {
        lastTs = 0;
        requestAnimationFrame(tick);
      }
    }

    playBtn.onclick = () => {
      if (curMs >= LIMIT_MS - 40) curMs = 0;
      setPlaying(!playing);
    };
    scrub.oninput = () => {
      if (audio) audio.currentTime = Number(scrub.value) / 1000;
      sendSeek(Number(scrub.value));
    };
    speedBtn.onclick = () => {
      speed = speed === 1 ? 1.5 : speed === 1.5 ? 0.5 : 1;
      speedBtn.textContent = speed.toFixed(1) + 'x';
      if (audio) audio.playbackRate = speed;
    };
    if (muteBtn) {
      muteBtn.onclick = () => {
        muted = !muted;
        muteBtn.textContent = muted ? '🔇 已静音 (M)' : '🔊 声音开 (M)';
        if (audio) audio.muted = muted;
      };
    }
    window.addEventListener('keydown', (e) => {
      if (e.code === 'Space') { e.preventDefault(); playBtn.click(); }
      if (e.key === 'm' || e.key === 'M') muteBtn?.click();
    });

    const qTime = Number(new URLSearchParams(location.search).get('t'));
    window.addEventListener('message', (e) => {
      if (e.data?.type === 'cv-stage-ready') {
        const startMs = Number.isFinite(qTime) && qTime >= 0 ? Math.min(LIMIT_MS - 1, qTime * 1000) : 0;
        sendSeek(startMs);
        window.__CV_PLAYER_READY__ = true;
      }
    });
  </script>
</body>
</html>
`;
}

/**
 * Exports a portable self-contained interactive HTML sample player (~20s by default)
 * with zero OS absolute paths for instant previewing and frame inspection (`?t=seconds`).
 */
export async function exportStageSamplePlayer(projectPath, {
  durationLimitMs = 20000,
  outputDir = null,
  title = null,
  configDir = null,
  includeAudio = true,
  signal,
} = {}) {
  const original = typeof projectPath === 'string' ? readProject(projectPath) : projectPath;
  const project = renderProjectWithCards(original.project);
  const timeline = buildTimeline(project);
  const fullDurationMs = Math.max(1000, Math.round(timeline.totalMs));
  const sampleLimitMs = Math.max(1000, Math.min(fullDurationMs, Math.round(Number(durationLimitMs) || 20000)));
  const safe = await prepareExportFrames(project, readProjectFrames(original), {
    renderFrame: renderRedactedFrame,
    transformAll: true,
    checkCancelled: () => { if (signal?.aborted) throw new Error('Cancelled.'); },
  });

  const outDir = resolve(outputDir || resolveProjectAsset(original.projectDir, 'exports/sample-player'));
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });

  // 1. Copy shared runtime & core ESM modules (self-contained)
  copySafe(RUNTIME_DIR, join(outDir, 'runtime'));
  copySafe(CORE_DIR, join(outDir, 'core'));
  copySafe(join(SKILLS_ROOT, 'scenes.css'), join(outDir, 'skills', 'scenes.css'));
  copySafe(join(SKILLS_ROOT, 'web-preset-shared.js'), join(outDir, 'skills', 'web-preset-shared.js'));

  // 2. Copy all styles referenced by project or individual scenes
  const styleIds = new Set([project.canvas?.theme || 'obsidian-glass']);
  for (const sc of safe.session.tracks?.visual || []) {
    if (sc.theme) styleIds.add(sc.theme);
  }
  for (const sid of styleIds) {
    let styleInfo;
    try { styleInfo = resolveStyleSkill(sid, { configDir }); } catch { styleInfo = resolveStyleSkill('obsidian-glass', { configDir }); }
    const destStyle = join(outDir, 'style', sid);
    mkdirSync(destStyle, { recursive: true });
    writeFileSync(join(destStyle, 'tokens.css'), styleInfo.tokensFile ? readFileSync(styleInfo.tokensFile, 'utf8') : '', 'utf8');
    writeFileSync(join(destStyle, 'backdrop.js'), styleInfo.backdropFile ? readFileSync(styleInfo.backdropFile, 'utf8') : 'export function drawBackdrop(){}\n', 'utf8');
    copySafe(join(styleInfo.dir, 'assets'), join(destStyle, 'assets'));
  }

  // 3. Copy custom fonts cleanly relative to sample player root
  const customFonts = listCustomFonts({ projectDir: original.projectDir, configDir });
  writeFileSync(join(outDir, 'custom-fonts.css'), buildCustomFontsCss(customFonts, './'), 'utf8');
  for (const font of customFonts) {
    try {
      const resolved = resolveCustomFontFile(font.sourceKind || 'user', font.fileName, { projectDir: original.projectDir, configDir });
      copySafe(resolved.filePath, join(outDir, 'custom-fonts', font.sourceKind || 'user', font.fileName));
    } catch {}
  }

  // 4. Copy project media & capture assets referenced by the sample
  for (const rel of collectReferencedAssetPaths(safe.session)) {
    try {
      const abs = resolveProjectAsset(original.projectDir, rel);
      copySafe(abs, join(outDir, 'asset', rel));
    } catch {}
  }

  // 5. Render each code-scene HTML relative to `../` (never absolute paths)
  mkdirSync(join(outDir, 'scene'), { recursive: true });
  for (const sc of safe.session.tracks?.visual || []) {
    if (sc.type !== 'code-scene') continue;
    const file = sc.virtualSkill
      ? join(SKILLS_ROOT, 'scenes', sc.virtualSkill, 'index.html')
      : resolveProjectAsset(original.projectDir, sc.entry);
    const html = sceneDocument(readFileSync(file, 'utf8'), '../', { styleId: sc.theme || project.canvas?.theme || 'obsidian-glass' });
    writeFileSync(join(outDir, 'scene', `${sc.id}.html`), html, 'utf8');
  }

  // 6. Optional sample audio trim (voice + bgm mixed & sliced to sampleLimitMs)
  let hasAudio = false;
  if (includeAudio && (safe.session.tracks?.audio?.voiceovers?.length || safe.session.tracks?.audio?.bgm?.length || safe.session.tracks?.audio?.score?.enabled)) {
    try {
      const mix = await mixProjectAudio({ project: safe.session, projectDir: original.projectDir }, { durationMs: fullDurationMs, signal });
      if (mix?.outputPath && existsSync(mix.outputPath)) {
        const audioDest = join(outDir, 'audio', 'sample.wav');
        mkdirSync(dirname(audioDest), { recursive: true });
        await runMediaCommand(defaultFfmpegBinary(), [
          '-v', 'error', '-y', '-t', (sampleLimitMs / 1000).toFixed(3), '-i', mix.outputPath, audioDest,
        ], { signal, timeoutMs: 30000 });
        hasAudio = existsSync(audioDest);
      }
    } catch {}
  }

  // 7. Write portable bundle + stage.html + index.html
  const resolvedStyle = resolveProjectStyle(safe.session, { configDir });
  const width = Math.round(safe.session.canvas?.width || 1920);
  const height = Math.round(safe.session.canvas?.height || 1080);
  const bundle = redactMetadata({
    project: createProject(safe.session),
    frames: safe.frames,
    width,
    height,
    durationMs: fullDurationMs,
    sampleLimitMs,
    runtimeMeta: {
      style: resolvedStyle,
      renderTier: 'preview',
      staticSceneSuffix: '.html',
    },
  });
  writeFileSync(join(outDir, 'project-bundle.json'), JSON.stringify(bundle), 'utf8');
  writeFileSync(join(outDir, 'stage.html'), buildStageHtml(), 'utf8');

  const chapters = timeline.scenes
    .filter((s) => s.startMs < sampleLimitMs)
    .map((s, idx) => ({
      label: s.chapterTitle || s.props?.shotId || `Sc ${idx + 1}`,
      startMs: Math.round(s.startMs),
      endMs: Math.round(Math.min(sampleLimitMs, s.endMs)),
    }));
  const playerTitle = title || project.title || 'ClickVideo V11 Sample';
  writeFileSync(join(outDir, 'index.html'), buildPlayerHtml({
    title: playerTitle,
    sampleLimitMs,
    fullDurationMs,
    hasAudio,
    chapters,
    width,
    height,
  }), 'utf8');

  return {
    ok: true,
    outputDir: outDir,
    entryPath: join(outDir, 'index.html'),
    stagePath: join(outDir, 'stage.html'),
    durationMs: fullDurationMs,
    sampleLimitMs,
    hasAudio,
    chaptersCount: chapters.length,
  };
}
