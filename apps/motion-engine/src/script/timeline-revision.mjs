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

function findSegmentIndex(segments, shotId) {
  const idx = segments.findIndex(
    (s) => s.desktopShot?.shotId === shotId || s.shotId === shotId || s.props?.shotId === shotId,
  );
  return idx >= 0 ? idx : segments.findIndex(s => s.id === shotId);
}

function recomputeComposedSegments(segments, { shiftedFromMs, deltaMs, captions = [], voiceovers = [] }) {
  let cursorMs = 0;
  const derivedSegments = segments.map((seg) => {
    const startMs = cursorMs;
    const durationMs = Math.max(0, Math.round(Number(seg.durationMs) || 0));
    const endMs = startMs + durationMs;
    cursorMs = endMs;
    return { ...seg, startMs, durationMs, endMs };
  });

  const shiftCue = (item) => {
    if (!item || typeof item !== 'object') return item;
    const start = Number(item.startMs);
    if (!Number.isFinite(start) || start < shiftedFromMs) return { ...item };
    const end = Number(item.endMs);
    return {
      ...item,
      startMs: Math.max(0, start + deltaMs),
      ...(Number.isFinite(end) ? { endMs: Math.max(0, end + deltaMs) } : {}),
    };
  };

  return {
    totalDurationMs: cursorMs,
    segments: derivedSegments,
    captions: Array.isArray(captions) ? captions.map(shiftCue) : captions,
    voiceovers: Array.isArray(voiceovers) ? voiceovers.map(shiftCue) : voiceovers,
  };
}

/**
 * Apply a new shot take to a Motion timeline revision atomically,
 * shifting downstream shots while preserving relative manual edits.
 * Supports both `timeline.shots` and composed `clickmotion.timeline/1` (`timeline.segments`).
 */
export function applyShotTakeSwap(
  timeline,
  {
    shotId,
    takeId,
    effectiveDurationMs,
    assetDigest,
    cvcapPath = null,
    baseRevision,
    deliveryTier = 'local-author',
    privacyAudit = {},
  },
) {
  const currentRevision = Number(timeline.revision) || 1;
  if (baseRevision !== currentRevision) {
    return {
      ok: false,
      error: 'REVISION_CONFLICT',
      currentRevision,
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

  if (Array.isArray(timeline.segments) && !Array.isArray(timeline.shots)) {
    const idx = findSegmentIndex(timeline.segments, shotId);
    if (idx < 0) {
      return { ok: false, error: 'SHOT_NOT_FOUND', shotId };
    }
    const target = timeline.segments[idx];
    const oldEndMs = Number(target.endMs) || ((Number(target.startMs) || 0) + (Number(target.durationMs) || 0));
    const nextDurationMs = Math.max(0, Math.round(effectiveDurationMs));
    const deltaMs = nextDurationMs - (Number(target.durationMs) || 0);
    const prevCvcapPath = timeline.cvcapMounts?.[target.id] ?? null;

    const nextSegments = timeline.segments.map((s, i) => {
      if (i !== idx) return { ...s };
      const prevSnapshot = {
        takeId: s.activeTakeId || null,
        durationMs: s.durationMs,
        assetDigest: s.assetDigest || null,
        cvcapPath: prevCvcapPath,
        cvcapUrl: s.props?.cvcapUrl ?? null,
      };
      return {
        ...s,
        ...(cvcapPath && { props: { ...s.props, cvcapUrl: `/cvcap/${s.id}` } }),
        activeTakeId: takeId,
        durationMs: nextDurationMs,
        assetDigest,
        takeHistory: [...(s.takeHistory || []), prevSnapshot],
      };
    });

    const derived = recomputeComposedSegments(nextSegments, {
      shiftedFromMs: oldEndMs,
      deltaMs,
      captions: timeline.captions,
      voiceovers: timeline.voiceovers,
    });
    const nextCvcapMounts = { ...(timeline.cvcapMounts || {}) };
    if (cvcapPath) {
      nextCvcapMounts[target.id] = cvcapPath;
    }

    return {
      ok: true,
      timeline: {
        ...timeline,
        revision: currentRevision + 1,
        totalDurationMs: derived.totalDurationMs,
        segments: derived.segments,
        captions: derived.captions,
        voiceovers: derived.voiceovers,
        cvcapMounts: nextCvcapMounts,
      },
    };
  }

  const idx = (timeline.shots || []).findIndex((s) => s.shotId === shotId);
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
      revision: currentRevision + 1,
      totalDurationMs: derived.totalDurationMs,
      shots: derived.shots,
    },
  };
}

/**
 * Revert the most recent take swap for `shotId`, restoring previous duration and global offsets.
 */
export function revertShotTakeSwap(timeline, { shotId }) {
  const currentRevision = Number(timeline.revision) || 1;
  if (Array.isArray(timeline.segments) && !Array.isArray(timeline.shots)) {
    const idx = findSegmentIndex(timeline.segments, shotId);
    if (idx < 0) {
      return { ok: false, error: 'SHOT_NOT_FOUND', shotId };
    }
    const target = timeline.segments[idx];
    const history = target.takeHistory || [];
    if (history.length === 0) {
      return { ok: false, error: 'NO_TAKE_HISTORY', shotId };
    }
    const prev = history[history.length - 1];
    const oldEndMs = Number(target.endMs) || ((Number(target.startMs) || 0) + (Number(target.durationMs) || 0));
    const deltaMs = (Number(prev.durationMs) || 0) - (Number(target.durationMs) || 0);

    const nextSegments = timeline.segments.map((s, i) => {
      if (i !== idx) return { ...s };
      return {
        ...s,
        ...(Object.hasOwn(prev, 'cvcapUrl') && { props: { ...s.props, cvcapUrl: prev.cvcapUrl } }),
        activeTakeId: prev.takeId,
        durationMs: prev.durationMs,
        assetDigest: prev.assetDigest,
        takeHistory: history.slice(0, -1),
      };
    });

    const derived = recomputeComposedSegments(nextSegments, {
      shiftedFromMs: oldEndMs,
      deltaMs,
      captions: timeline.captions,
      voiceovers: timeline.voiceovers,
    });
    const nextCvcapMounts = { ...(timeline.cvcapMounts || {}) };
    if (prev.cvcapPath) {
      nextCvcapMounts[target.id] = prev.cvcapPath;
    } else {
      delete nextCvcapMounts[target.id];
    }

    return {
      ok: true,
      timeline: {
        ...timeline,
        revision: currentRevision + 1,
        totalDurationMs: derived.totalDurationMs,
        segments: derived.segments,
        captions: derived.captions,
        voiceovers: derived.voiceovers,
        cvcapMounts: nextCvcapMounts,
      },
    };
  }

  const idx = (timeline.shots || []).findIndex((s) => s.shotId === shotId);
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
      revision: currentRevision + 1,
      totalDurationMs: derived.totalDurationMs,
      shots: derived.shots,
    },
  };
}
