import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createMediaRef,
  createObservationRecord,
  validateMediaRef,
} from '../packages/cvcap/index.js';

test('V4-4/V4-5 CVCap public media-ref supports both MP4 and CVCap without fabricating MP4 events', () => {
  const mp4Ref = createMediaRef({
    assetId: 'asset-dayboard-mp4',
    kind: 'mp4',
    digest: 'sha256-dayboard',
    width: 480,
    height: 252,
    durationMs: 12000,
    capabilities: { hasAudio: false, hasEvents: true }, // should be forced false for mp4
  });
  assert.equal(mp4Ref.capabilities.hasEvents, false);
  assert.equal(validateMediaRef(mp4Ref).ok, true);

  // Manually forging hasEvents=true on MP4 must fail validation
  const forged = { ...mp4Ref, capabilities: { ...mp4Ref.capabilities, hasEvents: true } };
  assert.equal(validateMediaRef(forged).ok, false);

  const cvcapRef = createMediaRef({
    assetId: 'asset-shot-3',
    kind: 'cvcap',
    digest: 'sha256-shot3',
    width: 1920,
    height: 1080,
    durationMs: 22000,
    capabilities: { hasAudio: true, hasEvents: true },
  });
  assert.equal(cvcapRef.capabilities.hasEvents, true);
  assert.equal(validateMediaRef(cvcapRef).ok, true);

  const obs = createObservationRecord({
    observationId: 'obs-02',
    assetId: mp4Ref.assetId,
    assetDigest: mp4Ref.digest,
    sourceRangeMs: [2500, 2900],
    source: 'visual-change',
    region: { x: 0.1, y: 0.1, w: 0.2, h: 0.1 },
  });
  assert.deepEqual(obs.sourceRangeMs, [2500, 2900]);
  assert.equal(obs.privacyScope, 'local-only');
});
