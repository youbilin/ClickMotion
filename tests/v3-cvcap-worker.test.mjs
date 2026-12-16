import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { launchBrowser } from '../apps/motion-engine/src/render/browser.mjs';
import { startStageHost } from '../apps/motion-engine/src/render/stage-host.mjs';
import {
  CvcapWriter, decodeIndexRecords, openCvcap, openCvcapFromBaseUrl, openCvcapFromBlob, validateCvcap,
} from '../packages/cvcap/index.js';

async function makePackage(encoding = 'cvf-tile-qoi', extraDelta = false) {
  const root = mkdtempSync(join(tmpdir(), 'cvcap-worker-'));
  const pkgDir = join(root, 'sample.cvcap');
  const width = 80;
  const height = 48;
  const first = new Uint8Array(width * height * 4);
  for (let i = 0; i < first.length; i += 4) {
    first[i] = (i / 4) & 255;
    first[i + 1] = 70;
    first[i + 2] = 190;
    first[i + 3] = 255;
  }
  const second = new Uint8Array(first);
  second[(17 * width + 29) * 4 + 1] ^= 0xff;
  const third = Uint8Array.from(first, (value, index) => index % 4 === 3 ? 255 : 255 - value);
  const fourth = new Uint8Array(third);
  fourth[(21 * width + 31) * 4 + 2] ^= 0xff;
  fourth[fourth.length - 4] ^= 0xff; // Also cover the partial bottom-right tile.
  const writer = new CvcapWriter(pkgDir, {
    id: 'worker_fixture', width, height, nominalFps: 30, encoding, tileSize: 32,
    keyframeIntervalMs: 250,
  });
  await writer.writeFrame(0, first);
  await writer.writeFrame(33, second);
  await writer.writeFrame(300, third);
  await writer.writeFrame(333, fourth);
  await writer.writeFrame(366, fourth);
  if (extraDelta) {
    const fifth = new Uint8Array(fourth);
    fifth[40 * 4] ^= 0xff;
    fifth[0] ^= 0xff;
    await writer.writeFrame(399, fifth);
  }
  await writer.finish({ durationMs: 400 });

  return {
    root,
    pkgDir,
    first,
    expected: fourth,
    options: {
      manifest: readFileSync(join(pkgDir, 'manifest.json'), 'utf8'),
      framesIdx: readFileSync(join(pkgDir, 'screen', 'frames.idx')),
      screenCvf: readFileSync(join(pkgDir, 'screen', 'screen.cvf')),
    },
  };
}

function packageFetch({ manifest, framesIdx }, streamResponse) {
  return async (url, options) => {
    if (url.endsWith('/manifest.json')) return new Response(manifest);
    if (url.endsWith('/frames.idx')) return new Response(framesIdx);
    if (url.endsWith('/screen.cvf')) return streamResponse(options);
    return new Response('', { status: 404 });
  };
}

test('Capture rejects missing or invalid edits before preview and preserves legacy masks', async t => {
  const { root, pkgDir, options } = await makePackage();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const manifest = JSON.parse(options.manifest);
  const recipe = JSON.parse(readFileSync(join(pkgDir, 'edit.json')));
  const mask = { id: 'm', x: 0.1, y: 0.3, w: 0.2, h: 0.4, mode: 'solid', startMs: 0, endMs: 400 };
  recipe.redactions = [mask];
  recipe.cameraPip = { enabled: true, backgroundMode: 'blur' };
  const openHttp = (body, status = 200) => {
    const fetch = packageFetch({ ...options, manifest: JSON.stringify(manifest) }, () => new Response(options.screenCvf));
    return openCvcapFromBaseUrl('http://localhost/pkg/demo', {
      strictEdit: true,
      fetch: (url, opts) => url.endsWith('/' + (manifest.tracks.edit ?? 'edit.json'))
        ? new Response(body, { status }) : fetch(url, opts),
    });
  };
  const openBlob = editJson => openCvcapFromBlob({
    ...options, manifest, screenCvf: new Blob([options.screenCvf]), strictEdit: true, editJson,
  });
  manifest.tracks.edit = 'custom.json';
  writeFileSync(join(pkgDir, 'manifest.json'), JSON.stringify(manifest));
  const nodeReader = await openCvcap(pkgDir);
  t.after(() => nodeReader.close());
  // The declared path takes precedence even if an old edit.json is present.
  await assert.rejects(openHttp('', 404), /custom.json/);
  await assert.rejects(openBlob(null), /custom.json/);
  await assert.rejects(nodeReader.getEditRecipe(), /custom.json/);
  assert.equal((await validateCvcap(pkgDir)).ok, false);
  for (const bad of ['', '{', 'null', '{}', JSON.stringify({ ...recipe, redactions: [null] }),
    JSON.stringify({ ...recipe, redactions: [{ ...mask, w: 0 }] }),
    JSON.stringify({ ...recipe, cuts: [{ startMs: 200, endMs: 100 }] }),
    JSON.stringify({ ...recipe, cameraPip: { backgroundMode: 'blur', backgroundRemoval: 'none' } })]) {
    await assert.rejects(openHttp(bad), /Invalid edit.json/);
    await assert.rejects(openBlob(bad), /Invalid edit.json/);
    writeFileSync(join(pkgDir, 'custom.json'), bad);
    await assert.rejects(nodeReader.getEditRecipe(), /Invalid edit.json/);
    assert.equal((await validateCvcap(pkgDir)).ok, false);
  }
  const valid = JSON.stringify(recipe);
  writeFileSync(join(pkgDir, 'custom.json'), valid);
  assert.equal((await validateCvcap(pkgDir)).ok, true);
  assert.deepEqual((await nodeReader.getEditRecipe()).redactions, [mask]);
  for (const track of ['custom.json', null, undefined]) {
    manifest.tracks.edit = track;
    for (const open of [openHttp, openBlob]) {
      const reader = await open(valid);
      const edit = await reader.getEditRecipe();
      assert.deepEqual(edit.redactions, [mask]);
      assert.equal(edit.cameraPip.backgroundRemoval, 'blur');
      await reader.close();
    }
  }
  await assert.rejects(openHttp('', 503), /503/);
  await assert.rejects(openHttp(''), /Invalid edit.json/);
  for (const reader of [await openHttp('', 404), await openBlob(null)]) {
    assert.deepEqual((await reader.getEditRecipe()).redactions, []);
    await reader.close();
  }
});

test('V3 Chromium reads only the CVF header, indexed anchor and delta from ClickMotion', async (t) => {
  const fixture = await makePackage();
  t.after(() => rmSync(fixture.root, { recursive: true, force: true }));
  const host = await startStageHost({ cvcapMounts: { sample: fixture.pkgDir } });
  t.after(() => host.close());
  const browser = await launchBrowser();
  t.after(() => browser.close());
  const page = await browser.newPage();
  const responses = [];
  page.on('response', (res) => {
    if (res.url().endsWith('/screen.cvf')) {
      const headers = res.headers();
      responses.push([res.status(), headers['content-range'], Number(headers['content-length'])]);
    }
  });
  await page.goto(host.stageUrl);
  const { data, workerCount } = await seekInChromium(page, host.baseUrl + '/cvcap/sample');
  const { framesIdx, screenCvf } = fixture.options;
  const chunks = [{ offset: 0, length: 16 }, ...decodeIndexRecords(framesIdx).slice(2, 4)];
  assert.deepEqual(responses, chunks.map(({ offset, length }) => [
    206, `bytes ${offset}-${offset + length - 1}/${screenCvf.length}`, length,
  ]));
  assert.equal(workerCount, 1);
  assert.deepEqual(new Uint8Array(data), fixture.expected);
});

function seekInChromium(page, baseUrl) {
  return page.evaluate(async (url) => {
    const { openCvcapFromBaseUrl } = await import('/packages/cvcap/browser.js');
    const reads = [];
    let workerCount = 0;
    const reader = await openCvcapFromBaseUrl(url, {
      workerFactory() {
        const worker = new Worker('/packages/cvcap/src/cvcap-decode.worker.js', { type: 'module' });
        worker.addEventListener('message', ({ data }) => {
          if (data.type === 'frame') workerCount++;
        });
        return worker;
      },
      webSocketFactory(endpoint) {
        const socket = new WebSocket(endpoint);
        socket.addEventListener('message', ({ data }) => {
          const view = new DataView(data);
          reads.push([view.getUint32(8, true), Number(view.getBigUint64(16, true)), data.byteLength - 32]);
        });
        return socket;
      },
    });
    try {
      const frame = await reader.getFrameAt(366);
      return { data: Array.from(frame.data), reads, workerCount };
    } finally { await reader.close(); }
  }, baseUrl);
}
