import { dirname, join } from 'node:path';
import { readProject } from './workspace.mjs';
import { setScriptBlocks } from './editing.mjs';
import {
  approveGate,
  auditProduction,
  gateStatus,
  planningInputs,
  renderRoughCut,
  submitGateArtifact,
} from './production.mjs';
import { planStoryboard } from './storyboard-planner.mjs';
import { auditScriptGovernance } from './script-audit.mjs';

const CHECKPOINT_GATES = Object.freeze({
  plan: ['G0', 'G1', 'G2', 'G3'],
  preview: ['G4', 'G5', 'G6'],
  release: ['G7', 'G8'],
});

function buildDefaultFactsFromCaptures(project, brief) {
  const urls = (project.captures || [])
    .map((c) => ({ title: c.title || c.label || c.id, url: c.pageUrl }))
    .filter((item) => /^https?:\/\/[^\s/]+/i.test(item.url || ''));
  if (!urls.length) return [];
  const topics = Array.isArray(brief?.mustInclude) && brief.mustInclude.length ? brief.mustInclude : [brief?.topic || 'Product'];
  return topics.map((topic, idx) => {
    const src = urls[idx % urls.length];
    let publisher = 'Captured site';
    try { publisher = new URL(src.url).hostname; } catch {}
    return {
      id: `f.cap${idx}`,
      claim: `${brief?.topic || 'Product'}: ${topic}`,
      covers: [topic],
      confidence: 'medium',
      sources: [{ title: src.title, publisher, url: src.url }],
    };
  });
}

function approvePendingInRange(projectPath, gateList, { note, expectedRevision, renderHash }) {
  let status = gateStatus(projectPath, ...(expectedRevision !== undefined ? [{ expectedRevision }] : []));
  const approved = [];
  for (const gate of gateList) {
    if (status.gates?.[gate]?.status === 'machine-passed') {
      status = approveGate(projectPath, {
        gate,
        confirmed: true,
        note: note || `Approved ${gate}`,
        expectedRevision: status.revision,
        ...(gate === 'G8' && renderHash ? { renderHash } : {}),
      });
      approved.push(gate);
    }
  }
  return { status, approved };
}

/**
 * Atomic planning checkpoint (G0 Brief -> G1 Facts -> G2 Script -> G3 Storyboard).
 */
export async function streamlinedPlan(projectPath, payload = {}) {
  const initial = readProject(projectPath);
  if (payload.expectedRevision !== undefined && initial.project.revision !== payload.expectedRevision) {
    throw new Error('The project changed. Reload before editing.');
  }
  const status0 = gateStatus(projectPath);
  if (status0.mode === 'legacy') throw new Error('Initialize production before streamlined planning.');

  const note = String(payload.note || 'Plan reviewed and approved').trim();
  const autoApprove = payload.autoApprove === true || payload.confirmed === true;
  const issues = [];
  let status = status0;

  // 1. G0 Brief
  if (payload.brief) {
    const res0 = await submitGateArtifact(projectPath, { gate: 'G0', artifact: payload.brief, expectedRevision: status.revision });
    status = res0;
    if (!res0.ok) return { checkpoint: 'plan', stage: 'G0', ok: false, issues: res0.issues, status, revision: status.revision };
    if (autoApprove && status.gates.G0.status === 'machine-passed') {
      status = approveGate(projectPath, { gate: 'G0', confirmed: true, note, expectedRevision: status.revision });
    }
  }

  if (status.gates.G0.status === 'machine-failed' || status.gates.G0.status === 'pending') {
    return { checkpoint: 'plan', stage: 'G0', ok: false, issues: ['Submit and approve brief (G0).'], status, revision: status.revision };
  }
  if (status.gates.G0.status === 'machine-passed') {
    return { checkpoint: 'plan', stage: 'G0', ok: true, awaitingApproval: true, issues: [], status, revision: status.revision };
  }

  // 2. G1 Facts & Gazetteer
  if (payload.facts || payload.gazetteer || status.gates.G1.status === 'pending' || status.gates.G1.status === 'stale') {
    const cur = readProject(projectPath).project;
    const facts = payload.facts || buildDefaultFactsFromCaptures(cur, cur.brief);
    if (facts.length || payload.facts) {
      const res1 = await submitGateArtifact(projectPath, {
        gate: 'G1',
        artifact: { facts, ...(payload.gazetteer ? { gazetteer: payload.gazetteer } : {}) },
        expectedRevision: status.revision,
      });
      status = res1;
      if (!res1.ok) return { checkpoint: 'plan', stage: 'G1', ok: false, issues: res1.issues, status, revision: status.revision };
      if (autoApprove && status.gates.G1.status === 'machine-passed') {
        status = approveGate(projectPath, { gate: 'G1', confirmed: true, note, expectedRevision: status.revision });
      }
    }
  }
  if (status.gates.G1.status === 'machine-passed' && autoApprove) {
    status = approveGate(projectPath, { gate: 'G1', confirmed: true, note, expectedRevision: status.revision });
  }
  if (!['approved', 'machine-passed'].includes(status.gates.G1.status)) {
    return { checkpoint: 'plan', stage: 'G1', ok: false, issues: ['Provide grounded facts (G1).'], status, revision: status.revision };
  }
  if (status.gates.G1.status === 'machine-passed') {
    return { checkpoint: 'plan', stage: 'G1', ok: true, awaitingApproval: true, issues: [], status, revision: status.revision };
  }

  // 3. G2 Narration Script
  if (Array.isArray(payload.blocks)) {
    const saved = setScriptBlocks(projectPath, {
      blocks: payload.blocks,
      ...(payload.cast ? { cast: payload.cast } : {}),
      ...(payload.script ? { script: payload.script } : {}),
      expectedRevision: status.revision,
    });
    const res2 = await submitGateArtifact(projectPath, { gate: 'G2', artifact: {}, expectedRevision: saved.revision });
    status = res2;
    if (!res2.ok) return { checkpoint: 'plan', stage: 'G2', ok: false, issues: res2.issues, status, revision: status.revision };
    if (autoApprove && status.gates.G2.status === 'machine-passed') {
      status = approveGate(projectPath, { gate: 'G2', confirmed: true, note, expectedRevision: status.revision });
    }
  } else if (status.gates.G2.status === 'pending' || status.gates.G2.status === 'stale') {
    const res2 = await submitGateArtifact(projectPath, { gate: 'G2', artifact: {}, expectedRevision: status.revision });
    status = res2;
    if (!res2.ok) return { checkpoint: 'plan', stage: 'G2', ok: false, issues: res2.issues, status, revision: status.revision };
    if (autoApprove && status.gates.G2.status === 'machine-passed') {
      status = approveGate(projectPath, { gate: 'G2', confirmed: true, note, expectedRevision: status.revision });
    }
  }
  if (status.gates.G2.status === 'machine-passed') {
    return { checkpoint: 'plan', stage: 'G2', ok: true, awaitingApproval: true, issues: [], status, revision: status.revision };
  }

  // 4. G3 Storyboard
  let board = payload.storyboard || null;
  if (!board && payload.bindings) {
    const drafted = planStoryboard(planningInputs(projectPath), { bindings: payload.bindings });
    if (drafted.review?.issues?.length) {
      return { checkpoint: 'plan', stage: 'G3', ok: false, issues: drafted.review.issues, storyboard: drafted.storyboard, status, revision: status.revision };
    }
    board = drafted.storyboard;
  }
  if (board) {
    const res3 = await submitGateArtifact(projectPath, { gate: 'G3', artifact: board, expectedRevision: status.revision });
    status = res3;
    if (!res3.ok) return { checkpoint: 'plan', stage: 'G3', ok: false, issues: res3.issues, storyboard: board, status, revision: status.revision };
    if (autoApprove && status.gates.G3.status === 'machine-passed') {
      status = approveGate(projectPath, { gate: 'G3', confirmed: true, note, expectedRevision: status.revision });
    }
  }

  const afterPlan = readProject(projectPath).project;
  const scriptAudit = auditScriptGovernance({
    brief: afterPlan.brief,
    script: afterPlan.script,
    storyboard: board,
  });

  return {
    checkpoint: 'plan',
    stage: 'G3',
    ok: !issues.length && ['approved', 'machine-passed'].includes(status.gates.G3.status),
    awaitingApproval: status.gates.G3.status === 'machine-passed',
    issues,
    storyboard: board,
    scriptAudit: {
      ok: scriptAudit.ok,
      warnings: scriptAudit.warnings,
      metrics: scriptAudit.metrics,
      reviewPath: 'production/script-review.md',
    },
    captures: status.captures,
    status,
    revision: status.revision,
    next: status.next,
  };
}

/**
 * Preview / Build verification checkpoint (G4/G5 if strict + G6 build check + optional rough cut).
 */
export async function streamlinedPreview(projectPath, options = {}) {
  const status0 = gateStatus(projectPath, ...(options.expectedRevision !== undefined ? [{ expectedRevision: options.expectedRevision }] : []));
  if (status0.mode === 'legacy') throw new Error('Initialize production first.');
  let status = status0;

  if (status.mode === 'strict' && status.gates.G4.status !== 'approved') {
    if (options.lookdev) {
      const res4 = await submitGateArtifact(projectPath, { gate: 'G4', artifact: options.lookdev, expectedRevision: status.revision });
      status = res4;
      if (!res4.ok) return { checkpoint: 'preview', stage: 'G4', ok: false, issues: res4.issues, status, revision: status.revision };
    } else {
      return { checkpoint: 'preview', stage: 'G4', ok: false, issues: status.gates.G4.issues?.length ? status.gates.G4.issues : ['G4 styleframes & lookdev required in strict mode.'], status, revision: status.revision };
    }
  }

  const res6 = await submitGateArtifact(projectPath, { gate: 'G6', artifact: {}, expectedRevision: status.revision });
  status = res6;
  if (!res6.ok) {
    return { checkpoint: 'preview', stage: 'G6', ok: false, issues: res6.issues, status, revision: status.revision };
  }

  let roughCut = null;
  if (options.roughCut === true) {
    roughCut = await renderRoughCut(projectPath, { expectedRevision: status.revision, signal: options.signal, configDir: options.configDir });
  }
  return {
    checkpoint: 'preview',
    stage: 'G6',
    ok: true,
    issues: [],
    status,
    roughCut,
    revision: status.revision,
    next: status.next,
  };
}

/**
 * Release checkpoint (G7 Audit + G8 Cold-read + Master render + Release approval).
 */
export async function streamlinedRelease(projectPath, options = {}) {
  let status = gateStatus(projectPath, ...(options.expectedRevision !== undefined ? [{ expectedRevision: options.expectedRevision }] : []));
  if (status.mode === 'legacy') throw new Error('Initialize production first.');

  if (status.gates.G6.status !== 'approved') {
    const g6 = await submitGateArtifact(projectPath, { gate: 'G6', artifact: {}, expectedRevision: status.revision });
    status = g6;
    if (!g6.ok) return { checkpoint: 'release', stage: 'G6', ok: false, issues: g6.issues, status, revision: status.revision };
  }

  const qa = await auditProduction(projectPath, { expectedRevision: status.revision, external: options.external, signal: options.signal, configDir: options.configDir });
  const res7 = await submitGateArtifact(projectPath, { gate: 'G7', artifact: qa.report, expectedRevision: qa.revision });
  status = res7;
  if (!res7.ok) {
    return { checkpoint: 'release', stage: 'G7', ok: false, issues: res7.issues, qa, status, revision: status.revision };
  }

  const coldRead = options.coldRead || (options.scores ? {
    qaHash: status.gates.G7.artifactHash,
    reviewer: options.reviewer || 'director-review',
    scores: options.scores,
    ...(options.coldReadNotes ? { notes: options.coldReadNotes } : {}),
  } : null);

  if (coldRead) {
    const artifact = { qaHash: status.gates.G7.artifactHash, ...coldRead };
    const res8 = await submitGateArtifact(projectPath, { gate: 'G8', artifact, expectedRevision: status.revision });
    status = res8;
    if (!res8.ok) {
      return { checkpoint: 'release', stage: 'G8', ok: false, issues: res8.issues, qa, status, revision: status.revision };
    }
  }

  let render = null;
  if (options.render === true && status.canRender) {
    const { renderVideo } = await import('./render/stage-composer.mjs');
    render = await renderVideo(projectPath, {
      preset: options.preset || 'master',
      fps: options.fps,
      width: options.width,
      height: options.height,
      outputPath: options.outputPath,
      encoder: options.encoder,
      workers: options.workers,
      pipeline: options.pipeline,
      noCache: options.noCache,
      cache: options.cache,
      ...(options.motionBlurSamples !== undefined ? { motionBlurSamples: options.motionBlurSamples } : {}),
      ...(options.shutterAngle !== undefined ? { shutterAngle: options.shutterAngle } : {}),
      ...(Array.isArray(options.clipRange) ? { clipRange: options.clipRange } : {}),
      signal: options.signal,
      configDir: options.configDir,
      onProgress: options.onProgress,
    });
    status = gateStatus(projectPath);
  }

  const renderHash = options.renderHash || render?.production?.renderHash;
  if (options.confirmed === true && renderHash && status.gates.G8.status === 'machine-passed') {
    status = approveGate(projectPath, {
      gate: 'G8',
      confirmed: true,
      note: options.note || 'Approved final deliverable release',
      renderHash,
      expectedRevision: status.revision,
    });
  }

  let cover = null;
  if (options.cover && (status.gates.G8.status === 'released' || status.gates.G8.status === 'machine-passed')) {
    const coverOpts = typeof options.cover === 'object' ? options.cover : {};
    const { composeCover } = await import('./cover-engine/index.mjs');
    const defaultOut = render?.outputPath ? join(dirname(render.outputPath), 'cover_16x9.png') : undefined;
    const coverOut = coverOpts.outputPath || defaultOut;
    const coverRes = await composeCover(projectPath, {
      template: coverOpts.template || 'github-radar-card',
      aspectRatio: coverOpts.aspectRatio || '16:9',
      accent: coverOpts.accent,
      title: coverOpts.title,
      subtitle: coverOpts.subtitle,
      badge: coverOpts.badge,
      metric: coverOpts.metric,
      ...(coverOut ? { outputPath: coverOut } : {}),
      configDir: options.configDir,
      signal: options.signal,
    });
    cover = {
      coverRef: coverRes.coverRef,
      outputPath: coverRes.outputPath || null,
      candidates: coverRes.candidates.map(({ previewBytes, ...rest }) => rest),
    };
    status = gateStatus(projectPath);
  }

  let deliveredQa = null;
  if (options.deliveredQa === true && render?.outputPath) {
    const { runDeliveredVideoQa } = await import('./render/pixel-qa.mjs');
    const { project } = readProject(projectPath);
    const qaPixel = await runDeliveredVideoQa(render.outputPath, { project, signal: options.signal });
    deliveredQa = {
      ok: qaPixel.ok,
      issues: qaPixel.issues,
      metrics: qaPixel.metrics,
      hookSheetPath: qaPixel.hookSheetPath,
      phoneSheetPath: qaPixel.phoneSheetPath,
      criticPackPath: qaPixel.criticPackPath,
    };
  }

  return {
    checkpoint: 'release',
    stage: status.gates.G8.status === 'released' ? 'released' : 'G8',
    ok: status.gates.G8.status === 'released' || status.gates.G8.status === 'machine-passed',
    qa: { passed: qa.report.passed, summary: qa.report.summary, contactSheets: qa.contactSheets, errors: qa.errors },
    render,
    ...(deliveredQa ? { deliveredQa } : {}),
    ...(cover ? { cover } : {}),
    status,
    revision: status.revision,
    next: status.next,
  };
}

export function streamlinedApprove(projectPath, { checkpoint, confirmed, reject = false, note, expectedRevision, renderHash } = {}) {
  const gates = CHECKPOINT_GATES[checkpoint];
  if (!gates) throw new Error(`Unknown checkpoint "${checkpoint}". Use plan, preview, or release.`);
  if (reject) {
    const status = gateStatus(projectPath, ...(expectedRevision !== undefined ? [{ expectedRevision }] : []));
    const target = [...gates].reverse().find((g) => ['machine-passed', 'approved', 'released'].includes(status.gates?.[g]?.status)) || gates[0];
    return approveGate(projectPath, { gate: target, confirmed, reject: true, note, expectedRevision: status.revision });
  }
  if (confirmed !== true) throw new Error('Require explicit user confirmation (confirmed: true).');
  const { status, approved } = approvePendingInRange(projectPath, gates, { note, expectedRevision, renderHash });
  if (!approved.length) {
    throw new Error(`No machine-passed gates ready to approve in checkpoint "${checkpoint}" (next: ${status.next?.gate || 'none'}).`);
  }
  return { checkpoint, approved, status, revision: status.revision };
}
