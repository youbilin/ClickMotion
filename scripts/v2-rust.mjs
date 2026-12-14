#!/usr/bin/env node
/**
 * Cross-platform Cargo runner for V2 Rust crates (`packages/cvcap/rust`, `apps/capture-studio/src-tauri`).
 * Mirrors `scripts/desktop.mjs` toolchain fallback: uses MSVC when installed, or automatically
 * selects `stable-x86_64-pc-windows-gnu` with `-C link-self-contained=yes` on Windows hosts without MSVC.
 *
 * Usage:
 *   node scripts/v2-rust.mjs test packages/cvcap/rust/Cargo.toml [-- ...]
 *   node scripts/v2-rust.mjs check apps/capture-studio/src-tauri/Cargo.toml
 *   node scripts/v2-rust.mjs run packages/cvcap/rust/Cargo.toml --bin cvcap_cli -- generate <dir>
 */

import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function hasCommandOnPath(name) {
  const res = spawnSync(process.platform === 'win32' ? 'where.exe' : 'which', [name], { stdio: 'pipe', windowsHide: true });
  return res.status === 0;
}

function resolveCargoBin(name) {
  if (process.platform === 'win32') {
    if (hasCommandOnPath(`${name}.exe`)) return `${name}.exe`;
    const candidate = join(homedir(), '.cargo', 'bin', `${name}.exe`);
    if (existsSync(candidate)) return candidate;
  }
  return name;
}

function appendPathEntry(env, entry) {
  if (!entry || !existsSync(entry)) return;
  const pathKey = Object.keys(env).find((k) => k.toLowerCase() === 'path') || 'PATH';
  const sep = process.platform === 'win32' ? ';' : ':';
  const current = env[pathKey] || '';
  const parts = current.split(sep).filter(Boolean);
  if (!parts.some((p) => p.toLowerCase() === entry.toLowerCase())) {
    env[pathKey] = parts.length ? `${current}${sep}${entry}` : entry;
  }
}

function hasMsvcToolchain() {
  if (hasCommandOnPath('link.exe')) return true;
  const pf86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
  const vswhere = join(pf86, 'Microsoft Visual Studio', 'Installer', 'vswhere.exe');
  if (!existsSync(vswhere)) return false;
  const res = spawnSync(
    vswhere,
    ['-all', '-products', '*', '-requires', 'Microsoft.VisualStudio.Component.VC.Tools.x86.x64', '-property', 'installationPath'],
    { encoding: 'utf8', stdio: 'pipe', windowsHide: true },
  );
  return res.status === 0 && Boolean(String(res.stdout || '').trim());
}

export function resolveWindowsCargoEnv() {
  const env = { ...process.env };
  const cargoBin = resolveCargoBin('cargo');
  const rustupBin = resolveCargoBin('rustup');
  if (process.platform === 'win32') {
    appendPathEntry(env, join(homedir(), '.cargo', 'bin'));
  }

  const toolchainOverride = (env.CLICKDEMO_CARGO_TOOLCHAIN || env.CLICKVIDEO_CARGO_TOOLCHAIN || '').trim();
  if (toolchainOverride) {
    return { cargoBin, toolchainArgs: [`+${toolchainOverride}`], env };
  }
  if (process.platform !== 'win32' || hasMsvcToolchain()) {
    return { cargoBin, toolchainArgs: [], env };
  }

  const toolchains = spawnSync(rustupBin, ['toolchain', 'list'], { encoding: 'utf8', stdio: 'pipe', env, windowsHide: true });
  const installedGnu = toolchains.status === 0 && /stable-x86_64-pc-windows-gnu/.test(toolchains.stdout || '');
  if (!installedGnu) {
    return { cargoBin, toolchainArgs: [], env };
  }

  const existingFlags = (env.RUSTFLAGS || '').trim();
  if (!existingFlags.includes('link-self-contained')) {
    env.RUSTFLAGS = existingFlags ? `${existingFlags} -C link-self-contained=yes` : '-C link-self-contained=yes';
  }
  if (!hasCommandOnPath('dlltool.exe')) {
    appendPathEntry(env, 'C:\\mingw64\\bin');
  }
  return { cargoBin, toolchainArgs: ['+stable-x86_64-pc-windows-gnu'], env };
}

export function runCargo(subcmd, manifestPath, extraArgs = [], { stdio = 'inherit' } = {}) {
  const { cargoBin, toolchainArgs, env } = resolveWindowsCargoEnv();
  const absManifest = resolve(ROOT, manifestPath);
  if (process.platform === 'win32' && subcmd === 'test'
      && absManifest === resolve(ROOT, 'apps/capture-studio/src-tauri/Cargo.toml')) {
    for (const target of ['X86_64_PC_WINDOWS_MSVC', 'X86_64_PC_WINDOWS_GNU', 'AARCH64_PC_WINDOWS_MSVC']) {
      env[`CARGO_TARGET_${target}_RUNNER`] ??= 'node ../../../scripts/run-capture-test.mjs';
    }
  }
  return spawnSync(
    cargoBin,
    [...toolchainArgs, subcmd, '--manifest-path', absManifest, ...extraArgs],
    { cwd: dirname(absManifest), env, stdio, shell: false, windowsHide: true },
  );
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const [subcmd = 'test', manifestPath = 'packages/cvcap/rust/Cargo.toml', ...rest] = process.argv.slice(2);
  const res = runCargo(subcmd, manifestPath, rest);
  if (res.error) {
    console.error(`Failed to launch cargo: ${res.error.message}`);
    process.exit(1);
  }
  process.exit(res.status ?? 1);
}
