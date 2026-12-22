import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { CvcapWriter } from '../packages/cvcap/index.js';
import { planSegments } from '../apps/motion-engine/src/render/segment-cache.mjs';

test('ClickMotion reads both generations and invalidates a replaced audio track', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'motion-tracks-'));
  t.after(() => fs.rmSync(dir, { recursive:true, force:true }));
  for (const formatVersion of [1,2]) {
    const pkg = path.join(dir, formatVersion + '.cvcap');
    const writer = new CvcapWriter(pkg, { formatVersion, width:32,height:32,encoding:'cvf-tile-qoi' });
    await writer.writeFrame(0, new Uint8Array(4096).fill(175));
    const wav = path.join(pkg,'audio','mic.wav');
    const data = Buffer.alloc(44 + 19200);
    data.write('RIFF'); data.writeUInt32LE(data.length - 8, 4); data.write('WAVEfmt ',8);
    data.writeUInt32LE(16,16); data.writeUInt16LE(1,20); data.writeUInt16LE(2,22);
    data.writeUInt32LE(48000,24); data.writeUInt32LE(192000,28); data.writeUInt16LE(4,32); data.writeUInt16LE(16,34);
    data.write('data',36); data.writeUInt32LE(19200,40);
    fs.writeFileSync(wav,data);
    await writer.finish({durationMs:100});
    const inspect = () => JSON.parse(execFileSync(process.execPath, [
      'apps/motion-engine/src/cli.mjs','inspect-cvcap','--file',pkg], { encoding:'utf8',windowsHide:true }));
    const summary = inspect();
    assert.equal(summary.schema,'clickvideo.cvcap/' + formatVersion);
    assert.equal(summary.samples[1].bytes,4096);
    assert.equal(summary.tracks.find(t => t.id === 'mic').path,'audio/mic.wav');
    const timeline = {fps:30,width:640,height:360,totalDurationMs:100,cvcapMounts:{take:pkg},
      segments:[{id:'take',startMs:0,endMs:100,props:{cvcapUrl:'/cvcap/take'}}]};
    const key = async () => (await planSegments(timeline,dir,{}))[0].file;
    const old = await key();
    data[44]=42; fs.writeFileSync(wav,data);
    assert.notEqual(await key(),old);
  }
});
