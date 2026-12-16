import fs from 'node:fs';
import path from 'node:path';
import { validateEditRecipe, validateManifest } from '../../../../packages/cvcap/index.js';
import { resolveInsidePackage } from '../../../../packages/cvcap/src/reader.js';
import { evaluatePrivacyDeliveryGate } from '../script/timeline-revision.mjs';

// Check the raw recipe before normalization can discard malformed entries.
// Re-read at both boundaries because a package can change after composition.
function auditMount(dir) {
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
  const check = validateManifest(manifest);
  if (!check.ok) throw new Error(check.errors.join(', '));
  const track = manifest.tracks.edit;
  if (track != null && (typeof track !== 'string' || !track.trim())) throw new Error('Invalid edit track');
  const file = resolveInsidePackage(dir, track ?? 'edit.json');
  if (track == null && !fs.existsSync(file)) return { unbakedCuts: 0, unbakedMasks: 0 };
  const edit = JSON.parse(fs.readFileSync(file, 'utf8'));
  const valid = validateEditRecipe(edit);
  if (!valid.ok) throw new Error(valid.errors.join(', '));
  return {
    unbakedMasks: edit.redactions.length,
    unbakedCuts: edit.cuts.length,
    unbakedPortraitRemoval: [edit.cameraPip?.backgroundRemoval, edit.cameraPip?.backgroundMode]
      .some(mode => mode != null && mode !== 'none'),
  };
}

export function checkMountPrivacy(timeline) {
  for (const [id, dir] of Object.entries(timeline.cvcapMounts || {})) {
    try {
      const gate = evaluatePrivacyDeliveryGate({ deliveryTier: 'viewer-mp4', privacyAudit: auditMount(dir) });
      if (!gate.allowed) return `PRIVACY_DELIVERY_BLOCKED: ${id}: ${gate.reasons.join(' ')}`;
    } catch (error) {
      return `PRIVACY_DELIVERY_BLOCKED: ${id}: cannot verify edit recipe. ${error.message}`;
    }
  }
  return null;
}
