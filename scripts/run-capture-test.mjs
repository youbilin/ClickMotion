// Windows searches the executable directory before System32 and PATH.
// Cargo's test executable can live in deps/ or build/<crate>/<hash>/out/.
// Stage the runtime at the exact path Cargo supplies to its target runner.
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

const [exe, ...args] = process.argv.slice(2);
const dir = dirname(resolve(exe));
let source = process.env.SHERPA_ONNX_LIB_DIR;
if (!source) {
  source = dir;
  while (!existsSync(join(source, 'sherpa-onnx-c-api.dll')) || source === dir) {
    if (dirname(source) === source) throw new Error('Missing ClickCapture speech runtime');
    source = dirname(source);
  }
}
for (const name of ['sherpa-onnx-c-api.dll', 'onnxruntime.dll', 'onnxruntime_providers_shared.dll']) {
  const src = join(source, name);
  const dest = join(dir, name);
  if (!existsSync(dest) || !readFileSync(src).equals(readFileSync(dest))) copyFileSync(src, dest);
}
const result = spawnSync(exe, args, { stdio: 'inherit', windowsHide: true });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
