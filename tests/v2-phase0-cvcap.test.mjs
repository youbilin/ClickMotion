import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { test } from 'node:test';

const motionPkg = join(process.cwd(), 'apps', 'motion-engine', 'package.json');
if (existsSync(motionPkg)) {
  try {
    const req = createRequire(motionPkg);
    const mod = req('@napi-rs/canvas');
    if (mod?.createCanvas && mod?.loadImage) {
      globalThis.__CVCAP_NODE_CANVAS__ = mod;
    }
  } catch {
    // Fall back to ffmpeg WebP codec if optional @napi-rs/canvas is not installed
  }
}
import {
  buildShotlistDeepLink,
  CvcapWriter,
  decodeIndexRecords,
  decodeQoi,
  decodeWebp,
  encodeQoi,
  encodeWebp,
  FRAME_KEYFRAME,
  FRAME_SKIP,
  openCvcap,
  openCvcapFromBuffers,
  parseShotlistDeepLink,
  validateCvcap,
  validateShotlist,
} from '../packages/cvcap/index.js';
import { runCargo } from '../scripts/v2-rust.mjs';

function paintSynthetic1080pFrame(width, height, typingChars, scrollStep) {
  const buf = new Uint8Array(width * height * 4);
  // Paint clean desktop UI background: top bar, sidebar, canvas area (all alpha=255)
  for (let y = 0; y < height; y += 1) {
    let r = 11;
    let g = 12;
    let b = 15;
    if (y < 52) {
      r = 22;
      g = 27;
      b = 38;
    }
    for (let x = 0; x < width; x += 1) {
      const idx = (y * width + x) * 4;
      if (y >= 52 && x < 260) {
        buf[idx] = 19;
        buf[idx + 1] = 21;
        buf[idx + 2] = 26;
      } else {
        buf[idx] = r;
        buf[idx + 1] = g;
        buf[idx + 2] = b;
      }
      buf[idx + 3] = 255;
    }
  }

  // Paint localized typing glyphs inside an input box (affects ~2-4 tiles only)
  for (let c = 0; c < typingChars; c += 1) {
    const bx = 340 + c * 18;
    const by = 420;
    for (let dy = 0; dy < 16; dy += 1) {
      for (let dx = 0; dx < 12; dx += 1) {
        const px = bx + dx;
        const py = by + dy;
        if (px < width && py < height) {
          const idx = (py * width + px) * 4;
          buf[idx] = 232;
          buf[idx + 1] = 238;
          buf[idx + 2] = 247;
          buf[idx + 3] = 255;
        }
      }
    }
  }

  // Paint scrolling list items in center-right pane
  if (scrollStep > 0) {
    for (let item = 0; item < 5; item += 1) {
      const top = (180 + item * 120 + scrollStep * 14) % (height - 90);
      for (let dy = 0; dy < 28; dy += 1) {
        for (let dx = 0; dx < 460; dx += 1) {
          const px = 480 + dx;
          const py = top + dy;
          if (px < width && py < height) {
            const idx = (py * width + px) * 4;
            buf[idx] = 56;
            buf[idx + 1] = 132;
            buf[idx + 2] = 244;
            buf[idx + 3] = 255;
          }
        }
      }
    }
  }
  return buf;
}

test('Phase 0: QOI and lossless WebP codec round-trip 0-error pixel fidelity', async () => {
  const w = 160;
  const h = 90;
  const rgba = paintSynthetic1080pFrame(w, h, 3, 1);

  const qoiBytes = encodeQoi(rgba, w, h);
  const qoiDecoded = decodeQoi(qoiBytes);
  assert.equal(qoiDecoded.width, w);
  assert.equal(qoiDecoded.height, h);
  assert.equal(Buffer.compare(qoiDecoded.rgba, rgba), 0);

  const webpBytes = await encodeWebp(rgba, w, h);
  const webpDecoded = await decodeWebp(webpBytes);
  assert.equal(webpDecoded.width, w);
  assert.equal(webpDecoded.height, h);
  assert.equal(Buffer.compare(webpDecoded.rgba, rgba), 0);
});

test('Phase 0: shotlist.json schema validation and cvcap:// deep-link parser', () => {
  const validShotlist = {
    schema: 'clickvideo.shotlist/1',
    projectId: 'proj_vscode_tips',
    projectTitle: '为什么团队配置总冲突？',
    outputDir: './captures',
    shots: [
      {
        shotId: 'shot_03',
        title: '演示工作区设置即时覆盖用户全局设置',
        appHint: 'Visual Studio Code',
        captureMode: 'window',
        durationTargetSec: 7,
        steps: [
          '打开左侧 .vscode/settings.json',
          '将 tabSize 从 2 改为 4 并按 Ctrl+S 保存',
          '停顿 1.5 秒，展示右下角状态栏瞬时变为 Spaces: 4',
        ],
        expectedEndState: '底部状态栏清晰显示 Spaces: 4，无报错弹窗',
        teleprompter: '注意看右下角状态栏，保存瞬间工作区规则立刻接管了全局默认值。',
        status: 'pending',
        cvcapPath: null,
      },
    ],
  };

  assert.deepEqual(validateShotlist(validShotlist), { ok: true, errors: [] });

  const invalidShotlist = {
    schema: 'wrong/1',
    projectId: '',
    projectTitle: 'x',
    outputDir: './out',
    shots: [{ shotId: 's1', title: '', captureMode: 'invalid', durationTargetSec: 0, steps: [], status: 'bad' }],
  };
  const badRes = validateShotlist(invalidShotlist);
  assert.equal(badRes.ok, false);
  assert.ok(badRes.errors.length >= 4);

  const link = buildShotlistDeepLink('D:\\captures\\shotlist.json');
  assert.equal(link.startsWith('cvcap://shoot?list='), true);
  assert.deepEqual(parseShotlistDeepLink(link), {
    action: 'shoot',
    listPath: 'D:\\captures\\shotlist.json',
  });
  assert.equal(parseShotlistDeepLink('https://example.com'), null);
});

for (const encoding of ['cvf-tile-qoi', 'cvf-tile-webp']) {
  test(`Phase 0: 5s 1080p60 (${encoding}) static 0-byte frames, 0-error restore, <15ms seek`, async () => {
    const workDir = mkdtempSync(join(tmpdir(), `cvcap-p0-${encoding}-`));
    const pkgDir = join(workDir, 'demo_1080p.cvcap');
    try {
      const width = 1920;
      const height = 1080;
      const writer = new CvcapWriter(pkgDir, {
        id: `bench_${encoding}`,
        shotId: 'shot_01',
        source: { mode: 'window', appName: 'Code.exe', windowTitle: 'settings.json', os: 'windows' },
        width,
        height,
        dpiScale: 1.5,
        nominalFps: 60,
        encoding,
        tileSize: 128,
        keyframeIntervalMs: 2000,
      });

      const checkpoints = new Map();
      const totalFrames = 300; // 5s @ 60fps
      let cvfSizeAfterFirst = 0;

      // Prebuild template frames to keep test generation fast while testing real 300-frame stream
      const staticFrame = paintSynthetic1080pFrame(width, height, 0, 0);
      const typingCache = new Map();
      const scrollCache = new Map();

      for (let i = 0; i < totalFrames; i += 1) {
        const tMs = Math.round((i * 1000) / 60);
        let frame;
        if (i < 120) {
          // 2.0 seconds completely static UI
          frame = staticFrame;
        } else if (i < 210) {
          // 1.5 seconds localized typing (changes every 8 frames)
          const step = Math.floor((i - 120) / 8) + 1;
          if (!typingCache.has(step)) {
            typingCache.set(step, paintSynthetic1080pFrame(width, height, step, 0));
          }
          frame = typingCache.get(step);
        } else {
          // 1.5 seconds scroll bursts (changes every 4 frames)
          const step = Math.floor((i - 210) / 4) + 1;
          if (!scrollCache.has(step)) {
            scrollCache.set(step, paintSynthetic1080pFrame(width, height, 12, step));
          }
          frame = scrollCache.get(step);
        }

        const res = await writer.writeFrame(tMs, frame);
        if (i === 0) {
          assert.equal(res.kind, FRAME_KEYFRAME);
          cvfSizeAfterFirst = statSync(join(pkgDir, 'screen', 'screen.cvf')).size;
        } else if (i < 120) {
          assert.equal(res.kind, FRAME_SKIP);
          assert.equal(res.bytesWritten, 0);
        }

        if ([0, 45, 119, 140, 195, 230, 299].includes(i)) {
          checkpoints.set(tMs, frame);
        }
      }

      // Assert screen.cvf grew by 0 bytes across the entire 119-frame static hold
      const entries = decodeIndexRecords(readFileSync(join(pkgDir, 'screen', 'frames.idx')));
      assert.equal(entries.length, totalFrames);
      for (let i = 1; i < 120; i += 1) {
        assert.equal(entries[i].kind, FRAME_SKIP);
        assert.equal(entries[i].offset, 0);
        assert.equal(entries[i].length, 0);
      }
      assert.ok(cvfSizeAfterFirst > 16);

      writer.pushCursor({ t: 0, nx: 0.25, ny: 0.30, visible: true, shape: 'arrow', down: false });
      writer.pushCursor({ t: 2500, nx: 0.45, ny: 0.40, visible: true, shape: 'ibeam', down: true });
      writer.pushEvent({
        t: 2500,
        kind: 'click',
        nx: 0.45,
        ny: 0.40,
        target: {
          name: 'tabSize',
          controlType: 'Edit',
          bbox: { x: 0.38, y: 0.37, w: 0.14, h: 0.04 },
          source: 'uia',
          isPassword: false,
        },
      });
      await writer.finish({ durationMs: 5000 });

      const validation = await validateCvcap(pkgDir);
      assert.deepEqual(validation, { ok: true, errors: [] });

      const reader = await openCvcap(pkgDir, { cacheFrames: 64 });
      let browserReader = null;
      try {
        assert.equal(reader.durationMs, 5000);

        // 1. Pixel-exact 0-error restoration at key timestamps
        for (const [tMs, expected] of checkpoints.entries()) {
          const actual = await reader.getFrameAt(tMs);
          assert.equal(actual.width, width);
          assert.equal(actual.height, height);
          assert.equal(
            Buffer.compare(actual.data, expected),
            0,
            `pixel mismatch at t=${tMs}ms for ${encoding}`,
          );
        }

        // 2. Warm keyframe/LRU realistic 10 random seeks < 15ms average
        // Prime keyframe anchors first (realistic playback/scrubbing cache warm-up)
        await reader.getFrameAt(0);
        await reader.getFrameAt(2000);
        await reader.getFrameAt(4000);

        const randomTargets = [150, 720, 1340, 2110, 2480, 2900, 3320, 3850, 4210, 4780];
        const tStart = performance.now();
        for (const targetMs of randomTargets) {
          const frame = await reader.getFrameAt(targetMs);
          assert.equal(frame.data.length, width * height * 4);
        }
        const avgSeekMs = (performance.now() - tStart) / randomTargets.length;
        assert.ok(
          avgSeekMs < 15,
          `Expected 10-seek average < 15ms for ${encoding}, got ${avgSeekMs.toFixed(2)}ms`,
        );

        // 3. Browser buffer reader parity
        browserReader = openCvcapFromBuffers({
          manifest: readFileSync(join(pkgDir, 'manifest.json'), 'utf8'),
          framesIdx: readFileSync(join(pkgDir, 'screen', 'frames.idx')),
          screenCvf: readFileSync(join(pkgDir, 'screen', 'screen.cvf')),
          cursorJsonl: readFileSync(join(pkgDir, 'cursor.jsonl'), 'utf8'),
          eventsJsonl: readFileSync(join(pkgDir, 'events.jsonl'), 'utf8'),
          editJson: readFileSync(join(pkgDir, 'edit.json'), 'utf8'),
        });
        const bFrame = await browserReader.getFrameAt(2900);
        const nFrame = await reader.getFrameAt(2900);
        assert.equal(Buffer.compare(bFrame.data, nFrame.data), 0);
        const cursorMid = browserReader.getCursorAt(1250);
        assert.ok(Math.abs(cursorMid.nx - 0.35) < 1e-4);
      } finally {
        await browserReader?.close();
        await reader.close();
      }
    } finally {
      rmSync(workDir, { recursive: true, force: true });
    }
  });
}

test('Phase 0: Rust cvcap crate tests and Rust <-> Node binary format parity', async () => {
  const rustTestRes = runCargo('test', 'packages/cvcap/rust/Cargo.toml', [], { stdio: 'pipe' });
  assert.equal(
    rustTestRes.status,
    0,
    `Rust cvcap tests failed:\n${rustTestRes.stdout?.toString() || ''}\n${rustTestRes.stderr?.toString() || ''}`,
  );

  const workDir = mkdtempSync(join(tmpdir(), 'cvcap-parity-'));
  try {
    const rustPkg = join(workDir, 'rust_generated.cvcap');
    const genRes = runCargo(
      'run',
      'packages/cvcap/rust/Cargo.toml',
      ['--bin', 'cvcap_cli', '--', 'generate', rustPkg, 'cvf-tile-webp'],
      { stdio: 'pipe' },
    );
    assert.equal(
      genRes.status,
      0,
      `cvcap_cli generate failed:\n${genRes.stderr?.toString() || ''}`,
    );

    const validation = await validateCvcap(rustPkg);
    assert.deepEqual(validation, { ok: true, errors: [] });

    const reader = await openCvcap(rustPkg);
    const f0 = await reader.getFrameAt(0);
    const f5 = await reader.getFrameAt(500);
    assert.equal(f0.width, 320);
    assert.equal(f0.height, 180);
    // Pixel (100, 60) changed at f >= 3 (t=300..500)
    const idx = (60 * 320 + 100) * 4;
    assert.equal(f0.data[idx], 24);
    assert.equal(f5.data[idx], 240);
    assert.equal(f5.data[idx + 1], 190); // 90 + 5*20
    const evs = await reader.getEvents();
    assert.equal(evs.length, 1);
    assert.equal(evs[0].target?.name, 'Save');
    await reader.close();

    // Now write in Node and verify in Rust cvcap_cli
    const nodePkg = join(workDir, 'node_generated.cvcap');
    const writer = new CvcapWriter(nodePkg, {
      id: 'node_parity_01',
      width: 160,
      height: 90,
      nominalFps: 30,
      encoding: 'cvf-tile-qoi',
    });
    const frameA = paintSynthetic1080pFrame(160, 90, 0, 0);
    const frameB = paintSynthetic1080pFrame(160, 90, 4, 0);
    await writer.writeFrame(0, frameA);
    await writer.writeFrame(33, frameA);
    await writer.writeFrame(66, frameB);
    await writer.finish({ durationMs: 100 });

    const verRes = runCargo(
      'run',
      'packages/cvcap/rust/Cargo.toml',
      ['--bin', 'cvcap_cli', '--', 'verify', nodePkg],
      { stdio: 'pipe' },
    );
    assert.equal(
      verRes.status,
      0,
      `cvcap_cli verify failed:\n${verRes.stderr?.toString() || ''}`,
    );
    assert.match(verRes.stdout.toString(), /VERIFIED frames=3/);
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});
