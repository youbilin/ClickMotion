import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const cliPath = resolve('apps/motion-engine/src/cli.mjs');

test('ClickMotion CLI inspect-media and edit-media work offline on MP4', () => {
  const dir = mkdtempSync(join(tmpdir(), 'clickmotion-cli-v4-'));
  try {
    const srcMp4 = join(dir, 'clip.mp4');
    execFileSync('ffmpeg', [
      '-v', 'error', '-y',
      '-f', 'lavfi', '-i', 'color=c=0x111827:s=160x96:r=30:d=3',
      '-vf', "drawbox=x=16:y=16:w=48:h=24:color=0x22c55e@1.0:t=fill:enable='between(t,1.0,1.6)'",
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
      srcMp4,
    ]);

    const inspectOut = execFileSync(
      process.execPath,
      [cliPath, 'inspect-media', '--file', srcMp4, '--action', 'overview'],
      { encoding: 'utf8' },
    );
    const inspected = JSON.parse(inspectOut);
    assert.equal(inspected.ok, true);
    assert.equal(inspected.meta.nbFrames, 90);
    assert.ok(inspected.observations.length >= 1);

    const clipsJson = join(dir, 'clips.json');
    writeFileSync(clipsJson, JSON.stringify([{ startMs: 800, endMs: 1800, reason: 'green-box' }]));
    const outMp4 = join(dir, 'cut.mp4');

    const editOut = execFileSync(
      process.execPath,
      [cliPath, 'edit-media', '--file', srcMp4, '--clips', clipsJson, '--out', outMp4],
      { encoding: 'utf8' },
    );
    const edited = JSON.parse(editOut);
    assert.equal(edited.ok, true);
    assert.equal(edited.render.sourceUnchanged, true);
    assert.equal(edited.render.outputMeta.nbFrames, 30);
    assert.ok(existsSync(outMp4));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
