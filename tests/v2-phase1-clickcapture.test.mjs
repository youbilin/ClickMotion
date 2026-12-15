import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { runCargo } from '../scripts/v2-rust.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const CAPTURE_ROOT = join(ROOT, 'apps/capture-studio');

function walkFiles(dir, exts) {
  const out = [];
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'dist' || name === 'dist-web' || name === 'target' || name === 'gen') continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...walkFiles(full, exts));
    else if (exts.some((ext) => name.endsWith(ext))) out.push(full);
  }
  return out;
}

test('Phase 1: ClickCapture strict physical decoupling & anti-goal compliance', () => {
  const codeFiles = walkFiles(CAPTURE_ROOT, ['.ts', '.tsx', '.js', '.mjs', '.html', '.css', '.rs']);
  assert.ok(codeFiles.length >= 20);

  const forbiddenRefs = [
    'apps/motion-engine',
    'packages/studio',
    'packages/studio-app',
    'packages/visual-skills',
    'packages/engine',
    'packages/core',
  ];
  const forbiddenTerms = [
    'V9/V10',
    'V12',
    'G0–G8',
    'G0-G8',
    '拍片四旋钮',
    '叙事锚点',
    '0.82H',
    '快门采样',
    'remux_audio',
    '20s 便携试片',
    'CoverWorkshop',
    'QaReview',
    'mountSceneShell',
    'bento-feature-grid',
  ];

  for (const file of codeFiles) {
    const text = readFileSync(file, 'utf8');
    for (const ref of forbiddenRefs) {
      assert.equal(
        text.includes(ref),
        false,
        `Forbidden cross-project/legacy reference "${ref}" found in ${file}`,
      );
    }
    for (const term of forbiddenTerms) {
      // NV12 is a Windows pixel format. Keep checking every other occurrence of V12.
      const source = term === 'V12' ? text.replace(/\b(?:DXGI_FORMAT_|MFVideoFormat_)?NV12\b/g, '') : text;
      assert.equal(
        source.includes(term),
        false,
        `Forbidden V12 internal term "${term}" found in ${file}`,
      );
    }
  }
});

test('Phase 1: ClickCapture typography floor >= 12px and inspector control budget <= 15', () => {
  const cssFiles = walkFiles(CAPTURE_ROOT, ['.css']);
  for (const cssFile of cssFiles) {
    const css = readFileSync(cssFile, 'utf8');
    for (const match of css.matchAll(/font-size\s*:\s*([0-9.]+)px/gi)) {
      const px = Number(match[1]);
      assert.ok(
        px >= 12,
        `Typography violation in ${cssFile}: font-size ${px}px < 12px`,
      );
    }
  }

  const inspectorSrc = readFileSync(join(CAPTURE_ROOT, 'ui/src/components/Inspector.tsx'), 'utf8');
  const controlGroups = [...inspectorSrc.matchAll(/data-control-item="([^"]+)"/g)].map((m) => m[1]);
  assert.ok(controlGroups.length >= 10 && controlGroups.length <= 15, `Expected <= 15 controls, got ${controlGroups.length}`);

  const hudHtml = readFileSync(join(CAPTURE_ROOT, 'overlay/hud.html'), 'utf8');
  assert.equal(hudHtml.includes('补拍'), false);
  assert.equal(hudHtml.includes('step-badge'), false);
  assert.ok(hudHtml.includes('pause-btn'));
  assert.ok(hudHtml.includes('retake-btn'));
  assert.ok(hudHtml.includes('stop-btn'));
});

test('Phase 1: Rust ClickCapture backend compiles and passes all unit & integration tests', (t) => {
  assert.ok(
    existsSync(join(CAPTURE_ROOT, 'dist-web/index.html')),
    'apps/capture-studio/dist-web/index.html must exist before Rust Tauri check/test',
  );
  const hooksPath = join(CAPTURE_ROOT, 'src-tauri/nsis/hooks.nsh');
  assert.ok(existsSync(hooksPath), 'NSIS installer hooks nsis/hooks.nsh must exist');
  const hooksText = readFileSync(hooksPath, 'utf8');
  assert.ok(hooksText.includes('NSIS_HOOK_POSTINSTALL') && hooksText.includes('Software\\Classes\\cvcap'));
  const tauriConf = JSON.parse(readFileSync(join(CAPTURE_ROOT, 'src-tauri/tauri.conf.json'), 'utf8'));
  assert.equal(tauriConf?.bundle?.windows?.nsis?.installerHooks, 'nsis/hooks.nsh');

  if (process.platform !== 'win32' && process.env.CLICKCAPTURE_FORCE_RUST_TEST !== '1') {
    t.diagnostic('Skipping Windows-only ClickCapture Tauri cargo test on non-Windows host (verified by v2-capture-studio-windows CI job).');
    return;
  }

  const testRes = runCargo('test', 'apps/capture-studio/src-tauri/Cargo.toml', [], { stdio: 'pipe' });
  assert.equal(
    testRes.status,
    0,
    `ClickCapture Rust tests failed:\n${testRes.stdout?.toString() || ''}\n${testRes.stderr?.toString() || ''}`,
  );
});
