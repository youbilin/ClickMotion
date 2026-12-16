/**
 * V4-5 Timeline Revision, Time Mapping & Privacy Delivery Gate (X2 / X3).
 * Handles non-destructive shot take swaps (e.g., Dayboard 60s -> 62s -> 60s),
 * preserves relative manual caption/comment overrides on downstream shots,
 * and blocks unsafe external handoffs when privacy redactions/cuts are unbaked.
 */

export function recomputeTimelineOffsets(shots) {
  let cursorMs = 0;
  const derived = shots.map((shot) => {
    const startMs = cursorMs;
    const durationMs = Math.max(0, Math.round(Number(shot.durationMs) || 0));
    const endMs = startMs + durationMs;
    cursorMs = endMs;

    const captions = (shot.captions || []).map((cap) => ({
      ...cap,
      globalStartMs: startMs + cap.localStartMs,
      globalEndMs: startMs + cap.localEndMs,
    }));

    const comments = (shot.comments || []).map((cmt) =>
      cmt.timeDomain === 'global-absolute'
        ? { ...cmt, needsReview: true }
        : { ...cmt, globalTimeMs: startMs + cmt.localTimeMs },
    );

    return {
      ...shot,
      startMs,
      endMs,
      durationMs,
      captions,
      comments,
    };
  });

  return {
    totalDurationMs: cursorMs,
    shots: derived,
  };
}

/**
 * X3 Privacy Delivery Gate: blocks external handoff if source cuts, masks,
 * or portrait background removals have not been baked into a safe media copy.
 */
export function evaluatePrivacyDeliveryGate({
  deliveryTier = 'local-author',
  privacyAudit = null,
} = {}) {
  if (deliveryTier === 'local-author') {
    return { allowed: true, reasons: [] };
  }
  const audit = privacyAudit && typeof privacyAudit === 'object' ? privacyAudit : null;
  if (!audit || Object.keys(audit).length === 0) {
    return {
      allowed: false,
      reasons: ['Missing privacy audit for external delivery tier; verify or bake safe copy before delivery.'],
      recoveryAction: 'return-to-capture-bake-safe-copy',
    };
  }
  const reasons = [];
  if (Number(audit.unbakedMasks) > 0) {
    reasons.push('Unbaked privacy masks detected; bake pixel redactions before external delivery.');
  }
  if (Number(audit.unbakedCuts) > 0) {
    reasons.push('Unbaked source cuts detected; physically remove trimmed frames/audio before delivery.');
  }
  if (audit.unbakedPortraitRemoval === true) {
    reasons.push('Camera background removal is not baked; missing model could expose original background.');
  }
  if (audit.missingRequiredCapability === true) {
    reasons.push('Required privacy capability is unavailable; cannot produce safe external copy.');
  }
  return {
    allowed: reasons.length === 0,
    reasons,
    recoveryAction: reasons.length > 0 ? 'return-to-capture-bake-safe-copy' : null,
  };
}

/**
 * Apply a new shot take to a Motion timeline revision atomically,
 * shifting downstream shots while preserving relative manual edits.
 */
export function applyShotTakeSwap(
  timeline,
  {
    shotId,
    takeId,
    effectiveDurationMs,
    assetDigest,
    baseRevision,
    deliveryTier = 'local-author',
    privacyAudit = {},
  },
) {
  if (baseRevision !== timeline.revision) {
    return {
      ok: false,
      error: 'REVISION_CONFLICT',
      currentRevision: timeline.revision,
    };
  }

  const gate = evaluatePrivacyDeliveryGate({ deliveryTier, privacyAudit });
  if (!gate.allowed) {
    return {
      ok: false,
      error: 'PRIVACY_DELIVERY_BLOCKED',
      reasons: gate.reasons,
      recoveryAction: gate.recoveryAction,
    };
  }

  const idx = timeline.shots.findIndex((s) => s.shotId === shotId);
  if (idx < 0) {
    return { ok: false, error: 'SHOT_NOT_FOUND', shotId };
  }

  const nextShots = timeline.shots.map((s, i) => {
    if (i !== idx) return { ...s };
    const prevSnapshot = {
      takeId: s.activeTakeId,
      durationMs: s.durationMs,
      assetDigest: s.assetDigest,
    };
    return {
      ...s,
      activeTakeId: takeId,
      durationMs: Math.round(effectiveDurationMs),
      assetDigest,
      takeHistory: [...(s.takeHistory || []), prevSnapshot],
    };
  });

  const derived = recomputeTimelineOffsets(nextShots);
  return {
    ok: true,
    timeline: {
      ...timeline,
      revision: timeline.revision + 1,
      totalDurationMs: derived.totalDurationMs,
      shots: derived.shots,
    },
  };
}

/**
 * Revert the most recent take swap for `shotId`, restoring previous duration and global offsets.
 */
export function revertShotTakeSwap(timeline, { shotId }) {
  const idx = timeline.shots.findIndex((s) => s.shotId === shotId);
  if (idx < 0) {
    return { ok: false, error: 'SHOT_NOT_FOUND', shotId };
  }
  const target = timeline.shots[idx];
  const history = target.takeHistory || [];
  if (history.length === 0) {
    return { ok: false, error: 'NO_TAKE_HISTORY', shotId };
  }
  const prev = history[history.length - 1];
  const nextShots = timeline.shots.map((s, i) => {
    if (i !== idx) return { ...s };
    return {
      ...s,
      activeTakeId: prev.takeId,
      durationMs: prev.durationMs,
      assetDigest: prev.assetDigest,
      takeHistory: history.slice(0, -1),
    };
  });
  const derived = recomputeTimelineOffsets(nextShots);
  return {
    ok: true,
    timeline: {
      ...timeline,
      revision: timeline.revision + 1,
      totalDurationMs: derived.totalDurationMs,
      shots: derived.shots,
    },
  };
}
