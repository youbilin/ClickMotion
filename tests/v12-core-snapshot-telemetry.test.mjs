import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createProject,
  normalizeReviewNote,
  normalizeReviewNotes,
  normalizeSpeedRamps,
} from '../packages/core/model.js';
import { isRangeCut, normalizeTimeCuts, toggleTimeCut } from '../packages/core/time-edits.js';
import { buildProjectSnapshotMarkdown } from '../packages/engine/project-snapshot.mjs';
import {
  addReviewNote,
  deleteReviewNote,
  formatReviewNotesPrompt,
  listReviewNotes,
  resolveReviewNote,
} from '../packages/engine/review-notes.mjs';
import { applyTelemetryPlan, planTelemetryCameraAndRamps } from '../packages/engine/telemetry-planner.mjs';
import { writeProject } from '../packages/engine/workspace.mjs';

const ROOT = resolve(fileURLToPath(import.meta.url), '../..');
const CLI_PATH = join(ROOT, 'packages', 'engine', 'cli.mjs');

function tempDir(t, prefix = 'cv-v12-m1-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('normalizeReviewNotes and normalizeSpeedRamps enforce bounds, sort, and persist on createProject', () => {
  const note = normalizeReviewNote({
    id: 'n1',
    sceneId: 'scn_hero',
    timeMs: 1240,
    rect: { x: 0.2, y: 0.3, w: 0.4, h: 0.25 },
    author: 'human',
    text: 'Zoom closer to the left panel',
  });
  assert.equal(note.id, 'n1');
  assert.equal(note.status, 'open');
  assert.equal(note.resolvedAt, null);
  assert.equal(note.rect.w, 0.4);
  assert.equal(normalizeReviewNotes([note, { text: '' }]).length, 1);

  const ramps = normalizeSpeedRamps([
    { id: 'r2', startMs: 4000, endMs: 6500, rate: 3.5, reason: 'idle' },
    { id: 'r1', startMs: 1000, endMs: 4200, rate: 20 },
  ]);
  assert.equal(ramps.length, 2);
  assert.equal(ramps[0].rate, 8);
  assert.equal(ramps[1].startMs, 4200);

  const proj = createProject({
    projectId: 'v12_model',
    reviewNotes: [note],
    tracks: {
      visual: [
        {
          id: 'clip1',
          type: 'video-clip',
          src: 'clips/clip_01.mp4',
          durationMs: 8000,
          speedRamps: ramps,
        },
      ],
    },
  });
  assert.equal(proj.reviewNotes.length, 1);
  assert.equal(proj.tracks.visual[0].speedRamps.length, 2);
});

test('toggleTimeCut and isRangeCut support reversible insert, merge, and sub-range splitting', () => {
  let cuts = [];
  cuts = toggleTimeCut(cuts, 1000, 1600, 'transcript');
  assert.equal(cuts.length, 1);
  assert.equal(isRangeCut(cuts, 1000, 1600), true);
  assert.equal(isRangeCut(cuts, 2000, 2400), false);

  cuts = toggleTimeCut(cuts, 1600, 2200, 'transcript');
  assert.deepEqual(cuts, [{ startMs: 1000, endMs: 2200, reason: 'transcript' }]);

  cuts = toggleTimeCut(cuts, 1400, 1800, 'transcript');
  assert.equal(cuts.length, 2);
  assert.deepEqual(
    cuts.map(({ startMs, endMs }) => [startMs, endMs]),
    [[1000, 1400], [1800, 2200]],
  );
  assert.equal(isRangeCut(cuts, 1400, 1800), false);

  cuts = toggleTimeCut(cuts, 1000, 1400, 'transcript');
  assert.deepEqual(normalizeTimeCuts(cuts).map(({ startMs, endMs }) => [startMs, endMs]), [[1800, 2200]]);
});

test('review-notes service redacts PII, toggles resolved status, deletes cleanly, and formats prompt', (t) => {
  const dir = join(tempDir(t), 'proj');
  writeProject(dir, createProject({
    projectId: 'notes_proj',
    title: 'Review Loop Demo',
    tracks: {
      visual: [
        { id: 'sc1', type: 'code-scene', entry: 'scenes/sc1.html', durationMs: 3000 },
      ],
    },
  }));

  const added = addReviewNote(dir, {
    sceneId: 'sc1',
    timeMs: 1100,
    rect: { x: 0.1, y: 0.2, w: 0.3, h: 0.15 },
    text: 'Hide user@example.com from header card',
  });
  assert.equal(added.note.text.includes('user@example.com'), false);
  assert.equal(added.note.status, 'open');

  const prompt = formatReviewNotesPrompt(added.project, { projectPath: dir });
  assert.ok(prompt.includes(added.note.id));
  assert.ok(prompt.includes('scene=sc1 @ 1100ms'));
  assert.ok(prompt.includes('clipRange'));

  const resolved = resolveReviewNote(dir, added.note.id, { resolved: true });
  assert.equal(resolved.note.status, 'resolved');
  assert.equal(listReviewNotes(dir, { status: 'open' }).openCount, 0);
  assert.equal(listReviewNotes(dir, { status: 'resolved' }).notes.length, 1);

  const deleted = deleteReviewNote(dir, added.note.id);
  assert.equal(deleted.deletedId, added.note.id);
  assert.equal(listReviewNotes(dir).totalCount, 0);
});

test('planTelemetryCameraAndRamps & applyTelemetryPlan convert video_capture events into camera zooms and speed ramps', (t) => {
  const events = [
    { tMs: 600, kind: 'click', nx: 0.25, ny: 0.32 },
    { tMs: 1150, kind: 'shortcut', nx: 0.28, ny: 0.34, keystroke: 'Ctrl+K' },
    // 4.5s idle gap from 1150ms to 5650ms
    { tMs: 5650, kind: 'right-click', nx: 0.78, ny: 0.68 },
  ];
  const pure = planTelemetryCameraAndRamps({ events, durationMs: 9000, sceneStartMs: 0 });
  assert.equal(pure.eventCount, 3);
  assert.equal(pure.cameraBlocks.length, 2);
  assert.ok(pure.speedRamps.some((r) => r.startMs >= 1150 && r.endMs <= 5650 && r.rate === 3));
  assert.ok(pure.idleCuts.length >= 1);

  const dir = join(tempDir(t), 'tel-proj');
  mkdirSync(join(dir, 'clips'), { recursive: true });
  writeFileSync(join(dir, 'clips', 'clip_01.events.json'), JSON.stringify({ fps: 60, durationMs: 9000, events }));
  writeProject(dir, createProject({
    projectId: 'tel_proj',
    title: 'Telemetry Clip',
    tracks: {
      visual: [
        { id: 'vclip', type: 'video-clip', src: 'clips/clip_01.mp4', eventsSrc: 'clips/clip_01.events.json', durationMs: 9000 },
      ],
      camera: [
        { id: 'cam_manual_keep', source: 'manual', startMs: 8000, endMs: 8800, keyframes: [{ timeMs: 8000, fx: 0.5, fy: 0.5, scale: 1.5 }] },
      ],
    },
  }));

  const applied = applyTelemetryPlan(dir, { sceneId: 'vclip', mode: 'zoom-and-ramp', defaultScale: 1.75 });
  assert.equal(applied.cameraBlocksAdded, 2);
  assert.ok(applied.speedRamps.length >= 1);
  assert.ok(applied.project.tracks.camera.some((c) => c.id === 'cam_manual_keep'));
  assert.ok(applied.project.tracks.visual[0].speedRamps.length >= 1);

  const cutMode = applyTelemetryPlan(dir, { sceneId: 'vclip', mode: 'cut-idle' });
  assert.ok(cutMode.idleCuts.length >= 1);
  assert.ok(cutMode.project.director.timelineCuts.length >= 1);
});

test('buildProjectSnapshotMarkdown & unified CLI emit compact context, script audit, telemetry, and mcp-config', (t) => {
  const dir = join(tempDir(t), 'snap-proj');
  mkdirSync(join(dir, 'clips'), { recursive: true });
  writeFileSync(join(dir, 'clips', 'clip_01.events.json'), JSON.stringify({
    events: [{ tMs: 500, kind: 'click', nx: 0.4, ny: 0.5 }],
  }));
  writeProject(dir, createProject({
    projectId: 'snap_proj',
    title: 'Snapshot Demo',
    brief: {
      topic: 'Telemetry',
      audience: 'general-public',
      thesis: 'Real clicks drive precise zooms.',
      endingTakeaway: 'Always bind audio and telemetry.',
      dials: { clock: 'voice', continuity: 'one-shape', register: 'clean', textPolicy: 'in-world' },
    },
    tracks: {
      visual: [
        { id: 'v1', type: 'video-clip', src: 'clips/clip_01.mp4', eventsSrc: 'clips/clip_01.events.json', durationMs: 5000 },
      ],
    },
    script: {
      blocks: [
        { id: 'b1', sceneId: 'v1', role: 'hook', visualAnchor: 'Main canvas', text: '看这里，点击直接触发镜头聚焦。' },
      ],
    },
    reviewNotes: [
      { id: 'rn1', sceneId: 'v1', timeMs: 500, text: 'Tighten first 300ms intro hold' },
    ],
  }));

  const snap = buildProjectSnapshotMarkdown(dir);
  assert.ok(existsSync(snap.path));
  assert.ok(snap.markdown.includes('clock=voice'));
  assert.ok(snap.markdown.includes('Open Review Notes (1)'));
  assert.ok(snap.markdown.includes('Tighten first 300ms intro hold'));
  assert.ok(snap.markdown.length < 6000);

  const runCli = (args) => JSON.parse(execFileSync(process.execPath, [CLI_PATH, ...args], { encoding: 'utf8' }));
  const cliSnap = runCli(['snapshot', dir]);
  assert.equal(cliSnap.stats.sceneCount, 1);

  const cliAudit = runCli(['script-audit', dir]);
  assert.equal(cliAudit.ok, true);
  assert.ok(existsSync(join(dir, 'production', 'script-review.md')));

  const cliTel = runCli(['telemetry', dir, 'v1', 'zoom-and-ramp']);
  assert.equal(cliTel.cameraBlocksAdded, 1);

  const cliMcp = runCli(['mcp-config']);
  assert.ok(cliMcp.mcpServers?.clickvideo?.args?.[0]?.endsWith('server.mjs'));
});
