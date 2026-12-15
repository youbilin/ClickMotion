import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const base = resolve(process.argv[2] || 'apps/capture-studio/src-tauri');
const dir = join(base, 'resources', 'bin');
const expected = [
  'avcodec-62.dll', 'avdevice-62.dll', 'avfilter-11.dll', 'avformat-62.dll', 'avutil-60.dll',
  'swresample-6.dll', 'swscale-9.dll', 'libopenh264.dll', 'libvpl.dll', 'ffmpeg.exe', 'ffprobe.exe',
];
assert.deepEqual(readdirSync(dir).sort(), [...expected, 'SHA256SUMS'].sort(), 'Unexpected media payload');
const hashes = readFileSync(join(dir, 'SHA256SUMS'), 'utf8').trim().split(/\r?\n/);
assert.equal(hashes.length, expected.length);
for (const name of expected) {
  const digest = createHash('sha256').update(readFileSync(join(dir, name))).digest('hex');
  assert.ok(hashes.includes(`${digest}  ${name}`), `Media hash mismatch for ${name}`);
}
const ffmpeg = (...args) => execFileSync(join(dir, 'ffmpeg.exe'), ['-hide_banner', ...args],
  { encoding: 'utf8', windowsHide: true, timeout: 30000 });
const version = ffmpeg('-version');
assert.match(version, /^ffmpeg version 8\.1\.2\s/);
for (const flag of ['enable-shared', 'disable-static', 'disable-gpl', 'disable-nonfree', 'disable-version3']) {
  assert.ok(version.includes('--' + flag), 'Missing ' + flag);
}
assert.doesNotMatch(version, /--enable-(?:gpl|nonfree|version3|libx26[45]|libfdk)/i);
assert.match(ffmpeg('-L'), /Lesser General Public[\s\S]+version 2\.1/i);
const encoders = ffmpeg('-encoders');
assert.doesNotMatch(encoders, /libx26[45]|libfdk/i);
for (const name of ['libopenh264', 'h264_nvenc', 'h264_qsv', 'h264_amf', 'gif', 'ffv1', 'aac']) {
  assert.ok(encoders.split(/\s+/).includes(name), 'Missing encoder ' + name);
}
const temp = mkdtempSync(join(tmpdir(), 'clickcapture-media-'));
try {
  const mp4 = join(temp, 'check.mp4');
  ffmpeg('-v', 'error', '-f', 'lavfi', '-i', 'color=s=1920x1080:r=30:d=0.2,format=rgba',
    '-f', 'lavfi', '-i', 'sine=frequency=1000:duration=0.2', '-c:v', 'libopenh264',
    '-profile:v', 'constrained_baseline', '-rc_mode', 'bitrate', '-b:v', '12M', '-maxrate', '15M',
    '-bufsize', '24M', '-pix_fmt', 'yuv420p', '-c:a', 'aac', mp4);
  const streams = execFileSync(join(dir, 'ffprobe.exe'),
    ['-v', 'error', '-show_entries', 'stream=codec_name,nb_frames', '-of', 'json', mp4],
    { encoding: 'utf8', windowsHide: true, timeout: 15000 });
  const { streams: [video, audio] } = JSON.parse(streams);
  assert.equal(video.codec_name, 'h264');
  assert.equal(Number(video.nb_frames), 6);
  assert.equal(audio.codec_name, 'aac');
  console.log('Verified shared media binaries and 1080p OpenH264/AAC export in', dir);
} finally {
  rmSync(temp, { recursive: true, force: true });
}
