import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  applyShotTakeSwap,
  evaluatePrivacyDeliveryGate,
  recomputeTimelineOffsets,
  revertShotTakeSwap,
} from '../apps/motion-engine/src/script/timeline-revision.mjs';

function makeDayboardTimeline() {
  const baseShots = [
    { shotId: 'shot-1', title: 'Weekend pain', durationMs: 6000, activeTakeId: 't1', assetDigest: 'sha-1', locked: true },
    { shotId: 'shot-2', title: 'Week calendar', durationMs: 10000, activeTakeId: 't1', assetDigest: 'sha-2' },
    { shotId: 'shot-3', title: 'Configure reminder', durationMs: 20000, activeTakeId: 't1', assetDigest: 'sha-3-v1' },
    {
      shotId: 'shot-4',
      title: 'Weekday vs weekend',
      durationMs: 13000,
      activeTakeId: 't1',
      assetDigest: 'sha-4',
      captions: [
        { id: 'cap-4-1', text: 'Manual edited caption', localStartMs: 2000, localEndMs: 5000, manualOffsetY: -40 },
      ],
      comments: [
        { id: 'cmt-4-1', localTimeMs: 6000, text: 'Check contrast here' },
      ],
    },
    { shotId: 'shot-5', title: 'Save and close', durationMs: 11000, activeTakeId: 't1', assetDigest: 'sha-5', locked: true },
  ];
  const derived = recomputeTimelineOffsets(baseShots);
  return {
    projectId: 'dayboard-v4',
    revision: 1,
    totalDurationMs: derived.totalDurationMs,
    shots: derived.shots,
  };
}

test('X2: Dayboard shot 3 swap 60s -> 62s -> 60s shifts downstream shots and preserves shot 4 manual edits', () => {
  const initial = makeDayboardTimeline();
  assert.equal(initial.totalDurationMs, 60_000);
  assert.equal(initial.shots[3].startMs, 36_000);
  assert.equal(initial.shots[3].comments[0].globalTimeMs, 42_000);

  // Swap shot 3 from 20s to 22s
  const swapped = applyShotTakeSwap(initial, {
    shotId: 'shot-3',
    takeId: 't2',
    effectiveDurationMs: 22_000,
    assetDigest: 'sha-3-v2',
    baseRevision: 1,
  });
  assert.equal(swapped.ok, true);
  assert.equal(swapped.timeline.revision, 2);
  assert.equal(swapped.timeline.totalDurationMs, 62_000);

  // Shot 4 shifts 36..49s -> 38..51s; relative manual caption & comment shift cleanly
  const shot4 = swapped.timeline.shots[3];
  assert.equal(shot4.startMs, 38_000);
  assert.equal(shot4.endMs, 51_000);
  assert.equal(shot4.captions[0].manualOffsetY, -40);
  assert.equal(shot4.captions[0].globalStartMs, 40_000);
  assert.equal(shot4.comments[0].globalTimeMs, 44_000);

  // Shot 5 shifts 49..60s -> 51..62s and stays locked
  const shot5 = swapped.timeline.shots[4];
  assert.equal(shot5.startMs, 51_000);
  assert.equal(shot5.endMs, 62_000);
  assert.equal(shot5.locked, true);

  // Stale baseRevision is rejected
  const stale = applyShotTakeSwap(swapped.timeline, {
    shotId: 'shot-3',
    takeId: 't3',
    effectiveDurationMs: 19_000,
    assetDigest: 'sha-3-v3',
    baseRevision: 1,
  });
  assert.equal(stale.ok, false);
  assert.equal(stale.error, 'REVISION_CONFLICT');

  // Revert shot 3 back to 20s -> total returns to 60s, shot 4 comment returns to 42s
  const reverted = revertShotTakeSwap(swapped.timeline, { shotId: 'shot-3' });
  assert.equal(reverted.ok, true);
  assert.equal(reverted.timeline.totalDurationMs, 60_000);
  assert.equal(reverted.timeline.shots[2].activeTakeId, 't1');
  assert.equal(reverted.timeline.shots[3].comments[0].globalTimeMs, 42_000);
});

test('X3: Privacy delivery gate blocks unbaked masks, cuts, or portrait removal for external tiers', () => {
  const localOk = evaluatePrivacyDeliveryGate({
    deliveryTier: 'local-author',
    privacyAudit: { unbakedMasks: 2, unbakedCuts: 1, unbakedPortraitRemoval: true },
  });
  assert.equal(localOk.allowed, true);

  const blocked = evaluatePrivacyDeliveryGate({
    deliveryTier: 'external-editable',
    privacyAudit: { unbakedMasks: 1, unbakedCuts: 2, unbakedPortraitRemoval: true },
  });
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.reasons.length, 3);
  assert.equal(blocked.recoveryAction, 'return-to-capture-bake-safe-copy');

  const timeline = makeDayboardTimeline();
  const handoffBlocked = applyShotTakeSwap(timeline, {
    shotId: 'shot-3',
    takeId: 't2',
    effectiveDurationMs: 22_000,
    assetDigest: 'sha-3-v2',
    baseRevision: 1,
    deliveryTier: 'external-editable',
    privacyAudit: { unbakedMasks: 1 },
  });
  assert.equal(handoffBlocked.ok, false);
  assert.equal(handoffBlocked.error, 'PRIVACY_DELIVERY_BLOCKED');

  const safeExternal = applyShotTakeSwap(timeline, {
    shotId: 'shot-3',
    takeId: 't2-safe',
    effectiveDurationMs: 22_000,
    assetDigest: 'sha-3-v2-safe',
    baseRevision: 1,
    deliveryTier: 'external-editable',
    privacyAudit: { unbakedMasks: 0, unbakedCuts: 0, unbakedPortraitRemoval: false },
  });
  assert.equal(safeExternal.ok, true);
});
