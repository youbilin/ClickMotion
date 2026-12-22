import path from 'node:path';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { updateJson } from '../project-store.mjs';
import { inspectMedia, sha256File } from './inspect-media.mjs';

const denied = (error = 'AUTH_DENIED') => ({ ok: false, error, sentImages: 0 });

// This object belongs to the host, never to tools/call arguments. Client hints
// may narrow the launcher's grant but cannot create or replenish one.
export function createInspectionTask(grant = null) {
  const valid = grant?.taskId && grant.recipient && grant.assetPath && grant.workspaceDir &&
    /^[a-f0-9]{64}$/.test(grant.assetDigest) && Number.isFinite(grant.expiresAt) &&
    Number.isSafeInteger(grant.maxImageCalls) && grant.maxImageCalls >= 0;
  const scope = valid ? Object.freeze({ ...grant, assetPath: path.resolve(grant.assetPath),
    workspaceDir: path.resolve(grant.workspaceDir) }) : null;
  let bound = false;
  let revoked = false;
  let used = 0;
  let limit = scope?.maxImageCalls ?? 0;
  const evidenceCache = {};
  let queue = Promise.resolve();
  const id = scope && createHash('sha256').update(scope.taskId).digest('hex');
  const ledger = scope && path.join(scope.workspaceDir, '.clickmotion', 'inspections', id + '.json');
  // A restarted worker for the same task must inherit its consumed budget and cancellation.
  function sync(count = 0, persist = false) {
    if (!scope) return;
    const merge = stored => {
      if (stored) {
        if (stored.recipient !== scope.recipient || stored.assetDigest !== scope.assetDigest ||
            stored.timingDigest !== scope.timingDigest ||
            stored.assetPath !== scope.assetPath || stored.expiresAt !== scope.expiresAt ||
            !Number.isSafeInteger(stored.used) || !Number.isSafeInteger(stored.limit)) revoked = true;
        revoked ||= stored.revoked === true;
        used = Math.max(used, stored.used);
        limit = Math.min(limit, stored.limit);
      }
      if (revoked || Date.now() >= scope.expiresAt || used + count > limit) count = 0;
      used += count;
      return { recipient: scope.recipient, assetDigest: scope.assetDigest, timingDigest:scope.timingDigest, assetPath: scope.assetPath,
        expiresAt: scope.expiresAt, revoked, limit, used };
    };
    if (persist) updateJson(ledger, merge);
    else if (fs.existsSync(ledger)) merge(JSON.parse(fs.readFileSync(ledger, 'utf8')));
    return count;
  }
  const authorized = () => scope && bound && !revoked && Date.now() < scope.expiresAt;

  async function run(args, signal) {
    sync();
    if (!authorized() || signal?.aborted) return denied();
    const requested = args.budget ?? {};
    const max = requested.maxImageCalls ?? limit;
    const claimed = requested.usedImageCalls ?? 0;
    if (![max, claimed].every(n => Number.isSafeInteger(n) && n >= 0)) return denied('INVALID_BUDGET');
    limit = Math.min(limit, max);
    used = Math.max(used, claimed);
    const result = await inspectMedia({
      action: args.action, assetPath: scope.assetPath, timeMs: args.timeMs ?? 0,
      evidenceCache,startMs:args.startMs,endMs:args.endMs,observationId:args.observationId,version:args.version,
      offset:args.offset, clickNumber:args.clickNumber,
      clientCapabilities: { vision: args.clientCapabilities?.vision === true },
      authScope: { allowed: true, assetDigest: scope.assetDigest,evidenceScope:[id,scope.recipient,scope.expiresAt],
        allowTiming: typeof scope.timingDigest === 'string' && /^[a-f0-9]{64}$/.test(scope.timingDigest),
        timingDigest: scope.timingDigest,
        allowImages: scope.allowImages === true && args.authScope?.allowImages === true },
      budget: { maxImageCalls: limit, usedImageCalls: used },
      outDir: path.join(scope.workspaceDir, 'media-frames'),
    });
    const count = result.imagesReturned ?? result.sentImages ?? 0;
    if (count && await sha256File(scope.assetPath) !== scope.assetDigest) return denied('SOURCE_CHANGED');
    if (!authorized() || signal?.aborted) return denied();
    const charged = sync(count, count > 0 || args.budget != null);
    if (!authorized()) return denied();
    if (charged !== count) return denied('BUDGET_EXHAUSTED');
    return { ...result, budgetUsed: used, remainingImageCalls: Math.max(0, limit - used) };
  }

  return {
    bindClient(name) {
      if (!scope || name !== scope.recipient) revoked = true;
      else bound = true;
    },
    revoke() { revoked = true; sync(0, true); },
    async inspect(args, workspaceDir, signal) {
      if (args.authScope?.revoked === true) {
        revoked = true;
        sync(0, true);
      }
      const matches = authorized() && args.taskId === scope.taskId && workspaceDir === scope.workspaceDir &&
        (!args.assetPath || path.resolve(args.assetPath) === scope.assetPath);
      if (!matches || args.authScope?.allowed !== true) {
        if (args.action === 'capabilities') return inspectMedia({ action: 'capabilities', budget: { maxImageCalls: 0 } });
        return denied();
      }
      // Serialize reservations, including simultaneous requests for the last image.
      const result = queue.then(() => run(args, signal));
      queue = result.catch(() => {});
      return result;
    },
  };
}
