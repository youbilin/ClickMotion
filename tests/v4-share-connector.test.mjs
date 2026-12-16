import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createShareConnector } from '../apps/motion-engine/src/share/share-connector.mjs';

test('E8: Share connector enforces audited viewer-mp4, pins digest across version swaps, and reports revocation honestly', async () => {
  const conn = createShareConnector({ destination: 'my-bucket', supportsRevocation: true });

  // Reject raw project / non-viewer tier
  const rawBlocked = await conn.publish({
    deliverable: { deliveryTier: 'local-author', audited: true, filePath: 'proj.cvcap', assetDigest: 'sha-raw' },
  });
  assert.equal(rawBlocked.ok, false);
  assert.equal(rawBlocked.error, 'UNSAFE_DELIVERY_TIER');

  // Reject unaudited MP4
  const unaudited = await conn.publish({
    deliverable: { deliveryTier: 'viewer-mp4', audited: false, filePath: 'out.mp4', assetDigest: 'sha-1' },
  });
  assert.equal(unaudited.ok, false);
  assert.equal(unaudited.error, 'UNAUDITED_DELIVERABLE');

  // Publish audited viewer-mp4 while local version changes mid-flight -> pinned digest is preserved
  let currentLocalDigest = 'sha-v1';
  const pub = await conn.publish({
    deliverable: { deliveryTier: 'viewer-mp4', audited: true, filePath: 'out-v1.mp4', assetDigest: 'sha-v1' },
    getCurrentDigest: () => {
      currentLocalDigest = 'sha-v2';
      return currentLocalDigest;
    },
  });
  assert.equal(pub.ok, true);
  assert.equal(pub.receipt.assetDigest, 'sha-v1');
  assert.equal(pub.receipt.newerLocalVersionExists, true);
  assert.equal(pub.receipt.status, 'active');

  // Revoke succeeds when supported
  const revoked = await conn.revoke(pub.receipt.shareId);
  assert.equal(revoked.ok, true);
  assert.equal(revoked.receipt.status, 'revoked');

  // Storage without revocation support must report REVOCATION_UNSUPPORTED honestly
  const noRevokeConn = createShareConnector({ destination: 'static-host', supportsRevocation: false });
  const pub2 = await noRevokeConn.publish({
    deliverable: { deliveryTier: 'viewer-mp4', audited: true, filePath: 'out-v2.mp4', assetDigest: 'sha-v2' },
  });
  const rev2 = await noRevokeConn.revoke(pub2.receipt.shareId);
  assert.equal(rev2.ok, false);
  assert.equal(rev2.error, 'REVOCATION_UNSUPPORTED');
  assert.equal(rev2.receipt.status, 'revocation-unsupported');
});
