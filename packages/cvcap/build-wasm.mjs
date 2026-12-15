import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('.', import.meta.url));
const target = 'wasm32-unknown-unknown';
// Use the active rustup toolchain. The Windows native linker is not needed.
const result = spawnSync('cargo', [
  'rustc', '--locked', '--lib', '--crate-type', 'cdylib', '--release',
  '--target', target, '--target-dir', 'target', '--', '-C', 'strip=symbols',
], { cwd: join(root, 'rust'), stdio: 'inherit', windowsHide: true });
if (result.status !== 0) {
  if (result.error) console.error(result.error.message);
  console.error('CVCap WASM build failed. Check that Rust is installed and run rustup target add wasm32-unknown-unknown.');
  process.exit(result.status ?? 1);
}
mkdirSync(join(root, 'dist'), { recursive: true });
copyFileSync(join(root, 'rust/target', target, 'release/cvcap.wasm'), join(root, 'dist/cvcap.wasm'));
