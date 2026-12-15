import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { mixMasterAudio } from './audio-mixer.mjs';
import { runMediaCommand } from './media.mjs';
import { scoreFiles } from './score-engine.mjs';
import { fileHash } from './segment-cache.mjs';

const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
const runtime = ['audio-mixer.mjs', 'score-engine.mjs', 'media.mjs', 'audio-cache.mjs']
  .map((name) => hash(fs.readFileSync(new URL(name, import.meta.url))));

async function fingerprint({ voiceovers, transitions, scorePreset, totalDurationMs, targetLufs, ffmpeg, signal }, version) {
  const files = new Map();
  const voices = [];
  for (const vo of voiceovers) {
    if (!vo?.wavPath || !fs.existsSync(vo.wavPath)) continue;
    if (!files.has(vo.wavPath)) files.set(vo.wavPath, await fileHash(vo.wavPath, signal));
    voices.push([files.get(vo.wavPath), vo.startMs, Number.isFinite(Number(vo.gain)) ? Number(vo.gain) : 0.94]);
  }
  const bank = scoreFiles(scorePreset, transitions).map((file) => hash(fs.readFileSync(file)));
  return hash(JSON.stringify({ runtime, version, ffmpeg, totalDurationMs, targetLufs, scorePreset, voices, bank,
    transitions: scorePreset === 'silent' ? [] : transitions }));
}

// The delivered master is the only copy. The cache keeps one small receipt,
// never an extra archive of voice recordings or paths supplied by a project.
export async function renderAudio(options, cacheDir) {
  const { outputWavPath, ffmpeg, signal } = options;
  if (!cacheDir) return { ...await mixMasterAudio(options), cacheHit: false };
  const receipt = path.join(cacheDir, 'audio.json');
  const { stdout } = await runMediaCommand(ffmpeg, ['-version'], { signal });
  const version = hash(stdout);
  const key = await fingerprint(options, version);
  try {
    const { digest, loudness, checksum } = JSON.parse(fs.readFileSync(receipt, 'utf8')) ?? {};
    if (checksum === hash(JSON.stringify([key, digest, loudness])) && digest === await fileHash(outputWavPath, signal)) {
      return { wavPath: outputWavPath, loudness, cacheHit: true };
    }
  } catch (error) {
    if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
  }

  const tmp = outputWavPath + '.' + randomUUID() + '.wav';
  const metadata = receipt + '.' + randomUUID();
  try {
    const { loudness } = await mixMasterAudio({ ...options, outputWavPath: tmp });
    const digest = await fileHash(tmp, signal);
    if (key !== await fingerprint(options, version)) throw new Error('Audio inputs changed during mix. Render again.');
    const checksum = hash(JSON.stringify([key, digest, loudness]));
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.writeFileSync(metadata, JSON.stringify({ digest, loudness, checksum }));
    signal?.throwIfAborted();
    fs.renameSync(tmp, outputWavPath);
    fs.renameSync(metadata, receipt);
    return { wavPath: outputWavPath, loudness, cacheHit: false };
  } finally {
    fs.rmSync(tmp, { force: true });
    fs.rmSync(metadata, { force: true });
  }
}
