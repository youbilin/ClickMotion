import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { captureWeb } from '../apps/motion-engine/src/web-capture/index.mjs';
import { isGpuRenderEnabled } from '../apps/motion-engine/src/render/browser.mjs';
import { layoutCanvases } from '../apps/motion-engine/src/render/canvas-layout.mjs';
import { compileCodeSteps } from '../apps/motion-engine/src/render/compile-code.mjs';
import { composeTimeline, renderMaster, resolveCanvasDimensions } from '../apps/motion-engine/src/render/master-renderer.mjs';
import { defaultFfmpegBinary, detectMediaBinaries, probeMedia, runMediaCommand } from '../apps/motion-engine/src/render/media.mjs';
import { frameRanges, physicalCpuCount } from '../apps/motion-engine/src/render/segment-cache.mjs';
import { startSampler } from './motion-memory.mjs';
import { writeMotionSource } from './motion-source.mjs';

const defaults = { resolution: '720p', fps: 30, workers: 2, driver: 'cdp', format: 'jpeg', grain: 0,
  cycles: 1, shotMs: 900, encoder: 'libx264', source: 'web' };
const matrix = [
  {}, { resolution: '1080p', fps: 60 }, { workers: 1 }, { driver: 'seek' }, { format: 'png' },
  { driver: 'seek', workers: 1, format: 'png' }, { grain: 0.025 },
  { resolution: '4k', workers: 1 }, { resolution: '4k' }, { resolution: '4k', fps: 60 },
];

export function casesFor(args) {
  if (args.length === 1 && args[0] === '--matrix') return matrix.map((c) => ({ ...defaults, ...c }));
  if (args.length === 1 && args[0] === '--smoke') return [{ ...defaults, fps: 5 }];
  const config = { ...defaults };
  for (let i = 0; i < args.length; i += 2) {
    const flag = args[i];
    const name = flag === '--shot-ms' ? 'shotMs' : flag.slice(2);
    const value = args[i + 1];
    if (!flag.startsWith('--') || !Object.hasOwn(config, name) || !value) throw new Error('Invalid option ' + flag);
    config[name] = typeof defaults[name] === 'number' ? Number(value) : value;
  }
  for (const [name, allowed] of Object.entries({ resolution: ['720p', '1080p', '4k'], driver: ['cdp', 'seek'],
    source: ['web', 'dynamic', 'screen'], format: ['jpeg', 'png'], encoder: ['auto', 'libx264'], fps: [30, 60] })) {
    if (!allowed.includes(config[name])) throw new Error('Invalid ' + name);
  }
  for (const [key, min, max] of [['workers', 1, 8], ['cycles', 1, 100], ['shotMs', 800, 60000]]) {
    if (!Number.isInteger(config[key]) || config[key] < min || config[key] > max) throw new Error('Invalid ' + key);
  }
  if (!(config.grain >= 0 && config.grain <= 0.03)) throw new Error('Invalid grain');
  if (config.shotMs * config.cycles * (config.source === 'screen' ? 1 : 7) > 600000) throw new Error('Benchmark duration exceeds 10 minutes');
  return [config];
}

// Fixed scene data independent of changes to the user-facing skills and examples.
export function shots({ cycles, shotMs, source }) {
  const sequence = [
    ['title', 'editorial-statement', { statement: 'Where did the time go?' }],
    ['screen', 'cvcap-stage', { zoomScale: 2.2, zoomWindow: { startMs: 100, endMs: 700 } }],
    ['graph', 'continuous-canvas', { layout: { engine: 'elk', direction: 'RIGHT' },
      nodes: [{ id: 'read', label: 'Read' }, { id: 'enc', label: 'encode', sharedId: 'worker', accent: true }],
      edges: [{ from: 'read', to: 'enc', pulse: true }],
      cameraSteps: [{ atMs: 0, fitAll: true }, { atMs: 620, focusNodeId: 'enc', zoom: 1.2 }] }, 'depth-tilt-bridge'],
    ['code', 'code-magic-move', { lang: 'typescript', sharedTokens: { encode: 'worker' },
      steps: [{ atMs: 0, code: 'const bytes = encode(frame);' },
        { atMs: 420, code: 'const bytes = encode(frame);\nwrite(bytes);', focusLines: [2], transitionMs: 300 }] }, 'token-morph'],
    ['trace', 'terminal-trace', { command: 'node demo.mjs', typeDurationMs: 420,
      lines: [{ atMs: 530, text: 'Sample written', highlight: true }] }, 'trace-continuation'],
    ['cost', 'benchmark-motion', { title: 'Illustrative timings', unit: 'ms', chartType: 'bar',
      series: [{ id: 'read', label: 'Read', value: 4 }, { id: 'enc', label: 'Encode', value: 8, accent: true }] }],
    ['timing', 'sequence-lane', { title: 'Illustrative schedule', timeRangeMs: [0, 15],
      lanes: [{ id: 'reader', label: 'Reader' }, { id: 'encoder', label: 'Encoder' }], events: [
        { kind: 'block', lane: 'reader', atMs: 0, durationMs: 4, label: 'Read' },
        { kind: 'packet', fromLane: 'reader', toLane: 'encoder', atMs: 4, durationMs: 1, label: 'Send' },
        { kind: 'block', lane: 'encoder', atMs: 5, durationMs: 8, label: 'Encode' },
      ] }, 'camera-pan'],
  ];
  const selected = source === 'screen' ? sequence.filter(([id]) => id === 'screen') : sequence;
  return Array.from({ length: cycles }, (_, i) => selected.map(([id, primitive, props, mechanism]) => ({
    id: id + '-' + i, primitive, props: structuredClone(props), durationMs: shotMs,
    ...(mechanism ? { carryOver: { mechanism } } : {}),
    ...(id === 'screen' ? { webCapture: { shotId: 'export' } } : {}),
  }))).flat();
}

const hash = (data) => createHash('sha256').update(data).digest('hex');
const round = (n) => Math.round(n * 100) / 100;
export function timings(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return { mean: round(values.reduce((a, b) => a + b, 0) / values.length), p95: round(sorted[Math.ceil(values.length * 0.95) - 1]) };
}

async function verify(file, timeline) {
  const { streams } = await probeMedia(file);
  const [video, audio] = streams;
  const frames = Math.ceil(timeline.totalDurationMs * timeline.fps / 1000);
  assert.deepEqual(streams.map((s) => s.codec_name), ['h264', 'aac']);
  assert.deepEqual([video.color_range, video.color_space], ['tv', 'bt709']);
  assert.deepEqual([video.width, video.height, +video.nb_frames, video.pix_fmt, +audio.sample_rate],
    [timeline.width, timeline.height, frames, 'yuv420p', 48000]);
  const videoMs = +video.duration * 1000;
  const audioMs = +audio.duration * 1000;
  assert.ok(Math.abs(videoMs - frames * 1000 / timeline.fps) < 1, 'Unexpected video duration');
  assert.ok(Math.abs(audioMs - timeline.totalDurationMs) <= 1000 / timeline.fps, 'Unexpected audio duration');
  assert.ok(Math.abs(videoMs - audioMs) <= 1000 / timeline.fps + 0.001, 'A/V drift greater than a frame');
  const { stdout } = await runMediaCommand(defaultFfmpegBinary(), [
    '-v', 'error', '-xerror', '-i', file, '-map', '0:v:0', '-fps_mode', 'passthrough',
    '-c:v', 'rawvideo', '-threads', '1', '-pix_fmt', 'yuv420p', '-f', 'framemd5', 'pipe:1',
  ], { timeoutMs: 600000 });
  const hashes = stdout.toString().trim().split(/\r?\n/).filter((line) => !line.startsWith('#')).map((line, index) => {
    const [, , pts, , , digest] = line.split(',').map((field) => field.trim());
    assert.equal(+pts, index, 'Non-contiguous decoded video');
    assert.match(digest, /^[0-9a-f]{32}$/);
    return digest;
  });
  assert.equal(hashes.length, frames);
  return { hashes, frames, videoMs: round(videoMs), audioMs: round(audioMs), driftMs: round(Math.abs(videoMs - audioMs)),
    decodedSha256: hash(hashes.join('')), fileBytes: fs.statSync(file).size };
}

export function compareFrames(baseline, actual, edited) {
  assert.equal(actual.length, baseline.length);
  let changes = 0;
  for (let i = 0; i < actual.length; i++) {
    if (baseline[i] === actual[i]) continue;
    assert.ok(edited && i >= edited.start && i < edited.end, 'Unexpected picture change at frame ' + i);
    changes++;
  }
  if (edited) assert.ok(changes > 0, 'Edit did not reach the output');
  return changes;
}

async function runCase(config, workspaceDir, capture, save) {
  const { timeline } = composeTimeline({ script: { segments: shots(config) }, webCaptures: { export: capture },
    resolution: config.resolution, fps: config.fps, filmGrain: config.grain });
  await layoutCanvases(timeline);
  await compileCodeSteps(timeline);
  const ranges = frameRanges(timeline);
  const screen = config.source === 'screen';
  const edited = ranges.find((r) => r.segment.id === (screen ? 'screen-' : 'title-') + Math.floor(config.cycles / 2));
  const runs = [];
  let baseline;
  for (const phase of ['cold', 'warm', 'edit']) {
    if (phase === 'edit') {
      if (screen) edited.segment.props.zoomScale = 1.25;
      else edited.segment.props.statement = 'What changed?';
    }
    const expected = phase === 'cold' ? ranges : phase === 'warm' ? [] : [edited];
    const captures = [];
    const writes = [];
    const digests = new Map();
    let transferBytes = 0;
    let activeEncoder;
    const stop = await startSampler();
    let rss, result, elapsedMs;
    try {
      const start = performance.now();
      result = await renderMaster({ timeline, workspaceDir, outputPath: path.join(workspaceDir, phase + '.mp4'),
        encoder: config.encoder, maxWorkers: config.workers, frameDriver: config.driver, segmentCache: true,
        renderQuality: config.format === 'png' ? 'lossless' : 'jpeg',
        onProgress({ frame, frameCount }) {
          if (phase === 'cold' && frame > 1 && (frame - 1) % (timeline.fps * 10) === 0) {
            console.log('Captured', frame, 'of', frameCount, 'frames');
          }
        },
        onFrame({ frame, bytes, encoder, captureMs, writeMs }) {
          // A hardware failure retries the entire plan in software. Count
          // the final frame sequence only, retaining the full elapsed time.
          if (activeEncoder && activeEncoder !== encoder) {
            captures.length = writes.length = transferBytes = 0;
            digests.clear();
          }
          activeEncoder = encoder;
          captures.push(captureMs);
          writes.push(writeMs);
          transferBytes += bytes.length;
          digests.set(frame, hash(bytes));
        } });
      elapsedMs = performance.now() - start;
    } finally {
      rss = await stop();
    }
    assert.equal(result.frameDriver, config.driver);
    assert.equal(result.audioCacheHit, phase !== 'cold');
    assert.ok(result.concurrency <= config.workers);
    assert.deepEqual(result.cache.misses, expected.map((r) => r.segment.id));
    assert.deepEqual(result.cache.hits, ranges.filter((r) => !expected.includes(r)).map((r) => r.segment.id));
    const ordered = [];
    const shotHashes = [];
    for (const { start, end, segment } of expected) {
      const current = [];
      for (let i = start; i < end; i++) {
        assert.ok(digests.has(i), 'Missing captured frame ' + i);
        current.push(digests.get(i));
        ordered.push(digests.get(i));
      }
      shotHashes.push({ id: segment.id, start, end, sha256: hash(current.join('')) });
    }
    assert.equal(captures.length, ordered.length);
    const { hashes, ...media } = await verify(result.outputPath, timeline);
    if (!baseline) {
      for (const { start, end, segment } of ranges) {
        assert.ok(new Set(hashes.slice(start, end)).size > 1, 'Frozen segment ' + segment.id);
      }
      baseline = hashes;
    }
    const changedFrames = compareFrames(baseline, hashes, phase === 'edit' ? edited : null);
    const run = { phase, elapsedMs: round(elapsedMs), encoder: result.encoder, workers: result.concurrency,
      workerPlan: result.workerPlan, audioCacheHit: result.audioCacheHit,
      hits: result.cache.hits.length, misses: result.cache.misses.length, captured: captures.length,
      captureMs: timings(captures), writeMs: timings(writes), transferBytes,
      captureSha256: ordered.length ? hash(ordered.join('')) : null, shotHashes, changedFrames,
      outputFps: round(media.frames * 1000 / elapsedMs), ...rss, ...media };
    runs.push(run);
    save(run);
    console.log(phase, run.elapsedMs + ' ms', run.outputFps + ' fps', run.workers + ' workers',
      round(rss.peakRssBytes.total / 2 ** 20) + ' MiB', run.driftMs + ' ms drift');
  }
  return { warmSavedPercent: round(100 * (1 - runs[1].elapsedMs / runs[0].elapsedMs)),
    editSavedPercent: round(100 * (1 - runs[2].elapsedMs / runs[0].elapsedMs)) };
}

export async function benchmark(configs, parent = '.tmp') {
  fs.mkdirSync(parent, { recursive: true });
  const dir = fs.mkdtempSync(path.resolve(parent, 'motion-bench-'));
  const output = path.join(dir, 'report.json');
  console.log(output);
  const media = detectMediaBinaries();
  assert.ok(media.ffmpeg.available && media.ffprobe.available, 'Install FFmpeg and FFprobe');
  const report = { platform: process.platform, node: process.version, cpu: os.cpus()[0].model,
    physicalCores: physicalCpuCount(), totalBytes: os.totalmem(), gpu: isGpuRenderEnabled(),
    ffmpeg: media.ffmpeg.versionLine, cases: [] };
  const save = () => fs.writeFileSync(output, JSON.stringify(report, null, 2) + '\n');
  const sources = new Map();
  const references = new Map();
  for (const [index, config] of configs.entries()) {
    console.log(config);
    const params = { ...resolveCanvasDimensions('16:9', config.resolution), fps: config.fps, shotMs: config.shotMs };
    const sourceKey = config.source === 'web' ? 'web' : JSON.stringify(params);
    if (!sources.has(sourceKey)) {
      sources.set(sourceKey, config.source === 'web' ? await captureWeb({ shotId: 'export', outputDir: dir,
        width: 960, height: 540, deviceScaleFactor: 1,
        html: '<body style="background:#192032;display:grid;place-items:center"><button style="font:32px sans-serif;padding:18px 40px">Export</button></body>',
        selectors: ['button'] }) : await writeMotionSource(path.join(dir, 'screen-' + index + '.cvcap'), params));
    }
    const capture = sources.get(sourceKey);
    assert.ok(capture.cvcapDir);
    const item = { config, sourceStats: capture.stats, runs: [] };
    report.cases.push(item);
    save();
    const summary = await runCase(config, path.join(dir, String(index)), capture, (run) => { item.runs.push(run); save(); });
    Object.assign(item, summary);
    // Compare ordered source bytes before encoder thread counts can affect
    // quantization. Compare only like-for-like CDP captures on this host.
    const key = JSON.stringify({ ...config, workers: undefined });
    if (config.driver === 'cdp' && references.has(key)) {
      const previous = references.get(key);
      const first = report.cases[previous].runs[0];
      const current = item.runs[0];
      item.comparison = { previous, workers: [first.workers, current.workers],
        identical: first.captureSha256 === current.captureSha256 };
      save();
      assert.deepEqual(current.shotHashes, first.shotHashes, 'CDP frame sequence changed between cold renders');
    } else references.set(key, index);
    save();
  }
  return report;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv[2] === '--help') {
    console.log([
      'node scripts/benchmark-motion.mjs [--smoke | --matrix | options]',
      '  --resolution 720p|1080p|4k  --fps 30|60  --workers 1..8  --driver cdp|seek',
      '  --format jpeg|png  --grain 0..0.03  --encoder libx264|auto',
      '  --source web|dynamic|screen  (static web shot, moving screen in seven shots, moving screen only)',
      '  --cycles 1..100  --shot-ms 800..60000  (up to 10 minutes)',
      'Each case writes a report and three validated exports under .tmp/motion-bench-*/.',
    ].join('\n'));
  } else {
    await benchmark(casesFor(process.argv.slice(2)));
  }
}
