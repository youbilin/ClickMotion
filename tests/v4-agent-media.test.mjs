import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inspectMedia, probeMedia } from '../apps/motion-engine/src/media/inspect-media.mjs';
import { createMediaEditSession } from '../apps/motion-engine/src/media/edit-media.mjs';

function makeSyntheticDayboardMp4(outPath) {
  // 6s @ 30fps (180 frames), 320x180, with two 400ms bright boxes at 1.2s–1.6s and 4.4s–4.8s
  execFileSync('ffmpeg', [
    '-v', 'error',
    '-y',
    '-f', 'lavfi',
    '-i', 'color=c=0x1e2430:s=320x180:r=30:d=6',
    '-vf',
    "drawbox=x=20:y=20:w=80:h=32:color=0xff5555@1.0:t=fill:enable='between(t,1.2,1.6)',"
    + "drawbox=x=20:y=20:w=80:h=32:color=0x44dd88@1.0:t=fill:enable='between(t,4.4,4.8)'",
    '-c:v', 'libx264',
    '-pix_fmt', 'yuv420p',
    outPath,
  ]);
}

test('E1/E2/E3: Offline MP4 inspect_media and non-destructive edit_media dual-intent workflow', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'clickmotion-v4-media-'));
  try {
    const srcMp4 = join(dir, 'source.mp4');
    makeSyntheticDayboardMp4(srcMp4);

    // 1. Capabilities check requires no model download and reports local processing
    const caps = await inspectMedia({
      action: 'capabilities',
      assetPath: srcMp4,
      clientCapabilities: { vision: false },
      authScope: { allowed: false, allowImages: false },
    });
    assert.equal(caps.ok, true);
    assert.equal(caps.processingLocation, 'local');
    assert.equal(caps.authorized, false);

    // 2. E3: Denied authorization blocks overview & detail
    const denied = await inspectMedia({
      action: 'overview',
      assetPath: srcMp4,
      authScope: { allowed: false, allowImages: false },
    });
    assert.equal(denied.ok, false);
    assert.equal(denied.error, 'AUTH_DENIED');

    // 3. E2: Text-only client gets visual change timestamps + pendingConfirmation (never claims to see pixels)
    const textOverview = await inspectMedia({
      action: 'overview',
      assetPath: srcMp4,
      clientCapabilities: { vision: false },
      authScope: { allowed: true, allowImages: false },
    });
    assert.equal(textOverview.ok, true);
    assert.ok(textOverview.observations.length >= 2, 'should detect both 400ms visual flashes at 5fps');
    assert.ok(textOverview.pendingConfirmation.length >= 2);
    assert.equal(textOverview.imagesReturned, 0);

    // 4. E3: Vision client with allowImages=true can fetch detail frame within budget, blocked once exhausted
    const framesDir = join(dir, 'frames');
    const detailOk = await inspectMedia({
      action: 'detail',
      assetPath: srcMp4,
      clientCapabilities: { vision: true },
      authScope: { allowed: true, allowImages: true },
      budget: { maxImageCalls: 1, usedImageCalls: 0 },
      timeMs: 1400,
      outDir: framesDir,
    });
    assert.equal(detailOk.ok, true);
    assert.equal(detailOk.sentImages, 1);
    assert.ok(existsSync(detailOk.framePath));

    const detailExhausted = await inspectMedia({
      action: 'detail',
      assetPath: srcMp4,
      clientCapabilities: { vision: true },
      authScope: { allowed: true, allowImages: true },
      budget: { maxImageCalls: 1, usedImageCalls: 1 },
      timeMs: 4600,
      outDir: framesDir,
    });
    assert.equal(detailExhausted.ok, false);
    assert.equal(detailExhausted.error, 'BUDGET_EXHAUSTED');

    // 5. E1: Dual-intent deterministic non-destructive editing (success demo vs issue repro)
    const session = await createMediaEditSession({ assetPath: srcMp4 });
    const srcMeta = await probeMedia(srcMp4);
    assert.equal(srcMeta.nbFrames, 180);

    const demoProposal = session.propose({
      baseRevision: 0,
      operationId: 'demo-cut-01',
      intent: 'Keep only the successful second attempt',
      clips: [
        { startMs: 0, endMs: 1000, reason: 'intro' },
        { startMs: 4000, endMs: 5200, reason: 'success-toast' },
      ],
    });
    assert.equal(demoProposal.ok, true);

    const demoOut = join(dir, 'demo-cut.mp4');
    const demoRender = await session.renderDraft(demoProposal.draft.draftId, demoOut);
    assert.equal(demoRender.ok, true);
    assert.equal(demoRender.sourceUnchanged, true);
    assert.equal(demoRender.outputMeta.nbFrames, 66); // 2.2s @ 30fps

    const issueProposal = session.propose({
      baseRevision: 0,
      operationId: 'issue-cut-01',
      intent: 'Preserve continuous context around first failure',
      clips: [{ startMs: 800, endMs: 2000, reason: 'failure-context' }],
    });
    assert.equal(issueProposal.ok, true);

    const issueOut = join(dir, 'issue-cut.mp4');
    const issueRender = await session.renderDraft(issueProposal.draft.draftId, issueOut);
    assert.equal(issueRender.ok, true);
    assert.equal(issueRender.sourceUnchanged, true);
    assert.equal(issueRender.outputMeta.nbFrames, 36); // 1.2s @ 30fps

    // Apply & stale revision conflict & undo
    const applied = session.apply(demoProposal.draft.draftId, { expectedRevision: 0 });
    assert.equal(applied.ok, true);
    assert.equal(applied.revision, 1);

    const stale = session.propose({
      baseRevision: 0,
      operationId: 'stale-op',
      clips: [{ startMs: 0, endMs: 1000 }],
    });
    assert.equal(stale.ok, false);
    assert.equal(stale.error, 'REVISION_CONFLICT');

    const undone = session.undo();
    assert.equal(undone.ok, true);
    assert.equal(undone.revision, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
