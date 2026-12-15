import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { composeTimeline, renderMaster } from '../apps/motion-engine/src/render/master-renderer.mjs';
import { CdpBeginFrameDriver, FrameDriverError } from '../apps/motion-engine/src/render/frame-driver.mjs';
import { frameRanges, physicalCpuCount, planSegments } from '../apps/motion-engine/src/render/segment-cache.mjs';
import { defaultFfmpegBinary, probeMedia, runMediaCommand } from '../apps/motion-engine/src/render/media.mjs';

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'motion cache-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const segments = ['one', 'two', 'three'].map((id) => ({
    id, durationMs: 915, primitive: 'editorial-statement', props: { statement: id },
  }));
  const { timeline } = composeTimeline({ script: { segments }, fps: 8, resolution: '720p' });
  return { dir, timeline };
}

test('cache tracks visual transitions, local captions, audio, images, and output parameters', async (t) => {
  const { dir, timeline } = fixture(t);
  timeline.segments[2].carryOver = { mechanism: 'zoom-dive' };
  const keys = async () => (await planSegments(timeline, dir, {})).map((job) => job.file);
  const initial = await keys();
  timeline.segments[1].props.statement = 'revision';
  const updated = await keys();
  assert.deepEqual(updated.map((key, i) => key !== initial[i]), [false, true, true]);
  timeline.captions = [{ startMs: 950, endMs: timeline.segments[2].startMs, words: [{ startMs: 950, endMs: 1100, word: 'hi' }] }];
  const captions = await keys();
  assert.deepEqual(captions.map((key, i) => key !== updated[i]), [false, true, false]);
  const file = path.join(dir, 'input');
  timeline.voiceovers = [{ segmentId: 'one', wavPath: file }];
  timeline.assetMounts = { img: file };
  timeline.segments[2].props.imageUrl = '/assets/img';
  fs.writeFileSync(file, 'first');
  const before = await keys();
  fs.writeFileSync(file, 'other');
  const after = await keys();
  assert.deepEqual(after.map((key, i) => key !== before[i]), [true, false, true]);
  timeline.width *= 2;
  assert.ok((await keys()).every((key, i) => key !== after[i]));
});

test('independent renders preserve frame boundaries, reuse intact shots and produce H.264/AAC', async (t) => {
  const { dir, timeline } = fixture(t);
  timeline.segments[0].renderQuality = 'lossless';
  const render = (frameDriver = 'auto') =>
    renderMaster({ timeline, workspaceDir: dir, segmentCache: true, encoder: 'libx264', frameDriver });
  const first = await render();
  assert.equal(first.audioCacheHit, false);
  assert.equal(first.frameDriver, 'cdp', first.frameDriverFallback);
  assert.deepEqual(first.cache.misses, ['one', 'two', 'three']);
  assert.ok(first.concurrency >= 1 && first.concurrency <= Math.min(8, physicalCpuCount()));
  assert.deepEqual(frameRanges(timeline).map((j) => j.end - j.start), [8, 7, 7]);
  timeline.segments[1].narration = 'changed narration';
  const second = await render();
  assert.equal(second.audioCacheHit, true);
  assert.deepEqual(second.cache.hits, ['one', 'three']);
  assert.deepEqual(second.cache.misses, ['two']);
  const warm = await render();
  assert.equal(warm.concurrency, 0);
  const { streams } = await probeMedia(warm.outputPath);
  assert.deepEqual(streams.map((s) => s.codec_name), ['h264', 'aac']);
  assert.equal(+streams[0].nb_frames, 22);
  assert.ok(Math.abs(+streams[0].duration - +streams[1].duration) <= 1 / timeline.fps);
  const cache = path.join(dir, '.clickmotion-cache');
  const seek = await render('seek');
  assert.equal(seek.frameDriver, 'seek');
  assert.deepEqual(seek.cache.misses, ['one', 'two', 'three']);
  assert.deepEqual((await render('cdp')).cache.hits, ['one', 'two', 'three']);
  const params = { encoder: 'libx264', crf: 18,
    preset: 'medium', lossless: false, pixFmt: 'yuv420p', frameDriver: 'cdp' };
  assert.ok((await planSegments(timeline, cache, params)).every((j) => j.hit));
  const files = fs.readdirSync(cache).filter((name) => name !== 'audio.json');
  assert.ok(files.every((name) => /^[a-f0-9]{64}\.mp4(\.sha256)?$/.test(name)));
  // Inspect the individual PNG and JPEG shots too. Concat may expose only
  // the first segment's color metadata when probing the final container.
  for (const { file } of await planSegments(timeline, cache, params)) {
    const [video] = (await probeMedia(file)).streams;
    assert.deepEqual([video.pix_fmt, video.color_range, video.color_space], ['yuv420p', 'tv', 'bt709']);
    // The corner of the obsidian backdrop (#090b10) is ~25 in limited
    // range. Simply changing metadata would leave JPEG's luma near 11.
    const { stdout } = await runMediaCommand(defaultFfmpegBinary(), [
      '-v', 'error', '-i', file, '-frames:v', '1', '-pix_fmt', 'yuv420p', '-f', 'rawvideo', 'pipe:1',
    ]);
    assert.ok(Math.abs(stdout[0] - 25) <= 4, 'Unexpected black level ' + stdout[0]);
  }
  for (const name of files.filter((n) => n.endsWith('.mp4'))) fs.truncateSync(path.join(cache, name), 10);
  assert.ok((await planSegments(timeline, cache, params)).every((j) => !j.hit));
});

test('auto restarts an interrupted CDP export with seek and discards the partial MP4', async (t) => {
  const { dir, timeline } = fixture(t);
  const original = CdpBeginFrameDriver.prototype.capture;
  let frames = 0;
  t.mock.method(CdpBeginFrameDriver.prototype, 'capture', async function (ms, screenshot) {
    if (++frames === 3) throw new FrameDriverError('Lost compositor surface');
    return original.call(this, ms, screenshot);
  });
  const result = await renderMaster({ timeline, workspaceDir: dir, segmentCache: false,
    frameDriver: 'auto', encoder: 'libx264' });
  assert.equal(frames, 3);
  assert.equal(result.frameDriver, 'seek');
  assert.equal(result.frameDriverFallback, 'Lost compositor surface');
  const { streams } = await probeMedia(result.outputPath);
  assert.equal(+streams.find((s) => s.codec_type === 'video').nb_frames, 22);
  assert.deepEqual(fs.readdirSync(dir).filter((name) => name.endsWith('.mp4')), ['master.mp4']);
});
