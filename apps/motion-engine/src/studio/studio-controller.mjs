/**
 * V4-6 Local Web Studio Controller (M5).
 * Provides revision-checked direct canvas/object editing, instant undo/redo,
 * and field-level conflict detection + selective merge for AI proposals.
 */

export function createStudioController(initialTimeline) {
  let state = {
    revision: Number(initialTimeline?.revision) || 1,
    timeline: structuredClone(initialTimeline),
  };
  const fieldAudit = new Map(); // `${shotId}:${objectId}:${field}` -> revision
  const undoStack = [];
  const redoStack = [];
  const proposals = new Map();
  let proposalSeq = 1;

  function findObject(timeline, shotId, objectId) {
    const shot = (timeline.shots || []).find((s) => s.shotId === shotId);
    if (!shot) return { shot: null, obj: null };
    const collections = [shot.captions, shot.overlays, shot.objects];
    for (const col of collections) {
      if (!Array.isArray(col)) continue;
      const obj = col.find((o) => o.id === objectId);
      if (obj) return { shot, obj };
    }
    return { shot, obj: null };
  }

  function snapshot() {
    return {
      revision: state.revision,
      timeline: structuredClone(state.timeline),
      fieldAudit: new Map(fieldAudit),
    };
  }

  function editObject(shotId, objectId, patch) {
    if (!patch || typeof patch !== 'object') {
      return { ok: false, error: 'INVALID_PATCH' };
    }
    const { obj } = findObject(state.timeline, shotId, objectId);
    if (!obj) {
      return { ok: false, error: 'OBJECT_NOT_FOUND', shotId, objectId };
    }
    undoStack.push(snapshot());
    redoStack.length = 0;

    state.revision += 1;
    for (const [key, value] of Object.entries(patch)) {
      obj[key] = value;
      fieldAudit.set(`${shotId}:${objectId}:${key}`, state.revision);
    }
    state.timeline.revision = state.revision;
    return { ok: true, revision: state.revision, object: structuredClone(obj) };
  }

  function undo() {
    if (undoStack.length === 0) {
      return { ok: false, error: 'NOTHING_TO_UNDO', revision: state.revision };
    }
    redoStack.push(snapshot());
    const prev = undoStack.pop();
    state = { revision: prev.revision, timeline: prev.timeline };
    fieldAudit.clear();
    for (const [k, v] of prev.fieldAudit.entries()) fieldAudit.set(k, v);
    return { ok: true, revision: state.revision, timeline: structuredClone(state.timeline) };
  }

  function redo() {
    if (redoStack.length === 0) {
      return { ok: false, error: 'NOTHING_TO_REDO', revision: state.revision };
    }
    undoStack.push(snapshot());
    const next = redoStack.pop();
    state = { revision: next.revision, timeline: next.timeline };
    fieldAudit.clear();
    for (const [k, v] of next.fieldAudit.entries()) fieldAudit.set(k, v);
    return { ok: true, revision: state.revision, timeline: structuredClone(state.timeline) };
  }

  function evaluateConflicts({ baseRevision, shotId, objectId, patch }) {
    const { obj } = findObject(state.timeline, shotId, objectId);
    if (!obj) {
      return { ok: false, error: 'OBJECT_NOT_FOUND', shotId, objectId };
    }
    const conflicts = [];
    const nonConflictingPatch = {};

    for (const [key, value] of Object.entries(patch || {})) {
      const lastRev = fieldAudit.get(`${shotId}:${objectId}:${key}`) || 0;
      if (obj.locked === true) {
        conflicts.push({ field: key, reason: 'OBJECT_LOCKED', currentValue: obj[key], proposedValue: value });
      } else if (baseRevision < lastRev) {
        conflicts.push({
          field: key,
          reason: 'MODIFIED_SINCE_BASE_REVISION',
          lastEditedRevision: lastRev,
          currentValue: obj[key],
          proposedValue: value,
        });
      } else {
        nonConflictingPatch[key] = value;
      }
    }
    return { ok: true, conflicts, nonConflictingPatch };
  }

  function proposePatch({ baseRevision, shotId, objectId, patch, source = 'ai' }) {
    const evaluated = evaluateConflicts({ baseRevision, shotId, objectId, patch });
    if (!evaluated.ok) return evaluated;
    const { conflicts, nonConflictingPatch } = evaluated;

    const proposalId = `prop-${proposalSeq++}`;
    const record = {
      proposalId,
      baseRevision,
      shotId,
      objectId,
      source,
      fullPatch: structuredClone(patch),
      nonConflictingPatch,
      conflicts,
    };
    proposals.set(proposalId, record);

    return {
      ok: true,
      proposalId,
      hasConflicts: conflicts.length > 0,
      conflicts,
      nonConflictingPatch,
    };
  }

  function applyProposal(proposalId, { mode = 'non-conflicting-only' } = {}) {
    const record = proposals.get(proposalId);
    if (!record) return { ok: false, error: 'PROPOSAL_NOT_FOUND' };
    proposals.delete(proposalId);

    if (mode === 'abort') {
      return { ok: true, aborted: true, revision: state.revision };
    }

    // Re-evaluate conflicts against live state so manual edits made after proposePatch are never overwritten
    const liveEval = evaluateConflicts({
      baseRevision: record.baseRevision,
      shotId: record.shotId,
      objectId: record.objectId,
      patch: record.fullPatch,
    });
    if (!liveEval.ok) return liveEval;

    const patchToApply = mode === 'force-all' ? record.fullPatch : liveEval.nonConflictingPatch;
    const skippedConflicts = mode === 'force-all' ? [] : liveEval.conflicts.map((c) => c.field);
    if (Object.keys(patchToApply).length === 0) {
      return { ok: true, appliedFields: [], skippedConflicts, revision: state.revision };
    }
    const res = editObject(record.shotId, record.objectId, patchToApply);
    return {
      ...res,
      appliedFields: Object.keys(patchToApply),
      skippedConflicts,
    };
  }

  return {
    getState: () => ({ revision: state.revision, timeline: structuredClone(state.timeline) }),
    editObject,
    undo,
    redo,
    proposePatch,
    applyProposal,
  };
}
