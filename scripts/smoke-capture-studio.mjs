#!/usr/bin/env node
/**
 * Compiles ClickCapture (`apps/capture-studio`) frontend + native Rust binary
 * and runs `--smoke-test` live against Win32 display targets, WGC, CVCap, AssetServer HTTP,
 * single-pass MP4/GIF export, Shotlist approval, and HKCU `cvcap://` URL scheme registration.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runCargo, resolveWindowsCargoEnv } from './v2-rust.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const MANIFEST = 'apps/capture-studio/src-tauri/Cargo.toml';

console.log('1/3 Building ClickCapture React UI...');
execFileSync(process.execPath, [join(ROOT, 'scripts', 'build-capture-studio.mjs')], {
  cwd: ROOT,
  stdio: 'inherit',
});

console.log('2/3 Building ClickCapture native binary...');
const buildRes = runCargo('build', MANIFEST);
if (buildRes.status !== 0) {
  process.exit(buildRes.status ?? 1);
}

const exeName = process.platform === 'win32' ? 'clickcapture.exe' : 'clickcapture';
const exeCandidates = [
  join(ROOT, 'apps', 'capture-studio', 'src-tauri', 'target', 'debug', exeName),
  join(ROOT, 'apps', 'capture-studio', 'src-tauri', 'target', 'x86_64-pc-windows-gnu', 'debug', exeName),
];
const exePath = exeCandidates.find((p) => existsSync(p));
assert.ok(exePath, `Built ClickCapture binary not found in: ${exeCandidates.join(', ')}`);

console.log(`3/3 Running live ClickCapture smoke test: ${exePath}`);
const skipRegistry = process.argv.includes('--skip-registry');
const args = ['--smoke-test', ...(skipRegistry ? ['--skip-registry'] : [])];
const rawOut = execFileSync(exePath, args, {
  cwd: ROOT,
  encoding: 'utf8',
  windowsHide: true,
  env: resolveWindowsCargoEnv().env,
});

const report = JSON.parse(rawOut.trim());
console.log(JSON.stringify(report, null, 2));

assert.equal(report.ok, true, 'smoke-test returned ok !== true');
assert.ok(report.targetsCount >= 1, 'Expected >=1 desktop capture target');
assert.equal(report.cursorCaptureEnabled, false, 'WGC cursor capture must stay disabled');
assert.equal(report.borderRequired, false, 'WGC yellow border must stay disabled');
assert.equal(report.cvcapValid, true, 'CVCap package write/read failed');
assert.equal(report.assetHttpOk, true, 'AssetServer HTTP check failed');
assert.ok(report.mp4Bytes > 1024, `Expected valid MP4 output, got ${report.mp4Bytes} bytes`);
assert.ok(report.gifBytes > 512, `Expected valid GIF output, got ${report.gifBytes} bytes`);
assert.equal(report.shotlistApproved, true, 'Shotlist approval check failed');
assert.equal(report.deeplinkParsed, true, 'cvcap:// deeplink parsing failed');
if (!skipRegistry) {
  assert.equal(report.protocolRegistered, true, 'HKCU cvcap:// protocol registration failed');
}

console.log('✔ ClickCapture live Windows smoke test passed.');
