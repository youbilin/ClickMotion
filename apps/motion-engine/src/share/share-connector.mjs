/**
 * V4-9 User-Owned Storage Share Connector (E8).
 * Enforces strict deliverable-only sharing:
 * - Only audited `viewer-mp4` deliverables may be shared (never raw projects/history).
 * - Pins the deliverable digest before upload so mid-flight version swaps never alter the upload.
 * - Reports link revocation accurately (never claims revocation succeeded if storage lacks it).
 */

export function createShareConnector({
  destination = 'user-s3',
  supportsRevocation = true,
  uploadImpl = null,
  revokeImpl = null,
} = {}) {
  const receipts = new Map();
  let seq = 1;

  async function publish({
    deliverable,
    getCurrentDigest = null,
  } = {}) {
    if (!deliverable || typeof deliverable !== 'object') {
      return { ok: false, error: 'INVALID_DELIVERABLE' };
    }
    if (deliverable.deliveryTier !== 'viewer-mp4') {
      return {
        ok: false,
        error: 'UNSAFE_DELIVERY_TIER',
        message: 'Only audited viewer-mp4 deliverables can be shared; raw projects and source media are forbidden.',
      };
    }
    if (deliverable.audited !== true) {
      return {
        ok: false,
        error: 'UNAUDITED_DELIVERABLE',
        message: 'Deliverable must pass X3 audit before sharing.',
      };
    }
    if (!deliverable.assetDigest || !deliverable.filePath) {
      return { ok: false, error: 'MISSING_DIGEST_OR_PATH' };
    }

    // Pin the exact digest & path before starting upload
    const pinnedDigest = String(deliverable.assetDigest);
    const pinnedPath = String(deliverable.filePath);
    const shareId = `share-${seq++}`;

    const uploadFn = uploadImpl || (async ({ shareId: id, filePath, digest }) => ({
      url: `https://storage.example.invalid/${destination}/${id}/${digest.slice(0, 12)}.mp4`,
      uploadedPath: filePath,
      uploadedDigest: digest,
    }));

    const uploaded = await uploadFn({
      shareId,
      filePath: pinnedPath,
      digest: pinnedDigest,
      destination,
    });

    // Verify uploaded digest matches pinned digest (never silently switched to a newer version)
    if (uploaded.uploadedDigest && uploaded.uploadedDigest !== pinnedDigest) {
      return {
        ok: false,
        error: 'DIGEST_MISMATCH_AFTER_UPLOAD',
        expectedDigest: pinnedDigest,
        actualDigest: uploaded.uploadedDigest,
      };
    }

    const latestDigest = typeof getCurrentDigest === 'function' ? getCurrentDigest() : pinnedDigest;
    const receipt = {
      shareId,
      destination,
      assetDigest: pinnedDigest,
      url: uploaded.url,
      status: 'active',
      supportsRevocation: Boolean(supportsRevocation),
      newerLocalVersionExists: latestDigest !== pinnedDigest,
    };
    receipts.set(shareId, receipt);
    return { ok: true, receipt: { ...receipt } };
  }

  async function revoke(shareId) {
    const rec = receipts.get(shareId);
    if (!rec) return { ok: false, error: 'SHARE_NOT_FOUND', shareId };
    if (!rec.supportsRevocation) {
      rec.status = 'revocation-unsupported';
      return {
        ok: false,
        error: 'REVOCATION_UNSUPPORTED',
        receipt: { ...rec },
        message: 'Target storage does not support link revocation; existing link may remain accessible.',
      };
    }
    if (revokeImpl) {
      await revokeImpl({ shareId, destination: rec.destination, url: rec.url });
    }
    rec.status = 'revoked';
    return { ok: true, receipt: { ...rec } };
  }

  return {
    publish,
    revoke,
    getReceipt: (shareId) => (receipts.has(shareId) ? { ...receipts.get(shareId) } : null),
  };
}
