import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

/**
 * V4-7 Optional Capability & Plugin Registry (E4–E7).
 * Manages local/remote optional capabilities without forcing model downloads
 * or granting direct project write permissions.
 */

const SUPPORTED_CONTRACT_MAJOR = 1;
const PRIVACY_SENSITIVE_CAPABILITIES = new Set(['camera.segment']);

export function validateCapabilityManifest(manifest) {
  const errors = [];
  if (!manifest || typeof manifest !== 'object') {
    return { ok: false, errors: ['Manifest must be an object'] };
  }
  if (!manifest.id || typeof manifest.id !== 'string') errors.push('Missing manifest id');
  if (!manifest.version || typeof manifest.version !== 'string') errors.push('Missing manifest version');
  if (!Array.isArray(manifest.capabilities) || manifest.capabilities.length === 0) {
    errors.push('Manifest must declare at least one capability');
  } else {
    for (const cap of manifest.capabilities) {
      if (!cap?.id) errors.push('Capability missing id');
      if (cap?.contractVersion !== SUPPORTED_CONTRACT_MAJOR) {
        errors.push(`Incompatible contractVersion ${cap?.contractVersion} for ${cap?.id} (expected ${SUPPORTED_CONTRACT_MAJOR})`);
      }
    }
  }
  if (!['local', 'lan', 'cloud'].includes(manifest.execution)) {
    errors.push(`Invalid execution location: ${manifest.execution}`);
  }
  if (manifest.permissions?.projectWrite === true) {
    errors.push('Plugins are forbidden from requesting projectWrite permission');
  }
  return { ok: errors.length === 0, errors };
}

export function createCapabilityRegistry({ storePath = null } = {}) {
  let installed = new Map(); // id -> { manifest, enabled, previousManifest }

  if (storePath && existsSync(storePath)) {
    try {
      const parsed = JSON.parse(readFileSync(storePath, 'utf8'));
      const entries = Array.isArray(parsed?.installed) ? parsed.installed : [];
      for (const entry of entries) {
        if (entry?.manifest?.id) {
          installed.set(entry.manifest.id, {
            manifest: entry.manifest,
            enabled: entry.enabled !== false,
            previousManifest: entry.previousManifest || null,
          });
        }
      }
    } catch {
      // Ignore corrupt store and start clean; next mutation rewrites atomically.
    }
  }

  function commit(id, entry) {
    const next = new Map(installed);
    if (entry) next.set(id, entry);
    else next.delete(id);
    persist(next);
    installed = next;
  }

  function persist(next) {
    if (!storePath) return;
    mkdirSync(dirname(storePath), { recursive: true });
    const payload = {
      schema: 'clickmotion.capability-registry/1',
      installed: Array.from(next.values()),
    };
    const tmpPath = `${storePath}.tmp-${process.pid}-${Date.now()}`;
    try {
      writeFileSync(tmpPath, JSON.stringify(payload, null, 2), 'utf8');
      renameSync(tmpPath, storePath);
    } finally {
      rmSync(tmpPath, { force: true });
    }
  }

  function installOrUpgrade(manifest, { expectedSha256 = null, selfCheck = () => true, consentNetworkExpansion = false } = {}) {
    const check = validateCapabilityManifest(manifest);
    if (!check.ok) {
      return { ok: false, error: 'INVALID_MANIFEST', errors: check.errors };
    }
    if (expectedSha256 && manifest.sha256 !== expectedSha256) {
      return { ok: false, error: 'DIGEST_MISMATCH' };
    }

    const existing = installed.get(manifest.id);
    if (existing) {
      const hadNetwork = Boolean(existing.manifest.permissions?.network);
      const wantsNetwork = Boolean(manifest.permissions?.network);
      if (!hadNetwork && wantsNetwork && !consentNetworkExpansion) {
        return {
          ok: false,
          error: 'PERMISSION_EXPANSION_REQUIRES_CONSENT',
          previousVersion: existing.manifest.version,
        };
      }
    }

    // Self-check before atomic swap; failure preserves previous working version (E4)
    let passed = false;
    try {
      passed = Boolean(selfCheck(manifest));
    } catch {
      passed = false;
    }
    if (!passed) {
      return {
        ok: false,
        error: 'SELF_CHECK_FAILED',
        preservedVersion: existing?.manifest?.version || null,
      };
    }

    commit(manifest.id, {
      manifest: structuredClone(manifest),
      enabled: existing?.enabled ?? true,
      previousManifest: existing ? structuredClone(existing.manifest) : null,
    });
    return { ok: true, id: manifest.id, version: manifest.version };
  }

  function disable(id) {
    const rec = installed.get(id);
    if (!rec) return { ok: false, error: 'NOT_INSTALLED' };
    commit(id, { ...rec, enabled: false });
    return { ok: true, id, enabled: false };
  }

  function uninstall(id, { activeReferences = 0 } = {}) {
    const rec = installed.get(id);
    if (!rec) return { ok: false, error: 'NOT_INSTALLED' };
    if (activeReferences > 0) {
      return {
        ok: false,
        error: 'SHARED_RESOURCE_IN_USE',
        activeReferences,
        message: 'Shared model/package is still referenced; retained safely.',
      };
    }
    commit(id, null);
    return { ok: true, id, removed: true };
  }

  function resolveCapability(capabilityId, { allowNetwork = false, preferredProviderId = null } = {}) {
    const matches = [];
    for (const rec of installed.values()) {
      if (!rec.enabled) continue;
      const hasCap = rec.manifest.capabilities.some((c) => c.id === capabilityId);
      if (!hasCap) continue;
      if (rec.manifest.execution !== 'local' && !allowNetwork) continue;
      matches.push(rec.manifest);
    }
    if (matches.length === 0) {
      return { ok: false, error: 'CAPABILITY_UNAVAILABLE', capabilityId, allowNetwork };
    }
    if (preferredProviderId) {
      const pref = matches.find((m) => m.id === preferredProviderId);
      if (pref) return { ok: true, provider: pref };
    }
    // Prefer local providers first
    const local = matches.find((m) => m.execution === 'local');
    return { ok: true, provider: local || matches[0] };
  }

  function evaluateMissingCapabilityForProject(capabilityId, { hasBakedSafeCopy = false } = {}) {
    if (PRIVACY_SENSITIVE_CAPABILITIES.has(capabilityId)) {
      if (hasBakedSafeCopy) {
        return { canExport: true, mode: 'use-baked-safe-copy', requiresReinference: false };
      }
      return {
        canExport: false,
        error: 'MISSING_PRIVACY_CAPABILITY',
        message: 'Cannot export without exposing original background; reinstall package, use baked copy, or remove layer.',
      };
    }
    // Discovery/indexing capabilities (OCR, search, ASR) are not required to re-export adopted edits (E7)
    return { canExport: true, mode: 'use-adopted-edits', requiresReinference: false };
  }

  return {
    list: () => Array.from(installed.values()).map((r) => ({ ...r.manifest, enabled: r.enabled })),
    installOrUpgrade,
    disable,
    uninstall,
    resolveCapability,
    evaluateMissingCapabilityForProject,
  };
}
