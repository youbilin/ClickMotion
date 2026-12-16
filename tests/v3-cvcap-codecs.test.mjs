import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  openCvcap,
  openCvcapFromBaseUrl,
  validateCvcap,
} from '../packages/cvcap/index.js';
import { runCargo } from '../scripts/v2-rust.mjs';
import { startStageHost } from '../apps/motion-engine/src/render/stage-host.mjs';

test('Rust automatic and forced FFV1 preserve irregular capture times in Node and the stage', async () => {
  const root = mkdtempSync(join(tmpdir(), 'cvcap-mixed-'));
  try {
    for (const mode of ['auto', 'ffv1']) {
      const pkg = join(root, mode + '.cvcap');
      const result = runCargo('run', 'packages/cvcap/rust/Cargo.toml',
        ['--bin', 'cvcap_cli', '--', 'generate-motion', pkg, mode], { stdio: 'pipe' });
      assert.equal(result.status, 0, result.stderr?.toString());
      assert.deepEqual(await validateCvcap(pkg), { ok: true, errors: [] });
      const reader = await openCvcap(pkg);
      const server = await startStageHost({ cvcapMounts: { sample: pkg } });
      const url = server.baseUrl + '/cvcap/sample';
      try {
        const stage = await openCvcapFromBaseUrl(url, {
          readNativeFrame: async ms => (await fetch(url + '/frame.rgba?ms=' + ms)).arrayBuffer(),
        });
        for (const i of [23, 8, 10, 12, 13, 0, 21, 9, 11, 22]) {
          const v = i === 12 || i === 13 ? 11 : i;
          const ms = i * 31 + (i >= 11 ? 200 : 0) + (i === 10 ? 199 : 7);
          const expected = Buffer.alloc(128 * 128 * 4, Buffer.from([v, 255 - v, 128, v + 1]));
          if (i === 13) expected[0] = 99;
          assert.equal(Buffer.compare((await reader.getFrameAt(ms)).data, expected), 0, 'Node frame ' + i);
          const frame = await stage.getFrameAt(ms);
          assert.equal(frame.frameIndex, i);
          assert.equal(Buffer.compare(frame.data, expected), 0, 'Stage frame ' + i);
        }
        await stage.close();
      } finally {
        await reader.close();
        await server.close();
      }
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
