import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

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
