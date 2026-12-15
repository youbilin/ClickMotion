import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { disallowedMedia, mediaNoticesErrors, sameNames } from '../scripts/capture-compliance.mjs';

test('desktop packaging rejects incompatible codec and linkage choices', () => {
  for (const value of ['ffmpeg-win64-gpl-shared', '--enable-libx264', 'x265.dll',
    'libfdk-aac', '--enable-nonfree', '--enable-version3', '--enable-static', 'FFmpeg-GPLv3.exe']) {
    assert.ok(disallowedMedia(value), value);
  }
  assert.ok(!disallowedMedia('--disable-gpl --disable-nonfree --disable-static --enable-shared LGPL-2.1'));
});

test('desktop media notices require the actual license and FFmpeg source digest', () => {
  const base = 'apps/capture-studio/src-tauri/';
  const notice = readFileSync(base + 'THIRD_PARTY_NOTICES.md', 'utf8');
  const license = readFileSync(base + 'licenses/LGPL-2.1.txt', 'utf8');
  assert.deepEqual(mediaNoticesErrors(notice, license), []);
  for (const broken of ['', notice.replace(/\b[0-9a-f]{64}\b/, 'abc'), notice.replace('ffmpeg.org', 'example.org')]) {
    assert.ok(mediaNoticesErrors(broken, license).length);
  }
  assert.ok(mediaNoticesErrors(notice, 'LGPL 2.1').length);
  assert.ok(!sameNames(['a', 'a'], ['a', 'b']));
  assert.ok(sameNames(['b', 'a'], ['a', 'b']));
});
