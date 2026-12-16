import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

// Compare with the revision read before any async work. Keep the lock only
// for metadata I/O, never while encoding, probing or waiting for a user.
export function updateJson(file, transform, expected = undefined) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.' + randomUUID() + '.tmp';
  const lock = file + '.lock';
  const token = fs.openSync(lock, 'wx');
  try {
    const current = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
    if (expected !== undefined && expected !== current) {
      throw Object.assign(new Error('REVISION_CONFLICT: reload project before editing'), { code: 'REVISION_CONFLICT' });
    }
    const next = transform(current === null ? null : JSON.parse(current));
    const data = JSON.stringify(next, null, 2);
    fs.writeFileSync(tmp, data, { flag: 'wx' });
    fs.renameSync(tmp, file);
    return data;
  } finally {
    fs.closeSync(token);
    fs.rmSync(lock, { force: true });
    fs.rmSync(tmp, { force: true });
  }
}
