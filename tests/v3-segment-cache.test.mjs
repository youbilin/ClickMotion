import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { composeTimeline, renderMaster } from '../apps/motion-engine/src/render/master-renderer.mjs';
import { frameRanges, physicalCpuCount, planSegments } from '../apps/motion-engine/src/render/segment-cache.mjs';
import { probeMedia } from '../apps/motion-engine/src/render/media.mjs';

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
  timeline.captions = [{ startMs: 950, endMs: 1600, words: [{ startMs: 950, endMs: 1100, word: 'hi' }] }];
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
  const render = () => renderMaster({ timeline, workspaceDir: dir, segmentCache: true, encoder: 'libx264' });
  const first = await render();
  assert.deepEqual(first.cache.misses, ['one', 'two', 'three']);
  assert.ok(first.concurrency >= 1 && first.concurrency <= Math.min(8, physicalCpuCount()));
  assert.deepEqual(frameRanges(timeline).map((j) => j.end - j.start), [8, 7, 7]);
  timeline.segments[1].narration = 'changed narration';
  const second = await render();
  assert.deepEqual(second.cache.hits, ['one', 'three']);
  assert.deepEqual(second.cache.misses, ['two']);
  const warm = await render();
  assert.equal(warm.concurrency, 0);
  const { streams } = await probeMedia(warm.outputPath);
  assert.deepEqual(streams.map((s) => s.codec_name), ['h264', 'aac']);
  assert.equal(+streams[0].nb_frames, 22);
  assert.ok(Math.abs(+streams[0].duration - +streams[1].duration) <= 1 / timeline.fps);
  const cache = path.join(dir, '.clickmotion-cache');
  const files = fs.readdirSync(cache);
  assert.ok(files.every((name) => /^[a-f0-9]{64}\.mp4(\.sha256)?$/.test(name)));
  for (const name of files.filter((n) => n.endsWith('.mp4'))) fs.truncateSync(path.join(cache, name), 10);
  assert.ok((await planSegments(timeline, cache, { encoder: 'libx264', crf: 18,
    preset: 'medium', lossless: false, pixFmt: 'yuv420p' })).every((j) => !j.hit));
});
