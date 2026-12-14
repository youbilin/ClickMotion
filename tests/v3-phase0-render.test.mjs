import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { probeHardwareEncoders, resolveEncoder, videoCodecArgs } from '../apps/motion-engine/src/render/hw-encoder.mjs';

test('ClickMotion hardware discovery checks an encoder can initialize', () => {
  const attempted = [];
  const result = probeHardwareEncoders({
    ffmpeg: 'fixture-ffmpeg',
    candidates: ['h264_nvenc', 'h264_qsv'],
    runProbe: (ffmpeg, args, options) => {
      assert.equal(ffmpeg, 'fixture-ffmpeg');
      assert.equal(options.encoding, 'utf8');
      assert.ok(args.includes('color=c=black:s=1920x1080:r=30'));
      const encoder = args[args.indexOf('-c:v') + 1];
      attempted.push(encoder);
      return { status: encoder === 'h264_qsv' ? 0 : 1 };
    },
  });

  assert.deepEqual(attempted, ['h264_nvenc', 'h264_qsv']);
  assert.deepEqual(result, { available: ['h264_qsv'], softwareFallback: 'libx264' });
});

test('ClickMotion auto-selection prefers working hardware and preserves software fallbacks', () => {
  const hardwareProbe = ({ candidates }) => ({
    available: candidates,
    softwareFallback: 'libx264',
  });

  assert.equal(resolveEncoder({ preferred: 'auto', hardwareEncoder: 'auto', probe: hardwareProbe }), process.platform === 'darwin' ? 'h264_videotoolbox' : 'h264_nvenc');
  for (const value of ['libx264', 'off', 'unknown']) {
    assert.equal(resolveEncoder({ hardwareEncoder: value, probe: () => assert.fail('unexpected probe') }), 'libx264');
  }
  assert.equal(resolveEncoder({ preferred: 'auto', hardwareEncoder: '0', probe: hardwareProbe }), 'libx264');
  assert.equal(resolveEncoder({ preferred: 'h264_qsv', probe: ({ candidates }) => ({ available: candidates, softwareFallback: 'libx264' }) }), 'h264_qsv');
  assert.equal(resolveEncoder({ preferred: 'h264_qsv', probe: () => ({ available: [], softwareFallback: 'libx264' }) }), 'libx264');
});

test('ClickMotion hardware encoders retain codec-specific FFmpeg arguments', () => {
  const nvencArgs = videoCodecArgs('h264_nvenc', { crf: 20, fps: 30 });
  const qsvArgs = videoCodecArgs('h264_qsv', { crf: 21, fps: 30 });
  const softwareArgs = videoCodecArgs('libx264', { crf: 19, preset: 'veryfast', fps: 30 });

  assert.deepEqual(nvencArgs.slice(0, 8), ['-c:v', 'h264_nvenc', '-preset', 'p5', '-rc', 'vbr', '-cq', '20']);
  assert.ok(qsvArgs.includes('-global_quality') && qsvArgs.includes('21'));
  assert.ok(softwareArgs.includes('libx264') && softwareArgs.includes('-crf') && softwareArgs.includes('19'));
});

test('ClickMotion hardware checks use the installed FFmpeg encoders and safe fallback', () => {
  const ffmpeg = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
  const version = spawnSync(ffmpeg, ['-version'], { stdio: 'ignore', windowsHide: true });
  const result = probeHardwareEncoders({ ffmpeg });

  assert.ok(Array.isArray(result.available));
  assert.equal(result.softwareFallback, 'libx264');
  if (version.status === 0) {
    assert.ok(result.available.every((encoder) => videoCodecArgs(encoder).includes(encoder)));
  } else {
    assert.deepEqual(result.available, []);
  }
});
