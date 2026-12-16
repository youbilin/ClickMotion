import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCapabilityRegistry } from '../apps/motion-engine/src/plugins/capability-registry.mjs';

const localOcrV1 = {
  id: 'official.local-ocr',
  version: '1.0.0',
  sha256: 'abc123',
  capabilities: [{ id: 'vision.ocr', contractVersion: 1, input: 'image-crop', output: 'text-regions' }],
  execution: 'local',
  permissions: { network: false, projectWrite: false },
};

const cloudOcr = {
  id: 'cloud.ocr',
  version: '1.0.0',
  sha256: 'def456',
  capabilities: [{ id: 'vision.ocr', contractVersion: 1, input: 'image-crop', output: 'text-regions' }],
  execution: 'cloud',
  permissions: { network: true, projectWrite: false },
};

test('E4/E5/E6/E7: Capability registry enforces digest, rollback, consent, offline boundary, and safe project fallback', () => {
  const reg = createCapabilityRegistry();

  // E4: Digest mismatch rejected
  const badDigest = reg.installOrUpgrade(localOcrV1, { expectedSha256: 'wrong' });
  assert.equal(badDigest.ok, false);
  assert.equal(badDigest.error, 'DIGEST_MISMATCH');

  // E4: Incompatible contractVersion rejected
  const badContract = reg.installOrUpgrade({
    ...localOcrV1,
    capabilities: [{ id: 'vision.ocr', contractVersion: 2 }],
  });
  assert.equal(badContract.ok, false);
  assert.equal(badContract.error, 'INVALID_MANIFEST');

  // Install v1.0.0
  assert.equal(reg.installOrUpgrade(localOcrV1, { expectedSha256: 'abc123' }).ok, true);

  // E4: Failed self-check during upgrade preserves v1.0.0
  const failedUpgrade = reg.installOrUpgrade(
    { ...localOcrV1, version: '1.1.0' },
    { selfCheck: () => false },
  );
  assert.equal(failedUpgrade.ok, false);
  assert.equal(failedUpgrade.error, 'SELF_CHECK_FAILED');
  assert.equal(failedUpgrade.preservedVersion, '1.0.0');
  assert.equal(reg.list()[0].version, '1.0.0');

  // E4: Network permission expansion requires explicit consent
  const netExpand = reg.installOrUpgrade({
    ...localOcrV1,
    version: '1.2.0',
    permissions: { network: true, projectWrite: false },
  });
  assert.equal(netExpand.ok, false);
  assert.equal(netExpand.error, 'PERMISSION_EXPANSION_REQUIRES_CONSENT');

  // E6: Disable local OCR + install cloud OCR -> offline resolve must NOT silently fall back to cloud
  assert.equal(reg.installOrUpgrade(cloudOcr).ok, true);
  assert.equal(reg.disable('official.local-ocr').ok, true);
  const offlineResolve = reg.resolveCapability('vision.ocr', { allowNetwork: false });
  assert.equal(offlineResolve.ok, false);
  assert.equal(offlineResolve.error, 'CAPABILITY_UNAVAILABLE');
  const onlineResolve = reg.resolveCapability('vision.ocr', { allowNetwork: true });
  assert.equal(onlineResolve.ok, true);
  assert.equal(onlineResolve.provider.id, 'cloud.ocr');

  // E5: Shared resource still referenced by another app/task is retained on uninstall
  const retained = reg.uninstall('official.local-ocr', { activeReferences: 1 });
  assert.equal(retained.ok, false);
  assert.equal(retained.error, 'SHARED_RESOURCE_IN_USE');

  // E7: Missing OCR allows re-exporting adopted edits; missing camera.segment blocks unless baked safe copy exists
  assert.equal(reg.evaluateMissingCapabilityForProject('vision.ocr').canExport, true);
  assert.equal(reg.evaluateMissingCapabilityForProject('camera.segment', { hasBakedSafeCopy: false }).canExport, false);
  assert.equal(reg.evaluateMissingCapabilityForProject('camera.segment', { hasBakedSafeCopy: true }).canExport, true);
});
