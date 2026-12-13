import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join, relative, resolve } from 'node:path';
import { prepareExportFrames } from '../../core/export-safety.js';
import { buildTimeline } from '../../core/motion-engine.js';
import { exportInteractiveHtml } from '../../core/html-exporter.js';
import { buildMarkdownBlogPackage, buildRichBlogHtml } from '../../core/blog-exporter.js';
import { zipParts } from '../../core/zip.js';
import { atomicWrite, readProject, readProjectFrames, resolveProjectAsset, writeAsset } from '../workspace.mjs';
import { renderRedactedFrame } from '../raster.mjs';
import { composeCover } from '../cover-engine/index.mjs';
import { renderVideo } from './stage-composer.mjs';
import { runMediaCommand } from './media.mjs';

export async function articlePackage(projectPath) {
  const info = readProject(projectPath), safe = await prepareExportFrames(info.project, readProjectFrames(info), { renderFrame: renderRedactedFrame });
  for (const step of safe.session.steps) {
    const block = info.project.script.blocks.find((block) => block.sceneId === step.id);
    if (block?.text) step.note = block.text;
  }
  const markdown = buildMarkdownBlogPackage(safe.session, { frames: safe.frames, lang: 'zh' });
  const richHtml = buildRichBlogHtml(safe.session, safe.frames, { lang: 'zh' });
  return { ...markdown, richHtml, frames: safe.frames, project: safe.session };
}
export async function exportHtml(projectPath) {
  const info = readProject(projectPath), safe = await prepareExportFrames(info.project, readProjectFrames(info), { renderFrame: renderRedactedFrame });
  return { src: writeAsset(info.projectDir, 'exports', Buffer.from(exportInteractiveHtml(safe.session, { frames: safe.frames })), 'html', 'interactive') };
}
export async function exportArticle(projectPath) {
  const { projectDir } = readProject(projectPath), article = await articlePackage(projectPath), entries = [{ name: article.filename, data: article.markdown }, { name: 'article.html', data: article.richHtml }];
  for (const asset of article.assets) {
    const url = article.frames[asset.stepId]; if (url) entries.push({ name: `assets/${asset.filename}`, data: Buffer.from(url.split(',')[1], 'base64') });
  }
  return { src: writeAsset(projectDir, 'exports', Buffer.concat(zipParts(entries).map((part) => Buffer.from(part))), 'zip', 'article') };
}
export async function exportGif(projectPath, options = {}) {
  const { projectDir } = readProject(projectPath), video = await renderVideo(projectPath, { ...options, width: options.width || 960, fps: 30, audio: false });
  const src = `exports/demo_${randomUUID().slice(0, 8)}.gif`, outputPath = resolveProjectAsset(projectDir, src);
  await runMediaCommand('ffmpeg', ['-v', 'error', '-y', '-i', video.outputPath, '-filter_complex', 'fps=15,scale=720:-2:flags=lanczos,split[s0][s1];[s0]palettegen[p];[s1][p]paletteuse=dither=bayer', '-loop', '0', outputPath], options);
  return { src, outputPath, durationMs: video.durationMs };
}
export async function exportDelivery(projectPath, options = {}) {
  const { projectDir } = readProject(projectPath), video = await renderVideo(projectPath, options), html = await exportHtml(projectPath), article = await exportArticle(projectPath);
  const cover = await composeCover(projectPath, { ...options, aspectRatios: ['16:9', '3:4', '9:16'], templates: [options.template || 'keynote-hero-float'] });
  const entries = [{ name: 'video.mp4', data: readFileSync(video.outputPath) }, { name: 'interactive.html', data: readFileSync(resolveProjectAsset(projectDir, html.src)) }, { name: 'article.zip', data: readFileSync(resolveProjectAsset(projectDir, article.src)) },
    ...cover.candidates.map((candidate) => ({ name: `cover-${candidate.aspectRatio.replace(':', '-')}.png`, data: readFileSync(resolveProjectAsset(projectDir, candidate.src)) }))];
  const src = writeAsset(projectDir, 'exports', Buffer.concat(zipParts(entries).map((part) => Buffer.from(part))), 'zip', 'delivery');
  return { src, assets: [relative(projectDir, video.outputPath).replaceAll('\\', '/'), html.src, article.src, ...cover.candidates.map((item) => item.src)], coverRef: cover.coverRef };
}

function formatSrtTime(ms) {
  const safe = Math.max(0, Math.round(Number(ms) || 0));
  const h = Math.floor(safe / 3600000);
  const m = Math.floor((safe % 3600000) / 60000);
  const s = Math.floor((safe % 60000) / 1000);
  const rem = safe % 1000;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(rem).padStart(3, '0')}`;
}

function formatChapterStamp(ms) {
  const sec = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  return h > 0
    ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
    : `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

/**
 * Exports publish-ready sidecar metadata alongside the delivered video:
 * `captions.srt`, `chapters.txt`, and `publish.md` (title, thesis, takeaway, chapters, sources).
 */
export async function exportPublishPack(projectPath, { videoPath = null, outputDir = null } = {}) {
  const { project, projectDir } = readProject(projectPath);
  const timeline = buildTimeline(project);
  const targetDir = outputDir ? resolve(outputDir) : resolveProjectAsset(projectDir, 'exports/publish-pack');
  mkdirSync(targetDir, { recursive: true });

  const captions = [...(project.tracks?.captions || [])]
    .filter((c) => c && Number.isFinite(Number(c.startMs)) && Number.isFinite(Number(c.endMs)))
    .sort((a, b) => a.startMs - b.startMs);

  const srtBlocks = captions.map((cue, idx) => {
    const end = Math.max(cue.startMs + 200, cue.endMs);
    const lines = [String(idx + 1), `${formatSrtTime(cue.startMs)} --> ${formatSrtTime(end)}`, String(cue.text || '').trim()];
    if (cue.translation) lines.push(String(cue.translation).trim());
    return lines.join('\n');
  });
  const srtPath = join(targetDir, 'captions.srt');
  atomicWrite(srtPath, Buffer.from(`${srtBlocks.join('\n\n')}${srtBlocks.length ? '\n' : ''}`, 'utf8'));

  const chapters = [];
  const seenBlocks = new Set();
  for (const scene of timeline.scenes || []) {
    const rawScene = (project.tracks?.visual || []).find((s) => s.id === scene.id) || {};
    const linkedBlock = (project.script?.blocks || []).find((b) => b.sceneId === scene.id || (rawScene.blockId && b.id === rawScene.blockId));
    const title = String(linkedBlock?.question || rawScene.label || scene.id || 'Chapter').trim();
    const key = `${Math.floor((scene.startMs || 0) / 1000)}:${title}`;
    if (seenBlocks.has(key)) continue;
    seenBlocks.add(key);
    chapters.push({
      stamp: formatChapterStamp(scene.startMs),
      startMs: scene.startMs,
      title: title.replace(/\r?\n/g, ' '),
    });
  }
  const chaptersPath = join(targetDir, 'chapters.txt');
  atomicWrite(chaptersPath, Buffer.from(`${chapters.map((c) => `${c.stamp} ${c.title}`).join('\n')}${chapters.length ? '\n' : ''}`, 'utf8'));

  const brief = project.brief || {};
  const sourceSet = new Set();
  const addFactItem = (item) => {
    if (!item || typeof item !== 'object') return;
    if (item.source) sourceSet.add(String(item.source));
    if (item.url) sourceSet.add(String(item.url));
    if (Array.isArray(item.sources)) {
      for (const s of item.sources) {
        if (s?.url) sourceSet.add(String(s.url));
        else if (s?.publisher || s?.title) sourceSet.add(String(s.publisher || s.title));
      }
    }
  };
  for (const f of (Array.isArray(project.facts?.items) ? project.facts.items : Array.isArray(project.facts) ? project.facts : [])) addFactItem(f);
  for (const f of (Array.isArray(brief.facts) ? brief.facts : [])) addFactItem(f);
  const factsPath = resolveProjectAsset(projectDir, 'production/facts.json');
  if (existsSync(factsPath)) {
    try {
      const ledger = JSON.parse(readFileSync(factsPath, 'utf8'));
      for (const f of (Array.isArray(ledger?.facts) ? ledger.facts : [])) addFactItem(f);
    } catch {}
  }
  const sources = [...sourceSet].filter(Boolean);
  const summaryLines = [
    `# ${project.title || brief.topic || 'ClickVideo Publish Pack'}`,
    '',
    brief.thesis ? `**One-Sentence Thesis:** ${brief.thesis}` : null,
    brief.endingTakeaway ? `**Closing Takeaway:** ${brief.endingTakeaway}` : null,
    brief.coreMetaphor ? `**Core Metaphor:** ${brief.coreMetaphor}` : null,
    videoPath ? `**Video File:** \`${relative(projectDir, resolve(videoPath)).replaceAll('\\', '/')}\`` : null,
    '',
    '## Chapters',
    ...chapters.map((c) => `- ${c.stamp} ${c.title}`),
    '',
    ...(sources.length ? ['## Fact Sources', ...sources.map((s) => `- ${s}`), ''] : []),
  ].filter((line) => line !== null);

  const mdPath = join(targetDir, 'publish.md');
  atomicWrite(mdPath, Buffer.from(summaryLines.join('\n'), 'utf8'));

  const relPack = relative(projectDir, targetDir).replaceAll('\\', '/');
  return {
    outputDir: targetDir,
    src: relPack,
    srtPath,
    chaptersPath,
    mdPath,
    captionCount: captions.length,
    chapterCount: chapters.length,
  };
}
