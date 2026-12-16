#!/usr/bin/env node
/**
 * Cross-platform test runner.
 *
 * `node --test tests/` works on some Node versions and is treated as a module path
 * on others (it failed on the Node 22/24 runners while passing locally). This script
 * enumerates the test files itself and hands explicit paths to the test runner, which
 * behaves identically on Windows, macOS and Linux, Node 20 through 24.
 *
 * Extra arguments are forwarded, e.g. `node scripts/test.mjs --test-reporter=spec`.
 */

import { spawnSync } from 'node:child_process';
import { readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const TESTS_DIR = join(ROOT, 'tests');

function collect(dir) {
  const out = [];
  for (const name of readdirSync(dir).sort()) {
    if (name === 'node_modules' || name.startsWith('.')) continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...collect(full));
    else if (/\.test\.(m?js|cjs)$/.test(name)) out.push(full);
  }
  return out;
}

const files = [...collect(TESTS_DIR), ...collect(join(ROOT, 'packages/cvcap/tests'))];
if (!files.length) {
  console.error('No test files found under tests/');
  process.exit(1);
}

console.log(`Running ${files.length} test file(s):`);
for (const file of files) console.log(`  ${relative(ROOT, file)}`);

const extraArgs = process.argv.slice(2);
const extraFlags = extraArgs.filter((arg) => arg.startsWith('-'));
const extraPositional = extraArgs.filter((arg) => !arg.startsWith('-'));

const result = spawnSync(process.execPath, ['--test', ...extraFlags, ...files, ...extraPositional], {
  cwd: ROOT,
  stdio: 'inherit',
});

process.exit(result.status ?? 1);
