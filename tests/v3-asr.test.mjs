import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { applyPauses, applyTranscript, toggleWord, wordCutState } from '../apps/capture-studio/ui/src/speech.js';

const cue = { id: 'word', word: '试', startMs: 110, endMs: 130 };
const manual = { id: 'manual', reason: 'manual', startMs: 300, endMs: 450 };
const pause = { id: 's', reason: 'silence', startMs: 550, endMs: 1050 };
const edit = { cuts: [manual], captions: { style: 'apple-glass', cues: [cue] }, zooms: [{ id: 'latest' }] };

test('Delayed ASR results preserve current styles, manual edits and history', () => {
  const changed = toggleWord(edit, cue);
  const next = applyTranscript(changed, [{ ...cue, word: '是' }]);
  assert.equal(next.captions.style, 'apple-glass');
  assert.equal(next.captions.cues[0].word, '是');
  assert.equal(edit.captions.cues[0].word, '试');
  assert.equal(next.zooms, edit.zooms);
  assert.equal(next.cuts, changed.cuts);
  assert.equal(applyTranscript(next, []), next);
  const trimmed = applyPauses(next, [pause, { ...manual, id: 'stale' }]);
  assert.deepEqual(trimmed.cuts, [...changed.cuts, pause]);
  assert.equal(applyPauses(trimmed, [pause]), trimmed);
  assert.deepEqual(applyPauses(trimmed, []).cuts, changed.cuts);
});

test('Short adjacent words toggle independently and cannot remove unrelated cuts', () => {
  const other = { ...cue, id: 'other', startMs: 130, endMs: 150 };
  const first = toggleWord(edit, cue);
  assert.equal(wordCutState(first.cuts, other), 'active');
  const both = toggleWord(first, other);
  assert.equal(wordCutState(both.cuts, other), 'cut');
  assert.deepEqual(toggleWord(both, other), first);
  assert.deepEqual(toggleWord(first, cue), edit);
  const covered = { ...edit, cuts: [{ ...manual, startMs: 110, endMs: 130 }] };
  assert.equal(wordCutState(covered.cuts, cue), 'covered');
  assert.equal(toggleWord(covered, cue), covered);
});

test('Offline speech commands are registered and limited to the main window', () => {
  const read = (file) => readFileSync(new URL('../apps/capture-studio/src-tauri/' + file, import.meta.url), 'utf8');
  const main = JSON.parse(read('capabilities/main.json'));
  assert.deepEqual(main.windows, ['main']);
  for (const name of ['capture_asr_status', 'capture_download_asr_model', 'capture_transcribe_audio', 'capture_auto_trim_silences']) {
    assert.ok(read('build.rs').includes('"' + name + '"'));
    assert.ok(read('src/lib.rs').includes('asr::' + name));
    assert.ok(main.permissions.includes('allow-' + name.replaceAll('_', '-')));
  }
});
