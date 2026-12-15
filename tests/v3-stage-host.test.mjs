import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { startStageHost } from '../apps/motion-engine/src/render/stage-host.mjs';

test('ClickMotion stage streams inclusive ranges and preserves full GET and HEAD metadata', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'stage-range-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = join(root, 'sample.wav');
  writeFileSync(file, '0123456789');
  writeFileSync(join(root, 'empty.cvf'), '');
  const host = await startStageHost({ cvcapMounts: { demo: root }, assetMounts: { sound: file } });
  t.after(() => host.close());
  const stage = new URL(host.stageUrl);
  assert.equal(stage.hostname, '127.0.0.1');
  assert.ok(+stage.port >= 49152 && +stage.port <= 65535);
  const url = host.baseUrl + '/assets/sound';
  const get = (range) => fetch(url, { headers: { Range: range } });

  for (const [range, expected, body] of [
    ['bytes=2-4', '2-4', '234'], ['bytes=5-', '5-9', '56789'], ['BYTES=-3', '7-9', '789'],
    ['bytes=9-4294967296', '9-9', '9'], ['bytes=-20', '0-9', '0123456789'], ['bytes=0-0', '0-0', '0'],
  ]) {
    const response = await get(range);
    assert.equal(response.status, 206, range);
    assert.equal(response.headers.get('content-type'), 'audio/wav');
    assert.equal(response.headers.get('accept-ranges'), 'bytes');
    assert.equal(response.headers.get('content-range'), `bytes ${expected}/10`);
    assert.equal(response.headers.get('content-length'), String(body.length));
    assert.equal(response.headers.get('access-control-allow-origin'), '*');
    assert.match(response.headers.get('access-control-expose-headers'), /Content-Range/);
    assert.equal(await response.text(), body);
  }
  for (const headers of [{}, { Range: 'bytes=0-1,4-5' }, { Range: 'items=0-1' },
    { Range: 'bytes=1-3', 'If-Range': '"stale"' }]) {
    const response = await fetch(url, { headers });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-range'), null);
    assert.equal(response.headers.get('content-length'), '10');
    assert.equal(await response.text(), '0123456789');
  }
  const head = await fetch(url, { method: 'HEAD', headers: { Range: 'bytes=0-1' } });
  assert.equal(head.status, 200);
  assert.equal(head.headers.get('accept-ranges'), 'bytes');
  assert.equal(head.headers.get('content-length'), '10');
  assert.equal(await head.text(), '');
  const preflight = await fetch(url, { method: 'OPTIONS' });
  assert.equal(preflight.status, 204);
  assert.match(preflight.headers.get('access-control-allow-headers'), /Range/);

  for (const value of ['10-', '4294967296-', '3-2', '-0', '-', '1', '1-2-3', 'a-5']) {
    const response = await get('bytes=' + value);
    assert.equal(response.status, 416, value);
    assert.equal(response.headers.get('content-range'), 'bytes */10');
    assert.equal(response.headers.get('content-length'), '0');
    assert.equal(await response.text(), '');
  }
  const emptyUrl = host.baseUrl + '/cvcap/demo/empty.cvf';
  const empty = await fetch(emptyUrl);
  assert.equal(empty.status, 200);
  assert.equal(await empty.text(), '');
  const invalid = await fetch(emptyUrl, { headers: { Range: 'bytes=0-' } });
  assert.equal(invalid.status, 416);
  assert.equal(invalid.headers.get('content-range'), 'bytes */0');
  const missing = await fetch(host.baseUrl + '/cvcap/demo/missing.cvf', { headers: { Range: 'bytes=0-' } });
  assert.equal(missing.status, 404);
});
