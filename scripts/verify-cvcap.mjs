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

export function verifySnapshot() {
  const pin = read(path.join(root,'cvcap.lock.json'));
  const pkg = read(path.join(sdk,'package.json'));
  assert.equal(pin.name, pkg.name);
  assert.equal(pin.version, pkg.version);
  assert(fs.lstatSync(sdk).isDirectory() && fs.realpathSync(sdk) === sdk, 'Expected a local SDK');
  const names = enumerate(sdk);
  assert.deepEqual(names, Object.keys(pin.files).sort(), 'CVCap file list differs from cvcap.lock.json');
  for (const name of names) {
    const body=fs.readFileSync(path.join(sdk,name));
    const digest=createHash('sha256').update(body).digest('hex');
    assert.equal(digest,pin.files[name],'CVCap snapshot differs: '+name);
    if (/\.(?:rs|[cm]?[jt]s)$/.test(name)) {
      assert(!/SAME_REGION_HOLD_MS|PING_PONG_WINDOW_MS|recalculateSmartZoomsWithProtection|planSmartZooms\s*\(/.test(body.toString()),
        'Recorder policy found inside the SDK: '+name);
    }
  }
  console.log('Verified CVCap '+pin.version+' ('+names.length+' source files).');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) verifySnapshot();
