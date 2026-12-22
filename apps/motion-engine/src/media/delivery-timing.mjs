import { createHash } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';
import { readDeliveryTiming } from '../../../../packages/cvcap/src/timing.js';

const fail = error => ({ ok:false, error, sentImages:0 });
const PAGE = 6;

// Only the flattened movie and its fixed companion may be read. The host
// explicitly grants the companion by digest. Never follow paths inside JSON.
export async function loadTiming(assetPath, auth, hashMovie) {
  if (!auth?.allowed || auth.revoked || !auth.allowTiming) return fail('AUTH_DENIED');
  if (typeof assetPath !== 'string' || !/\.mp4$/i.test(assetPath)) return fail('EXPECTED_DELIVERED_MP4');
  const file = assetPath + '.timing.json';
  try {
    const stat = lstatSync(file);
    if (!stat.isFile() || stat.size > 8 * 1024 * 1024) return fail('INVALID_TIMING');
    const bytes = readFileSync(file);
    if (auth.timingDigest && createHash('sha256').update(bytes).digest('hex') !== auth.timingDigest) {
      return fail('TIMING_CHANGED');
    }
    const digest = await hashMovie(assetPath);
    if (auth.assetDigest && digest !== auth.assetDigest) return fail('SOURCE_CHANGED');
    const data = readDeliveryTiming(JSON.parse(bytes.toString('utf8')), digest);
    return { ok:true, data, digest };
  } catch (err) {
    if (err?.code === 'ENOENT') return fail('TIMING_OR_MOVIE_MISSING');
    return fail(err?.message === 'TIMING_MISMATCH' ? 'TIMING_MISMATCH' : 'INVALID_TIMING');
  }
}

export async function inspectTiming(assetPath, auth, offset, clickNumber, hashMovie) {
  if (!auth?.allowed || auth.revoked || !auth.allowTiming) return fail('AUTH_DENIED');
  if (!Number.isSafeInteger(offset) || offset < 0 ||
      (clickNumber != null && (!Number.isSafeInteger(clickNumber) || clickNumber < 1))) return fail('INVALID_RANGE');
  const loaded = await loadTiming(assetPath, auth, hashMovie);
  if (!loaded.ok) return loaded;
  const { data } = loaded;
  const { durationMs, clicksMs, cameraGapsMs, hasRedactions } = data;
  const base = { ok:true, clock:'output-ms', durationMs, hasRedactions, sentImages:0 };
  if (clickNumber != null) {
    const at = clicksMs[clickNumber - 1];
    if (at == null) return fail('CLICK_NOT_FOUND');
    const end = Math.min(at+1500, clicksMs[clickNumber] ?? durationMs);
    return { ...base, clickNumber, at, evidence:'recorded-click', result:'needs-review',
      reviewMs:[Math.max(0,at-250), Math.max(at+1,end)] };
  }
  const next = offset + PAGE;
  return { ...base, clickCount:clicksMs.length, gapCount:cameraGapsMs.length, offset,
    clicksMs:clicksMs.slice(offset,next), cameraGapsMs:cameraGapsMs.slice(offset,next),
    nextOffset:next < Math.max(clicksMs.length, cameraGapsMs.length) ? next : null };
}
