/**
 * V4-6 Local Web Studio Controller (M5).
 * Provides revision-checked direct canvas/object editing, instant undo/redo,
 * and field-level conflict detection + selective merge for AI proposals.
 */

import {definition} from './motion.js';
import {assignLayer} from './components.js';
import {reconcileCuts} from './sequence.js';

export function createStudioController(initialTimeline, { saved, validate = () => {}, limit = 80 } = {}) {
  let state = {
    revision: Number(initialTimeline?.revision) || 1,
    timeline: structuredClone(initialTimeline),
  };
  const unpack = item => ({ ...item, fieldAudit:new Map(item.fieldAudit) });
  const pack = item => ({ ...item, fieldAudit:[...item.fieldAudit] });
  validate(state.timeline);
  const fieldAudit = new Map(saved?.fieldAudit); // `${shotId}:${objectId}:${field}` -> revision
  const undoStack = (saved?.undo || []).map(unpack);
  const redoStack = (saved?.redo || []).map(unpack);
  for (const item of [...undoStack,...redoStack]) validate(item.timeline);
  const proposals = new Map();
  let proposalSeq = 1;

  function findObject(timeline, shotId, objectId) {
    const shot = (timeline.shots || timeline.segments || []).find(
      s => (s.desktopShot?.shotId || s.shotId || s.props?.shotId || s.id) === shotId,
    );
    if (!shot) return { shot: null, obj: null };
    const globalCues = timeline.captions?.filter(c =>
      shot.id && (c.sceneId === shot.id || c.segmentId === shot.id));
    const collections = [shot.captions, shot.overlays, shot.objects, globalCues];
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

  // Keep the active clip in saved undo snapshots without spending an undo
  // step on navigation. The revision still guards cross-window saves.
  function focus(id){
    const s=state.timeline.sequence;
    if(!s||s.focus===id)return;
    const next={...state.timeline,sequence:{...s,focus:id},revision:state.revision+1};
    validate(next);
    state={timeline:next,revision:next.revision};
  }

  function change(transform) {
    const next = structuredClone(state.timeline);
    transform(next);
    if(state.timeline.schema==='clickmotion.project/1')reconcileCuts(state.timeline,next);
    next.revision = state.revision + 1;
    validate(next);
    undoStack.push(snapshot());
    // Structural edits can also change object properties. Keep the same
    // per-field conflict checks when a component updates in a transaction.
    if(next.schema==='clickmotion.project/1'){
      for(const i of next.series?.instances||[]){
        const old=state.timeline.series?.instances.find(p=>p.id===i.id);
        for(const [k,v] of Object.entries(i.params))
          if(old?.params[k]!==v)fieldAudit.set('param:'+i.id+':'+k,next.revision);
      }
      const prior=new Map(state.timeline.shots[0].objects.map(o=>[o.id,o]));
      for(const o of next.shots[0].objects){
        const old=prior.get(o.id);
        if(o.kind==='component'){
          const d=definition(next,o);
          const changed=old?.motion!==o.motion||definition(state.timeline,old)?.version!==d.version;
          for(const k of Object.keys(d.inputs)){
            const token='main:'+o.id+':
          }
        }
        for(const k of new Set([...Object.keys(old||{}),...Object.keys(o)])){
          if(JSON.stringify(old?.[k])!==JSON.stringify(o[k]))fieldAudit.set(`main:${o.id}:${k}`,next.revision);
        }
      }
    }
    if (undoStack.length > limit) undoStack.shift();
    redoStack.length = 0;
    state = { revision:next.revision, timeline:next };
    return state.revision;
  }

  function editObject(shotId, objectId, patch) {
    if (!patch || typeof patch !== 'object') {
      return { ok: false, error: 'INVALID_PATCH' };
    }
    const { obj } = findObject(state.timeline, shotId, objectId);
    if (!obj) {
      return { ok: false, error: 'OBJECT_NOT_FOUND', shotId, objectId };
    }
    if (Object.keys(patch).some(k => ['id','kind','__proto__','constructor','prototype'].includes(k)))
      return { ok:false, error:'INVALID_FIELD' };
    change(next => {
      const target=findObject(next,shotId,objectId).obj;
      if(next.schema==='clickmotion.project/1')assignLayer(next,target,patch);
      else Object.assign(target,structuredClone(patch));
    });
    for (const key of Object.keys(patch)) fieldAudit.set(`${shotId}:${objectId}:${key}`, state.revision);
    return { ok:true, revision:state.revision, object:structuredClone(findObject(state.timeline,shotId,objectId).obj) };
  }

  function restore(snapshot) {
    const revision = state.revision + 1;
    for (const key of new Set([...fieldAudit.keys(), ...snapshot.fieldAudit.keys()])) {
      if (fieldAudit.get(key) !== snapshot.fieldAudit.get(key)) fieldAudit.set(key, revision);
    }
    state = { revision, timeline: { ...snapshot.timeline, revision } };
  }

  function undo() {
    if (undoStack.length === 0) {
      return { ok: false, error: 'NOTHING_TO_UNDO', revision: state.revision };
    }
    redoStack.push(snapshot());
    restore(undoStack.pop());
    return { ok: true, revision: state.revision, timeline: structuredClone(state.timeline) };
  }

  function redo() {
    if (redoStack.length === 0) {
      return { ok: false, error: 'NOTHING_TO_REDO', revision: state.revision };
    }
    undoStack.push(snapshot());
    restore(redoStack.pop());
    return { ok: true, revision: state.revision, timeline: structuredClone(state.timeline) };
  }

  function evaluateConflicts({ baseRevision, shotId, objectId, patch }) {
    const { obj } = findObject(state.timeline, shotId, objectId);
    if (!obj) {
      return { ok: false, error: 'OBJECT_NOT_FOUND', shotId, objectId };
    }
    if (!Number.isSafeInteger(baseRevision) || baseRevision < 1 || baseRevision > state.revision)
      return { ok:false, error:'INVALID_BASE_REVISION' };
    const conflicts = [];
    const nonConflictingPatch = {};

    for (const [key, value] of Object.entries(patch || {})) {
      const lastRev = fieldAudit.get(`${shotId}:${objectId}:${key}`) || 0;
      if (['locked','id','kind','constructor','__proto__','prototype'].includes(key) || obj.locked === true) {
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

    const patchToApply = liveEval.nonConflictingPatch;
    const skippedConflicts = liveEval.conflicts.map((c) => c.field);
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
    validate,
    fieldRevision: key => fieldAudit.get(key) || 0,
    focus,
    historyStatus: () => ({canUndo:!!undoStack.length,canRedo:!!redoStack.length}),
    serialize: () => structuredClone({ ...pack(snapshot()), undo:undoStack.map(pack), redo:redoStack.map(pack) }),
    change,
    getState: () => ({ revision: state.revision, timeline: structuredClone(state.timeline) }),
    editObject,
    undo,
    redo,
    proposePatch,
    applyProposal,
  };
}+k;
            if(changed||old.params[k]!==o.params[k]||old.authored?.[k]!==o.authored?.[k])fieldAudit.set(token,next.revision);
            for(const aspect of ['landscape','portrait']){
              if(old?.byFormat?.[aspect]?.[k]!==o.byFormat?.[aspect]?.[k])fieldAudit.set(token+':'+aspect,next.revision);
            }
          }
        }
        for(const k of new Set([...Object.keys(old||{}),...Object.keys(o)])){
          if(JSON.stringify(old?.[k])!==JSON.stringify(o[k]))fieldAudit.set(`main:${o.id}:${k}`,next.revision);
        }
      }
    }
    if (undoStack.length > limit) undoStack.shift();
    redoStack.length = 0;
    state = { revision:next.revision, timeline:next };
    return state.revision;
  }

  function editObject(shotId, objectId, patch) {
    if (!patch || typeof patch !== 'object') {
      return { ok: false, error: 'INVALID_PATCH' };
    }
    const { obj } = findObject(state.timeline, shotId, objectId);
    if (!obj) {
      return { ok: false, error: 'OBJECT_NOT_FOUND', shotId, objectId };
    }
    if (Object.keys(patch).some(k => ['id','kind','__proto__','constructor','prototype'].includes(k)))
      return { ok:false, error:'INVALID_FIELD' };
    change(next => {
      const target=findObject(next,shotId,objectId).obj;
      if(next.schema==='clickmotion.project/1')assignLayer(next,target,patch);
      else Object.assign(target,structuredClone(patch));
    });
    for (const key of Object.keys(patch)) fieldAudit.set(`${shotId}:${objectId}:${key}`, state.revision);
    return { ok:true, revision:state.revision, object:structuredClone(findObject(state.timeline,shotId,objectId).obj) };
  }

  function restore(snapshot) {
    const revision = state.revision + 1;
    for (const key of new Set([...fieldAudit.keys(), ...snapshot.fieldAudit.keys()])) {
      if (fieldAudit.get(key) !== snapshot.fieldAudit.get(key)) fieldAudit.set(key, revision);
    }
    state = { revision, timeline: { ...snapshot.timeline, revision } };
  }

  function undo() {
    if (undoStack.length === 0) {
      return { ok: false, error: 'NOTHING_TO_UNDO', revision: state.revision };
    }
    redoStack.push(snapshot());
    restore(undoStack.pop());
    return { ok: true, revision: state.revision, timeline: structuredClone(state.timeline) };
  }

  function redo() {
    if (redoStack.length === 0) {
      return { ok: false, error: 'NOTHING_TO_REDO', revision: state.revision };
    }
    undoStack.push(snapshot());
    restore(redoStack.pop());
    return { ok: true, revision: state.revision, timeline: structuredClone(state.timeline) };
  }

  function evaluateConflicts({ baseRevision, shotId, objectId, patch }) {
    const { obj } = findObject(state.timeline, shotId, objectId);
    if (!obj) {
      return { ok: false, error: 'OBJECT_NOT_FOUND', shotId, objectId };
    }
    if (!Number.isSafeInteger(baseRevision) || baseRevision < 1 || baseRevision > state.revision)
      return { ok:false, error:'INVALID_BASE_REVISION' };
    const conflicts = [];
    const nonConflictingPatch = {};

    for (const [key, value] of Object.entries(patch || {})) {
      const lastRev = fieldAudit.get(`${shotId}:${objectId}:${key}`) || 0;
      if (['locked','id','kind','constructor','__proto__','prototype'].includes(key) || obj.locked === true) {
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

    const patchToApply = liveEval.nonConflictingPatch;
    const skippedConflicts = liveEval.conflicts.map((c) => c.field);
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
    validate,
    fieldRevision: key => fieldAudit.get(key) || 0,
    focus,
    historyStatus: () => ({canUndo:!!undoStack.length,canRedo:!!redoStack.length}),
    serialize: () => structuredClone({ ...pack(snapshot()), undo:undoStack.map(pack), redo:redoStack.map(pack) }),
    change,
    getState: () => ({ revision: state.revision, timeline: structuredClone(state.timeline) }),
    editObject,
    undo,
    redo,
    proposePatch,
    applyProposal,
  };
}
