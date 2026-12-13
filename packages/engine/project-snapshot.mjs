import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseNarrationMarkup } from '../core/captions.js';
import { buildTimeline } from '../core/motion-engine.js';
import { outputTimeForSource } from '../core/time-edits.js';
import { auditScriptGovernance } from './script-audit.mjs';
import { atomicWrite, readProject, resolveProjectAsset } from './workspace.mjs';

function cleanCell(value, maxLen = 84) {
  const txt = String(value || '—').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ').trim();
  return txt.length > maxLen ? `${txt.slice(0, maxLen - 1)}…` : txt;
}

function fmtSec(ms) {
  return `${(Math.max(0, Number(ms) || 0) / 1000).toFixed(1)}s`;
}

/**
 * Generates a compact (~1.5–3 KB) Markdown context snapshot for agents & reviewers,
 * avoiding full JSON context bloat while surfacing dials, open review notes,
 * beat-by-beat timeline bindings, telemetry/cuts, and QA diagnostics.
 */
export function buildProjectSnapshotMarkdown(projectPath, { includeScriptAudit = true, writeFile = true } = {}) {
  const { project, projectDir } = readProject(projectPath);
  const timeline = buildTimeline(project);
  const blocksByScene = new Map();
  for (const b of project.script?.blocks || []) {
    if (b?.sceneId && !blocksByScene.has(b.sceneId)) blocksByScene.set(b.sceneId, b);
  }

  const dials = project.brief?.dials || {};
  const gateEntries = Object.entries(project.production?.gateStatus || {});
  const gateSummary = gateEntries.length
    ? gateEntries.map(([g, st]) => `${g}:${st}`).join(' ')
    : (project.production?.mode || 'legacy');

  const openNotes = (project.reviewNotes || []).filter((n) => n.status !== 'resolved');
  const scriptAudit = includeScriptAudit
    ? auditScriptGovernance({ brief: project.brief || {}, script: project.script || {} })
    : { errors: [], warnings: [], metrics: {} };

  const lines = [
    `# Project Snapshot — ${cleanCell(project.title, 96)}`,
    '',
    `- **ID / Rev:** \`${project.projectId}\` (rev \`${project.revision}\`, updatedBy \`${project.updatedBy || 'local'}\`)`,
    `- **Canvas / Style:** \`${project.canvas.width}x${project.canvas.height} @ ${project.canvas.fps}fps\` · \`${project.canvas.aspectRatio}\` · theme \`${project.canvas.theme}\``,
    `- **Production:** \`${project.production?.mode || 'legacy'}\` · gates: \`${gateSummary}\``,
    `- **Dials:** \`clock=${dials.clock || 'voice'}\` · \`continuity=${dials.continuity || 'chaptered'}\` · \`register=${dials.register || 'editorial'}\` · \`textPolicy=${dials.textPolicy || 'in-world'}\``,
    `- **Duration:** \`${fmtSec(timeline.totalMs)}\` output (\`${fmtSec(timeline.sourceTotalMs)}\` source, ${timeline.cuts.length} cuts) · ${timeline.scenes.length} scenes`,
  ];

  if (project.brief?.thesis || project.brief?.endingTakeaway) {
    lines.push(
      `- **Thesis:** ${cleanCell(project.brief?.thesis || '—', 140)}`,
      `- **Ending Takeaway:** ${cleanCell(project.brief?.endingTakeaway || '—', 140)}`,
    );
  }

  if (openNotes.length) {
    lines.push('', `## Open Review Notes (${openNotes.length})`);
    for (const note of openNotes.slice(0, 20)) {
      const box = note.rect ? ` rect=(${note.rect.x.toFixed(2)},${note.rect.y.toFixed(2)},${note.rect.w.toFixed(2)},${note.rect.h.toFixed(2)})` : '';
      lines.push(`- [\`${note.id}\`] scene=\`${note.sceneId || 'global'}\` @ ${note.timeMs}ms${box} (${note.author}): ${cleanCell(note.text, 160)}`);
    }
  }

  lines.push(
    '',
    '## Timeline Beats',
    '| # | Scene ID | Type | Time (Out) | Role | Visual Anchor | Transition | Spoken Copy | Cues |',
    '|---|---|---|---|---|---|---|---|---|',
  );

  timeline.scenes.forEach((sc, idx) => {
    const raw = (project.tracks?.visual || [])[idx] || {};
    const blk = blocksByScene.get(sc.id) || null;
    const outStart = outputTimeForSource(sc.startMs, timeline.cuts);
    const outEnd = outputTimeForSource(sc.endMs, timeline.cuts);
    const parsed = parseNarrationMarkup(blk?.text || '');
    const cues = (blk?.resolvedCues || []).map((c) => c.id).join(', ') || '—';
    const tr = sc.sceneTransition?.type && sc.sceneTransition.type !== 'cut' ? sc.sceneTransition.type : 'cut';
    lines.push(
      `| ${idx + 1} | \`${sc.id}\` | ${sc.type} | ${fmtSec(outStart)}–${fmtSec(outEnd)} | ${cleanCell(blk?.role, 24)} | ${cleanCell(blk?.visualAnchor || raw.skillId || raw.label, 48)} | ${tr} | ${cleanCell(parsed.plainText, 70)} | ${cleanCell(cues, 36)} |`,
    );
  });

  const captures = project.captures || [];
  const videoClips = (project.tracks?.visual || []).filter((s) => s.type === 'video-clip');
  const trimmedMs = timeline.cuts.reduce((sum, c) => sum + (c.endMs - c.startMs), 0);
  lines.push('', '## Assets, Captures & Telemetry');
  lines.push(
    `- **Captures:** ${captures.length} pack(s)${captures.length ? ` (${captures.slice(0, 8).map((c) => `\`${c.id}\``).join(', ')})` : ''}`,
    `- **Video Clips / Telemetry:** ${videoClips.length} clip(s); ${videoClips.filter((s) => s.eventsSrc).length} with telemetry; ${videoClips.reduce((n, s) => n + (s.speedRamps?.length || 0), 0)} speed ramp(s)`,
    `- **Transcript Cuts:** ${timeline.cuts.length} cut(s) removing ${fmtSec(trimmedMs)}`,
  );

  const criticPath = join(projectDir, 'production', 'critic_pack.json');
  const hookPath = join(projectDir, 'production', 'hook_sheet.png');
  const phonePath = join(projectDir, 'production', 'phone_360_sheet.png');
  const qaFiles = [
    existsSync(hookPath) ? 'production/hook_sheet.png' : null,
    existsSync(phonePath) ? 'production/phone_360_sheet.png' : null,
    existsSync(criticPath) ? 'production/critic_pack.json' : null,
  ].filter(Boolean);

  lines.push('', '## Script & QA Status');
  lines.push(`- **Script Audit:** ${scriptAudit.errors.length} error(s), ${scriptAudit.warnings.length} warning(s)`);
  for (const err of scriptAudit.errors.slice(0, 4)) lines.push(`  - [ERROR] ${cleanCell(err, 140)}`);
  for (const warn of scriptAudit.warnings.slice(0, 4)) lines.push(`  - [WARN] ${cleanCell(warn, 140)}`);
  if (qaFiles.length) {
    let criticStatus = '';
    if (existsSync(criticPath)) {
      try {
        const pack = JSON.parse(readFileSync(criticPath, 'utf8'));
        if (pack?.summary) criticStatus = ` (ok=${Boolean(pack.summary.ok)})`;
      } catch {}
    }
    lines.push(`- **Delivered QA Artifacts${criticStatus}:** ${qaFiles.map((f) => `\`${f}\``).join(', ')}`);
  }

  const markdown = `${lines.join('\n')}\n`;
  const outRel = 'production/project-snapshot.md';
  const outAbs = resolveProjectAsset(projectDir, outRel);
  if (writeFile) {
    atomicWrite(outAbs, Buffer.from(markdown, 'utf8'));
  }
  return {
    markdown,
    path: writeFile ? outAbs : null,
    stats: {
      sceneCount: timeline.scenes.length,
      totalOutputMs: timeline.totalMs,
      openReviewNotes: openNotes.length,
      cutCount: timeline.cuts.length,
      scriptErrors: scriptAudit.errors.length,
      scriptWarnings: scriptAudit.warnings.length,
    },
  };
}
