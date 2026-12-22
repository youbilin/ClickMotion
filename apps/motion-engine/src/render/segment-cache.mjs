import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MOTION_ENGINE_ROOT } from './stage-host.mjs';
import { isGpuRenderEnabled } from './browser.mjs';
import { transitionDuration } from './carry-over.js';
import { grainOpacity, usesGrain } from './film-grain.js';
import { listMediaTracks, validateManifest } from '../../../../packages/cvcap/index.js';

let physicalCores;
export function physicalCpuCount() {
  if (physicalCores) return physicalCores;
  const run = (bin, args) => spawnSync(bin, args, {
    encoding: 'utf8', windowsHide: true, timeout: 3000,
  }).stdout?.trim();
  let count;
  if (process.platform === 'win32') {
    count = Number(run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      '(Get-CimInstance Win32_Processor | Measure-Object NumberOfCores -Sum).Sum']));
  } else if (process.platform === 'darwin') {
    count = Number(run('sysctl', ['-n', 'hw.physicalcpu']));
  } else {
    const rows = run('lscpu', ['-p=SOCKET,CORE'])?.split('\n') || [];
    count = new Set(rows.filter((line) => /^\d+,\d+$/.test(line))).size;
  }
  physicalCores = Math.min(count || 1, os.availableParallelism());
  return physicalCores;
}

export function frameRanges(timeline) {
  const { fps, segments, totalDurationMs } = timeline;
  const total = Math.ceil(totalDurationMs * fps / 1000);
  let start = 0;
  // Use the same rounded global clock as StageController.seek, even at fractional boundaries.
  return segments.map((segment, index) => {
    const end = index === segments.length - 1 ? total
      : Math.min(total, Math.ceil((segment.endMs - 0.5) * fps / 1000));
    const range = { index, start, end, segment };
    start = end;
    return range;
  }).filter(({ start, end }) => end > start);
}

function sha(data) {
  return createHash('sha256').update(data).digest('hex');
}

export async function fileHash(file, signal) {
  const hash = createHash('sha256');
  for await (const chunk of fs.createReadStream(file, { signal: signal ?? undefined })) hash.update(chunk);
  return hash.digest('hex');
}

function runtimeHash() {
  const files = ['package-lock.json', 'src/render/stage-runtime.js', 'src/render/stage-runtime.html', 'src/render/hw-encoder.mjs',
    'src/render/frame-driver.mjs', 'src/render/browser.mjs', 'src/render/carry-over.js', 'src/render/film-grain.js'];
  for (const dir of ['src/primitives', 'src/captions']) {
    for (const name of fs.readdirSync(path.join(MOTION_ENGINE_ROOT, dir)).sort()) {
      if (/\.(js|css)$/.test(name)) files.push(path.join(dir, name));
    }
  }
  return sha(files.map((name) => sha(fs.readFileSync(path.join(MOTION_ENGINE_ROOT, name)))).join(''));
}

export async function planSegments(timeline, dir, params, signal) {
  const { fps, width, height, palette, aspectRatio, captionStyle } = timeline;
  const shared = { schema: 'clickmotion.segcache/1', runtime: runtimeHash(), gpu: isGpuRenderEnabled(),
    fps, width, height, palette, aspectRatio, captionStyle, ...params };
  const digests = new Map();
  function digest(file) {
    if (!file || !fs.existsSync(file)) return null;
    if (!digests.has(file)) digests.set(file, fileHash(file, signal));
    return digests.get(file);
  }

  async function media(props = {}) {
    if (props.cvcapUrl) {
      const root = timeline.cvcapMounts?.[props.cvcapUrl.replace(/^\/cvcap\//, '')];
      if (!root) throw new Error('Unbound .cvcap mount: ' + props.cvcapUrl);
      const manifest = path.resolve(root, 'manifest.json');
      const data = JSON.parse(fs.readFileSync(manifest, 'utf8'));
      const check = validateManifest(data);
      if (!check.ok) throw new Error(check.errors.join(', '));
      const { tracks } = data;
      const files = [tracks.framesIndex, tracks.screenStream, tracks.screenMkv, tracks.cursor, tracks.events,
        tracks.edit || 'edit.json', ...listMediaTracks(data).filter(t => t.id !== 'screen').map(t => t.path)];
      const hashes = [await digest(manifest)];
      for (const rel of files.filter(Boolean)) {
        const file = path.resolve(root, rel);
        const local = path.relative(root, file);
        if (local.startsWith('..') || path.isAbsolute(local)) throw new Error('Invalid .cvcap track path');
        hashes.push(await digest(file));
      }
      return hashes;
    }
    if (props.imageUrl) {
      const file = timeline.assetMounts?.[props.imageUrl.replace(/^\/assets\//, '')];
      return digest(file);
    }
    return null;
  }

  const jobs = [];
  const opacity = grainOpacity(timeline.filmGrain);
  for (const range of frameRanges(timeline)) {
    signal?.throwIfAborted();
    const { index, segment, start, end } = range;
    const { startMs, endMs, resolvedCues, ...spec } = segment;
    if (resolvedCues) spec.resolvedCues = resolvedCues.map(({ absoluteAtMs, ...cue }) => cue);
    const prev = transitionDuration(segment) > 0 && timeline.segments[index - 1];
    const filmGrain = usesGrain(segment, palette) || (prev && usesGrain(prev, palette)) ? opacity : 0;
    // The incoming transition also draws the preceding shot's final pose.
    const previous = prev ? { primitive: prev.primitive, props: prev.props, durationMs: prev.durationMs,
      palette: prev.palette, media: await media(prev.props) } : null;
    const relative = (item) => ({ ...item, startMs: item.startMs - startMs, endMs: item.endMs - startMs });
    const captions = (timeline.captions || []).filter((c) => c.endMs > startMs && c.startMs < endMs)
      .map((c) => ({ ...relative(c), words: c.words?.map(relative) }));
    const voices = (timeline.voiceovers || []).filter((v) => v.segmentId === segment.id ||
      (!v.segmentId && v.startMs >= startMs && v.startMs < endMs));
    const key = sha(JSON.stringify({
      shared, spec, previous, filmGrain, captions, media: await media(segment.props),
      voice: await Promise.all(voices.map((v) => digest(v.wavPath))),
      frames: end - start, phase: start * 1000 - startMs * fps,
    }));
    const file = path.join(dir, key + '.mp4');
    const checksum = file + '.sha256';
    let hit = false;
    if (fs.existsSync(file) && fs.existsSync(checksum)) {
      hit = fs.readFileSync(checksum, 'utf8') === await fileHash(file, signal);
    }
    jobs.push({ ...range, file, checksum, hit });
  }
  return jobs;
}
