import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sdk = path.join(root, 'packages/cvcap');
const read = f => JSON.parse(fs.readFileSync(f, 'utf8'));

function enumerate(dir, prefix = '') {
  const files = [];
  for (const entry of fs.readdirSync(dir, {withFileTypes:true})) {
    const name = prefix + entry.name;
    if (name === '.git') continue;
    assert(!entry.isSymbolicLink(), 'Linked SDK path: ' + name);
    if (entry.isDirectory() && ['node_modules','dist','rust/target'].includes(name)) continue;
    if (entry.isDirectory()) files.push(...enumerate(path.join(dir,entry.name), name+'/'));
    else {
      assert(entry.isFile(), 'Unexpected SDK entry: ' + name);
      files.push(name);
    }
  }
  return files.sort();
}

function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true }).trim();
}

export function verifySnapshot({ refresh = false } = {}) {
  const lock = path.join(root, 'cvcap.lock.json');
  const relative = path.relative(root, sdk).split(path.sep).join('/');
  const init = 'Run git submodule update --init -- ' + relative;
  assert(fs.existsSync(path.join(sdk, '.git')), 'CVCap is missing. ' + init);
  assert(fs.lstatSync(sdk).isDirectory() && fs.realpathSync(sdk) === sdk, 'Expected a local SDK');
  const repository = git(root, 'config', '-f', '.gitmodules', '--get', 'submodule.' + relative + '.url');
  assert.equal(repository, 'https://github.com/youbilin/CVCap.git');
  const revision = git(sdk, 'rev-parse', 'HEAD');
  assert.equal(revision, git(root, 'rev-parse', ':' + relative), 'Wrong CVCap revision. ' + init);
  const { name, version } = read(path.join(sdk, 'package.json'));
  assert.equal(name, '@clickvideo/cvcap');
  const files = {};
  const names = enumerate(sdk);
  for (const name of names) {
    const body = fs.readFileSync(path.join(sdk, name));
    files[name] = createHash('sha256').update(body).digest('hex');
    if (/\.(?:rs|[cm]?[jt]s)$/.test(name)) {
      assert(!/SAME_REGION_HOLD_MS|PING_PONG_WINDOW_MS|recalculateSmartZoomsWithProtection|planSmartZooms\s*\(/.test(body.toString()),
        'Recorder policy found inside the SDK: ' + name);
    }
  }
  const snapshot = { name, version, repository, revision, files };
  if (refresh) {
    assert.equal(git(sdk, 'status', '--porcelain'), '', 'Commit SDK changes upstream first');
    assert.deepEqual(names, git(sdk, 'ls-files').split('\n').sort(), 'Unexpected local SDK files');
    fs.writeFileSync(lock, JSON.stringify(snapshot, null, 2) + '\n');
  } else {
    assert.deepEqual(snapshot, read(lock), 'CVCap differs from cvcap.lock.json');
  }
  console.log('Verified CVCap ' + version + ' @ ' + revision.slice(0, 7) + ' (' + names.length + ' files).');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  verifySnapshot({ refresh: process.argv[2] === '--write' });
}
