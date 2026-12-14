#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const CAPTURE_ROOT = resolve(ROOT, 'apps/capture-studio');
const UI_ROOT = resolve(CAPTURE_ROOT, 'ui');
const UI_DIST = resolve(UI_ROOT, 'dist');
const OVERLAY_DIR = resolve(CAPTURE_ROOT, 'overlay');
const DIST_WEB = resolve(CAPTURE_ROOT, 'dist-web');

function runNpm(args, cwd) {
  if (process.platform === 'win32') {
    return spawnSync('cmd.exe', ['/d', '/s', '/c', 'npm', ...args], {
      cwd,
      stdio: 'inherit',
      windowsHide: true,
    });
  }
  return spawnSync('npm', args, { cwd, stdio: 'inherit', windowsHide: true });
}

export function buildCaptureStudioWeb({ skipInstall = true } = {}) {
  if (!skipInstall || !existsSync(resolve(UI_ROOT, 'node_modules'))) {
    const inst = runNpm(['install', '--no-audit', '--no-fund'], UI_ROOT);
    if (inst.status !== 0) {
      throw new Error('Failed to install ClickCapture UI dependencies.');
    }
  }

  const build = runNpm(['run', 'build'], UI_ROOT);
  if (build.status !== 0) {
    throw new Error('Failed to typecheck/build ClickCapture UI.');
  }

  rmSync(DIST_WEB, { recursive: true, force: true });
  mkdirSync(DIST_WEB, { recursive: true });
  cpSync(UI_DIST, DIST_WEB, { recursive: true });
  cpSync(OVERLAY_DIR, resolve(DIST_WEB, 'overlay'), { recursive: true });
  return DIST_WEB;
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const install = process.argv.includes('--install');
  const out = buildCaptureStudioWeb({ skipInstall: !install });
  console.log(`Built ClickCapture web payload → ${out}`);
}
