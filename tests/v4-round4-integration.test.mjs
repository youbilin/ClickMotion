import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyShotTakeSwap, revertShotTakeSwap } from '../apps/motion-engine/src/script/timeline-revision.mjs';
import { createStudioController } from '../apps/motion-engine/src/studio/studio-controller.mjs';
import { createCapabilityRegistry } from '../apps/motion-engine/src/plugins/capability-registry.mjs';

test('Round 4: Real clickmotion.timeline/1 (segments + global captions + cvcapMounts) 60s -> 62s -> 60s swap', () => {
  const composedTimeline = {
    schema: 'clickmotion.timeline/1',
    projectId: 'dayboard-real',
    totalDurationMs: 60_000,
    segments: [
      { id: 'seg-1', startMs: 0, durationMs: 16_000, endMs: 16_000, props: { shotId: 'shot-1' } },
      { id: 'seg-2', startMs: 16_000, durationMs: 20_000, endMs: 36_000, props: { shotId: 'shot-3' } },
      { id: 'seg-3', startMs: 36_000, durationMs: 24_000, endMs: 60_000, props: { shotId: 'shot-4' } },
    ],
    captions: [
      { id: 'c1', startMs: 1_000, endMs: 5_000, text: 'Intro' },
      { id: 'c2', startMs: 38_000, endMs: 42_000, text: 'Downstream manual caption', manualOffsetY: -36 },
    ],
    voiceovers: [
      { id: 'v1', startMs: 36_000, endMs: 58_000 },
    ],
    cvcapMounts: {
      'seg-2': '/captures/shot-3-v1.cvcap',
    },
  };

  // Swap shot-3 from 20s to 22s
  const swapped = applyShotTakeSwap(composedTimeline, {
    shotId: 'shot-3',
    takeId: 'take-2',
    effectiveDurationMs: 22_000,
    assetDigest: 'sha-v2',
    cvcapPath: '/captures/shot-3-v2.cvcap',
    baseRevision: 1,
  });
  assert.equal(swapped.ok, true);
  assert.equal(swapped.timeline.revision, 2);
  assert.equal(swapped.timeline.totalDurationMs, 62_000);
  assert.equal(swapped.timeline.segments[2].startMs, 38_000);
  assert.equal(swapped.timeline.segments[2].endMs, 62_000);
  assert.equal(swapped.timeline.captions[0].startMs, 1_000);
  assert.equal(swapped.timeline.captions[1].startMs, 40_000);
  assert.equal(swapped.timeline.captions[1].endMs, 44_000);
  assert.equal(swapped.timeline.captions[1].manualOffsetY, -36);
  assert.equal(swapped.timeline.voiceovers[0].startMs, 38_000);
  assert.equal(swapped.timeline.cvcapMounts['seg-2'], '/captures/shot-3-v2.cvcap');

  // Revert back to 20s -> total returns to 60s, captions & cvcapMounts restore
  const reverted = revertShotTakeSwap(swapped.timeline, { shotId: 'shot-3' });
  assert.equal(reverted.ok, true);
  assert.equal(reverted.timeline.totalDurationMs, 60_000);
  assert.equal(reverted.timeline.segments[2].startMs, 36_000);
  assert.equal(reverted.timeline.captions[1].startMs, 38_000);
  assert.equal(reverted.timeline.captions[1].endMs, 42_000);
  assert.equal(reverted.timeline.cvcapMounts['seg-2'], '/captures/shot-3-v1.cvcap');
});

test('Round 4: Studio applyProposal re-checks conflicts so manual edits after proposePatch are not overwritten', () => {
  const controller = createStudioController({
    revision: 1,
    shots: [
      {
        shotId: 'shot-1',
        captions: [{ id: 'cap-1', text: 'Original', fontSize: 32, y: 100 }],
      },
    ],
  });

  // AI creates a proposal at revision 1 when there are no conflicts yet
  const prop = controller.proposePatch({
    baseRevision: 1,
    shotId: 'shot-1',
    objectId: 'cap-1',
    patch: { text: 'AI rewrite', fontSize: 40 },
  });
  assert.equal(prop.ok, true);
  assert.equal(prop.hasConflicts, false);

  // User manually edits `text` BEFORE accepting the AI proposal
  const manual = controller.editObject('shot-1', 'cap-1', { text: 'User final text' });
  assert.equal(manual.ok, true);
  assert.equal(manual.revision, 2);

  // Applying proposal in non-conflicting-only mode must preserve user's `text` and only apply `fontSize`
  const applied = controller.applyProposal(prop.proposalId, { mode: 'non-conflicting-only' });
  assert.equal(applied.ok, true);
  assert.deepEqual(applied.appliedFields, ['fontSize']);
  assert.deepEqual(applied.skippedConflicts, ['text']);

  const cap = controller.getState().timeline.shots[0].captions[0];
  assert.equal(cap.text, 'User final text');
  assert.equal(cap.fontSize, 40);
});

test('Round 4: Capability registry persists installed and disabled plugins to disk across reloads', () => {
  const dir = mkdtempSync(join(tmpdir(), 'clickmotion-v4-r4-plugins-'));
  try {
    const storePath = join(dir, 'registry.json');
    const regA = createCapabilityRegistry({ storePath });
    const manifest = {
      id: 'local-ocr',
      version: '1.0.0',
      execution: 'local',
      capabilities: [{ id: 'media.ocr', contractVersion: 1 }],
      permissions: { network: false, projectWrite: false },
    };
    assert.equal(regA.installOrUpgrade(manifest).ok, true);
    assert.equal(regA.disable('local-ocr').ok, true);
    assert.ok(existsSync(storePath));

    // Reload from disk in a fresh registry instance
    const regB = createCapabilityRegistry({ storePath });
    const listed = regB.list();
    assert.equal(listed.length, 1);
    assert.equal(listed[0].id, 'local-ocr');
    assert.equal(listed[0].enabled, false);
    assert.equal(regB.resolveCapability('media.ocr').ok, false);
    assert.ok(regB.installOrUpgrade({ ...manifest, version: '1.1.0' }).ok);
    assert.equal(createCapabilityRegistry({ storePath }).resolveCapability('media.ocr').ok, false);
    const broken = createCapabilityRegistry({ storePath: dir });
    assert.throws(() => broken.installOrUpgrade(manifest));
    assert.equal(broken.resolveCapability('media.ocr').ok, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
