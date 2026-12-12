import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { AUDIENCE_PROFILES, projectKey } from '../core/model.js';
import { redactMetadata } from '../core/privacy-metadata.js';
import { resolveGenre } from './genre-resolver.mjs';

export const decisionKinds = ['duration', 'direction', 'content', 'style'];
const text = value => typeof value === 'string' && value.trim().length > 0;
const unique = (items, valid) => Array.isArray(items) && items.length && items.every(valid) && new Set(items).size === items.length;
export function newCreative() {
  return { schema: 'creative/1', decisions: Object.fromEntries(decisionKinds.map(k => [k, { status: 'pending', revision: 0, candidates: [] }])) };
}
export function selected(creative, kind) {
  const decision = creative?.decisions[kind];
  return decision?.status === 'selected' ? decision.candidates.find(c => c.id === decision.selectedId) : undefined;
}
function dependency(state, kind) {
  const inputs = [state.projectId, state.genreId, kind];
  if (kind === 'content') inputs.push(selected(state.creative, 'direction'), selected(state.creative, 'duration'));
  return 'sha256:' + createHash('sha256').update(JSON.stringify(inputs)).digest('hex');
}
function checkCandidate(kind, c, state) {
  if (!projectKey(c?.id)) throw new Error('Invalid candidate id.');
  switch (kind) {
    case 'duration':
      if (!Number.isFinite(c.durationTargetSec) || c.durationTargetSec <= 0 || c.durationTargetSec > 1800) throw new Error('Invalid durationTargetSec.');
      break;
    case 'direction':
      if (!text(c.topic) || !text(c.keyQuestion) || !AUDIENCE_PROFILES.includes(c.audience)) throw new Error('Direction needs topic, keyQuestion and audience.');
      break;
    case 'style':
      if (!resolveGenre(state.genreId).subStyles.includes(c.subStyle)) throw new Error('Invalid genre subStyle.');
      break;
    case 'content': {
      const beats = c.beats;
      if (!Array.isArray(beats) || !unique(beats.map(b => b?.id), projectKey) || !unique(beats.flatMap(b => b.blockIds), projectKey)) throw new Error('Require unique beat ids and blockIds.');
      for (const b of beats) {
        if (!unique(b.blockIds, projectKey) || !unique(b.factRefs, text) || !Number.isInteger(b.minMs) || b.minMs < 0 ||
            !Number.isInteger(b.maxMs) || b.maxMs < Math.max(1, b.minMs)) throw new Error('Invalid beat bindings or budget: ' + b.id);
      }
      break;
    }
  }
}
function checkContentBudget(state, c) {
  const target = selected(state.creative, 'duration')?.durationTargetSec * 1000;
  if (!target || !selected(state.creative, 'direction')) throw new Error('Select duration and direction before content.');
  if (c.beats.reduce((n,b) => n+b.minMs, 0) > target || c.beats.reduce((n,b) => n+b.maxMs, 0) < target) throw new Error('Beat budgets cannot cover target duration.');
}
export function validateCreative(state) {
  if (!Object.hasOwn(state, 'creative')) return;
  const record = state.creative;
  if (record?.schema !== 'creative/1') throw new Error('Unknown creative schema.');
  for (const kind of decisionKinds) {
    const d = record.decisions?.[kind];
    if (!Number.isInteger(d?.revision) || d.revision < 0 || !['pending','proposed','selected','withdrawn','stale'].includes(d.status) ||
        !Array.isArray(d.candidates) || (d.status !== 'pending' && (!text(d.note) || !unique(d.candidates.map(c => c?.id), projectKey)))) throw new Error('Invalid creative decision: ' + kind);
    for (const c of d.candidates) checkCandidate(kind, c, state);
    if (d.status === 'selected') {
      const c = selected(record, kind);
      if (!c || d.dependencyHash !== dependency(state, kind)) throw new Error('Stale creative selection: ' + kind);
      if (kind === 'content') checkContentBudget(state, c);
    }
  }
}

// A selection changes the inputs to the existing gates. It never approves one.
export function reviseCreative(state, options) {
  const { kind, action, selectedId, confirmed } = options;
  const note = redactMetadata(options.note?.trim());
  const record = state.creative;
  if (!record || !decisionKinds.includes(kind) || !['propose','select','withdraw'].includes(action) || !text(note)) throw new Error('Expected creative/1, decision kind, action and note.');
  if (action !== 'propose' && confirmed !== true) throw new Error('Require explicit user confirmation.');
  const old = record.decisions[kind];
  if (action === 'propose' && old.status === 'selected') throw new Error('Withdraw the current selection or explicitly select its replacement.');
  const candidates = action === 'withdraw' ? old.candidates : redactMetadata(options.candidates ?? old.candidates);
  if (!Array.isArray(candidates) || !unique(candidates.map(c => c?.id), projectKey)) throw new Error('Provide distinct candidates.');
  for (const c of candidates) checkCandidate(kind, c, state);
  const status = { propose: 'proposed', select: 'selected', withdraw: 'withdrawn' }[action];
  const next = { status, revision: old.revision, candidates, note, dependencyHash: dependency(state, kind) };
  if (action === 'select') {
    const candidate = candidates.find(c => c.id === selectedId);
    if (!candidate) throw new Error('Select an existing candidate.');
    if (kind === 'content') checkContentBudget(state, candidate);
    next.selectedId = selectedId;
  }
  if (isDeepStrictEqual(old, next)) return { changed: false };
  const before = selected(record, kind), content = selected(record, 'content');
  next.revision++;
  record.decisions[kind] = next;
  if (isDeepStrictEqual(before, selected(record, kind))) return { changed: true };
  if (content && ['duration','direction'].includes(kind)) {
    const d = record.decisions.content;
    d.status = 'stale';
    d.revision++;
  }
  if (kind !== 'style') {
    const previous = content?.beats ?? [], current = selected(record, 'content')?.beats ?? [];
    const affected = [...previous, ...current].filter(b => !previous.some(p => isDeepStrictEqual(p,b)) || !current.some(n => isDeepStrictEqual(n,b)));
    record.rewriteBlockIds = [...new Set([...(record.rewriteBlockIds ?? []), ...affected.flatMap(b => b.blockIds)])];
  }
  return { changed: true, invalidateFrom: kind === 'content' ? 'G2' : 'G0' };
}

export function creativeBriefIssues(creative, brief) {
  if (!creative) return [];
  const issues = [];
  for (const [kind, keys] of [['duration',['durationTargetSec']], ['direction',['topic','audience','keyQuestion','outcome','visualMode']], ['style',['subStyle']]]) {
    const choice = selected(creative, kind);
    if (!choice && kind !== 'style') issues.push('Select creative ' + kind + ' first.');
    if (choice) for (const key of keys) if (choice[key] != null && choice[key] !== brief[key]) issues.push(`Creative ${kind} mismatch: ${key}`);
  }
  return issues;
}

export function narrativeIssues(creative, project, board) {
  if (!creative) return [];
  const content = selected(creative, 'content');
  if (!content) return ['Select creative content before G2.'];
  const issues = [], byBlock = new Map(), blocks = new Map(project.script.blocks.map(b => [b.id,b]));
  for (const beat of content.beats) {
    const refs = new Set();
    for (const id of beat.blockIds) {
      byBlock.set(id, beat);
      const block = blocks.get(id);
      if (!block || !block.factRefs?.some(f => beat.factRefs.includes(f))) issues.push(`${beat.id}: missing block or fact binding for ${id}.`);
      for (const ref of block?.factRefs ?? []) refs.add(ref);
    }
    for (const ref of beat.factRefs) if (!refs.has(ref)) issues.push(`${beat.id}: uncovered fact ${ref}.`);
  }
  for (const id of blocks.keys()) if (!byBlock.has(id)) issues.push('Unbound block: ' + id);
  if (!board || !Array.isArray(board.shots)) return issues;
  const ranges = [];
  let clock = 0;
  for (const shot of board.shots) {
    if (!Number.isInteger(shot?.durationMs) || shot.durationMs <= 0) continue;
    const beat = byBlock.get(shot.blockId);
    const label = `${shot.id} [${clock}-${clock + shot.durationMs}ms]`;
    if (!beat || shot.beatId !== beat.id) issues.push(`${label}: wrong beatId for ${shot.blockId}, expected ${beat?.id}.`);
    ranges.push({ beat, label, shot });
    clock += shot.durationMs;
  }
  const target = selected(creative, 'duration').durationTargetSec * 1000;
  if (Math.abs(clock - target) > 200) issues.push(`Duration: ${clock}ms vs target ${target}ms.`);
  for (const beat of content.beats) {
    const span = ranges.filter(row => row.beat === beat);
    const ms = span.reduce((sum,row) => sum + row.shot.durationMs, 0);
    for (const id of beat.blockIds) if (!span.some(row => row.shot.blockId === id)) issues.push(`${beat.id}: missing shot for ${id}.`);
    if (ms < beat.minMs || ms > beat.maxMs) {
      const affected = ms < beat.minMs ? ranges.filter(row => row.beat !== beat) : span;
      issues.push(`${beat.id}: ${ms}ms outside [${beat.minMs},${beat.maxMs}]ms. Review ${affected.map(r => r.label).join(', ')}.`);
    }
  }
  return issues;
}
