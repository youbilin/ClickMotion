#!/usr/bin/env node
/**
 * Removes regenerable Rust `target/` and frontend `dist*` build outputs across V2 packages.
 */
import fs from 'node:fs';
import path from 'node:path';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(dirname(fileURLToPath(import.meta.url)), '..');

const CLEAN_TARGETS = [
  'apps/capture-studio/src-tauri/target',
  'packages/cvcap/rust/target',
  'packages/cvcap/dist',
  'apps/capture-studio/dist-web',
  'apps/capture-studio/ui/dist',
  'apps/motion-engine/dist',
];

function dirBytes(dir) {
  let sum = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      sum += dirBytes(full);
    } else {
      try {
        sum += fs.statSync(full).size;
      } catch {
        // ignore transient file
      }
    }
  }
  return sum;
}

let totalFreed = 0;
for (const rel of CLEAN_TARGETS) {
  const abs = path.join(ROOT, rel);
  if (!fs.existsSync(abs)) continue;
  const bytes = dirBytes(abs);
  try {
    fs.rmSync(abs, { recursive: true, force: true });
    totalFreed += bytes;
    console.log(`✔ removed ${rel} (${(bytes / (1024 * 1024)).toFixed(1)} MB)`);
  } catch (err) {
    console.warn(`! could not fully remove ${rel}: ${err.message}`);
  }
}

console.log(`Total reclaimed: ${(totalFreed / (1024 * 1024)).toFixed(1)} MB`);
