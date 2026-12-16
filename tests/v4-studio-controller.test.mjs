import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createStudioController } from '../apps/motion-engine/src/studio/studio-controller.mjs';

test('An old proposal cannot overwrite a manual edit after undo and branching on a composed caption', () => {
  const studio = createStudioController({
    segments: [{ id: 'seg-4', desktopShot: { shotId: 'take4' } }],
    captions: [{ id: 'cap4', sceneId: 'seg-4', y: 0 }],
  });
  const first = studio.editObject('take4', 'cap4', { y: 15 });
  const proposal = studio.proposePatch({ shotId: 'take4', objectId: 'cap4',
    baseRevision: first.revision, patch: { y: 33 } });
  studio.undo();
  assert.ok(studio.editObject('take4', 'cap4', { y: -50 }).revision > first.revision);
  assert.deepEqual(studio.applyProposal(proposal.proposalId).skippedConflicts, ['y']);
  assert.equal(studio.getState().timeline.captions[0].y, -50);
});

test('M5/V4-6: Direct caption move, undo, and selective AI conflict merge preserve user edits', () => {
  const studio = createStudioController({
    revision: 1,
    shots: [
      {
        shotId: 'shot-3',
        captions: [
          { id: 'cap-1', text: 'Save settings', offsetY: 0, locked: false },
        ],
      },
    ],
  });

  // 1. User moves caption upward to clear the Save button (revision 1 -> 2)
  const moved = studio.editObject('shot-3', 'cap-1', { offsetY: -48 });
  assert.equal(moved.ok, true);
  assert.equal(moved.revision, 2);
  assert.equal(moved.object.offsetY, -48);

  // 2. AI proposal arrives based on stale revision 1, changing BOTH text and offsetY
  const proposal = studio.proposePatch({
    baseRevision: 1,
    shotId: 'shot-3',
    objectId: 'cap-1',
    patch: { text: 'Click Save to confirm', offsetY: 0 },
  });
  assert.equal(proposal.ok, true);
  assert.equal(proposal.hasConflicts, true);
  assert.equal(proposal.conflicts.length, 1);
  assert.equal(proposal.conflicts[0].field, 'offsetY');
  assert.deepEqual(proposal.nonConflictingPatch, { text: 'Click Save to confirm' });

  // 3. User chooses "keep my position, only apply new text"
  const applied = studio.applyProposal(proposal.proposalId, { mode: 'non-conflicting-only' });
  assert.equal(applied.ok, true);
  assert.deepEqual(applied.appliedFields, ['text']);
  assert.deepEqual(applied.skippedConflicts, ['offsetY']);
  assert.equal(applied.object.text, 'Click Save to confirm');
  assert.equal(applied.object.offsetY, -48);

  // 4. Undo restores previous text while keeping offsetY = -48; second undo restores offsetY = 0
  const undo1 = studio.undo();
  assert.equal(undo1.timeline.shots[0].captions[0].text, 'Save settings');
  assert.equal(undo1.timeline.shots[0].captions[0].offsetY, -48);

  const undo2 = studio.undo();
  assert.equal(undo2.timeline.shots[0].captions[0].offsetY, 0);
});
