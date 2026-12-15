import { createHash } from 'node:crypto';

export function disallowedMedia(text) {
  return /(?:^|[^a-z])(?:lib)?(?:x26[45]|fdk[-_]?aac)|--enable-(?:gpl|version3|nonfree|static)\b|(?<!disable-)(?<![a-z])(?:nonfree|gpl)(?:v?\d|[^a-z]|$)/i.test(text);
}

export function mediaNoticesErrors(notices, license) {
  const errors = [];
  if (!/LGPL-2\.1-or-later/.test(notices)
      || !/^([a-f0-9]{64})  https:\/\/ffmpeg\.org\/releases\/ffmpeg-[0-9.]+\.tar\.xz\r?$/m.test(notices)) {
    errors.push('THIRD_PARTY_NOTICES.md requires FFmpeg LGPL-2.1, an upstream source archive and SHA-256');
  }
  const hash = createHash('sha256').update(license.replace(/\r\n/g, '\n')).digest('hex');
  if (hash !== '246041b6ecf9bc32d718a62c57877c78b5eb397b6467e74ed7ae2626ab189c30') {
    errors.push('Missing or changed licenses/LGPL-2.1.txt');
  }
  return errors;
}

export function sameNames(actual, expected) {
  return Array.isArray(actual) && actual.length === expected.length
    && expected.every((name) => actual.includes(name));
}
