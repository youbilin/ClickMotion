import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { handleMessage } from '../mcp/server.mjs';
import { V3_TOOLS } from '../mcp/v3-tools.mjs';
import { createProject } from '../packages/core/model.js';
import { ensureWorkspace, readProject, writeProject } from '../packages/engine/workspace.mjs';
import { installClickVideoSkills, SKILL_NAMES } from '../scripts/install-skills.mjs';
import { validateVersionConsistency } from '../scripts/prepare-release.mjs';

const ROOT = resolve(fileURLToPath(import.meta.url), '../..');

function tempDir(t, prefix = 'cv-v12-m4-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function callMcp(name, args) {
  const res = await handleMessage({
    id: Math.floor(Math.random() * 100000),
    method: 'tools/call',
    params: { name, arguments: args },
  });
  assert.ok(!res.error, `MCP ${name} error: ${JSON.stringify(res.error)}`);
  assert.ok(!res.result?.isError, `MCP ${name} tool error: ${res.result?.content?.[0]?.text}`);
  return JSON.parse(res.result.content[0].text);
}

test('MCP v3 retains exact 12-tool surface, matches docs/MCP.md 1:1, and exposes V12 schemas', async () => {
  assert.equal(V3_TOOLS.length, 12);
  const byName = new Map(V3_TOOLS.map((t) => [t.name, t.inputSchema.properties]));

  const inspectProps = byName.get('project_inspect');
  assert.ok(inspectProps.action.enum.includes('snapshot'));
  assert.ok(inspectProps.action.enum.includes('review_notes'));
  assert.ok(inspectProps.status);

  const cfgProps = byName.get('project_configure');
  for (const key of ['telemetryPlan', 'transcriptCuts', 'reviewNote', 'resolveReviewNoteId', 'deleteReviewNoteId']) {
    assert.ok(cfgProps[key], `project_configure missing V12 property: ${key}`);
  }

  const mcpDoc = readFileSync(join(ROOT, 'docs', 'MCP.md'), 'utf8');
  const documented = [...mcpDoc.matchAll(/^\| `([a-z0-9_]+)` \|/gm)].map((m) => m[1]);
  assert.deepEqual(documented, V3_TOOLS.map((t) => t.name));

  const listed = await handleMessage({ id: 1, method: 'tools/list' });
  assert.equal(listed.result.tools.length, 12);
});

test('MCP v3 handlers drive V12 snapshot, review_notes, telemetryPlan, and transcriptCuts end-to-end', async (t) => {
  const dir = tempDir(t);
  const configDir = join(dir, 'cfg');
  const projPath = join(dir, 'v12-mcp-proj');

  await callMcp('project_configure', {
    create: true,
    projectPath: projPath,
    configDir,
    title: 'ClickVideo V12 MCP Verification',
    genreId: 'product-demo',
    mode: 'streamlined',
    dials: { clock: 'music', continuity: 'cut-on-beat', register: 'kinetic', textPolicy: 'in-world' },
  });
  // Confirm dials were persisted verbatim without fallback

  const cfgInitRes = await callMcp('project_inspect', {
    projectPath: projPath,
    configDir,
    action: 'project',
  });
  assert.deepEqual(cfgInitRes.brief?.dials || readProject(projPath).project.brief?.dials, {
    clock: 'music',
    continuity: 'cut-on-beat',
    register: 'kinetic',
    textPolicy: 'in-world',
  });

  // Attach a video-clip scene with click/idle telemetry for telemetryPlan testing
  ensureWorkspace(projPath);
  mkdirSync(join(projPath, 'clips'), { recursive: true });
  writeFileSync(
    join(projPath, 'clips', 'clip_01.events.json'),
    JSON.stringify([
      { tMs: 600, kind: 'click', nx: 0.35, ny: 0.42 },
      { tMs: 950, kind: 'click', nx: 0.38, ny: 0.45 },
      { tMs: 4800, kind: 'shortcut', nx: 0.72, ny: 0.61, keystroke: 'Ctrl+K' },
    ]),
    'utf8',
  );
  const { project } = readProject(projPath);
  const withClip = createProject({
    ...project,
    tracks: {
      ...project.tracks,
      visual: [
        {
          id: 'scn_clip_1',
          type: 'video-clip',
          src: 'clips/clip_01.mp4',
          eventsSrc: 'clips/clip_01.events.json',
          durationMs: 6500,
        },
      ],
    },
  });
  writeProject(projPath, withClip, { expectedRevision: project.revision, updatedBy: 'test' });

  // 1. telemetryPlan
  const telemetryRes = await callMcp('project_configure', {
    projectPath: projPath,
    configDir,
    telemetryPlan: { mode: 'zoom-and-ramp', defaultScale: 1.6, idleThresholdMs: 2000, idleRate: 3.0 },
  });
  assert.ok(telemetryRes.applied.includes('telemetryPlan'));
  assert.ok(telemetryRes.telemetryPlan.cameraBlocksAdded >= 2);
  assert.ok(telemetryRes.telemetryPlan.speedRamps.length >= 1);

  // 2. transcriptCuts toggle + clear
  const cutAdded = await callMcp('project_configure', {
    projectPath: projPath,
    configDir,
    transcriptCuts: { mode: 'toggle', startMs: 1200, endMs: 1850, reason: 'transcript' },
  });
  assert.equal(cutAdded.timelineCutsCount, 1);

  const cutCleared = await callMcp('project_configure', {
    projectPath: projPath,
    configDir,
    transcriptCuts: { mode: 'clear', onlyTranscript: true },
  });
  assert.equal(cutCleared.timelineCutsCount, 0);

  // 3. reviewNote -> project_inspect(review_notes) -> snapshot -> resolve -> delete
  const noteAdded = await callMcp('project_configure', {
    projectPath: projPath,
    configDir,
    reviewNote: {
      sceneId: 'scn_clip_1',
      timeMs: 950,
      rect: { x: 0.25, y: 0.3, w: 0.3, h: 0.2 },
      author: 'reviewer',
      text: 'Tighten zoom over token=sk-secret-1234567890 button',
    },
  });
  assert.equal(noteAdded.openReviewNotes, 1);
  assert.ok(!noteAdded.reviewNote.text.includes('sk-secret-1234567890'));
  const noteId = noteAdded.reviewNote.id;

  const notesList = await callMcp('project_inspect', {
    projectPath: projPath,
    configDir,
    action: 'review_notes',
    status: 'open',
  });
  assert.equal(notesList.openCount, 1);
  assert.ok(notesList.prompt.includes(noteId));

  const snapRes = await callMcp('project_inspect', {
    projectPath: projPath,
    configDir,
    action: 'snapshot',
  });
  assert.equal(snapRes.ok, true);
  assert.equal(snapRes.stats.openReviewNotes, 1);
  assert.ok(existsSync(snapRes.path));
  assert.ok(snapRes.markdown.includes('ClickVideo V12 MCP Verification'));

  const resolved = await callMcp('project_configure', {
    projectPath: projPath,
    configDir,
    resolveReviewNoteId: noteId,
  });
  assert.equal(resolved.openReviewNotes, 0);

  const deleted = await callMcp('project_configure', {
    projectPath: projPath,
    configDir,
    deleteReviewNoteId: noteId,
  });
  assert.ok(deleted.applied.includes('deleteReviewNote'));
});

test('ClickVideo v1.0.0 skills, 4 archetype playbooks, Blind Critic protocol, and install script stay synced', (t) => {
  const versionCheck = validateVersionConsistency(ROOT, '1.0.0');
  assert.equal(versionCheck.version, '1.0.0');

  assert.deepEqual([...SKILL_NAMES], [
    'clickvideo-workflow',
    'clickvideo-story',
    'clickvideo-style',
    'clickvideo-motion',
    'clickvideo-sound',
  ]);
  assert.equal(existsSync(join(ROOT, 'packages/visual-skills/skills/scene-authoring')), false);

  for (const skill of SKILL_NAMES) {
    const content = readFileSync(join(ROOT, 'packages/visual-skills/skills', skill, 'SKILL.md'), 'utf8');
    assert.ok(content.includes('v1.0.0'), `${skill}/SKILL.md missing v1.0.0 marker`);
    assert.equal(content.includes('ClickVideo V11'), false, `${skill}/SKILL.md still mentions V11 heading`);
  }

  const styleSkill = readFileSync(join(ROOT, 'packages/visual-skills/skills/clickvideo-style/SKILL.md'), 'utf8');
  for (const styleId of [
    'apple-ceramic',
    'blueprint-chalk',
    'broadcast-data',
    'cyber-terminal',
    'editorial-paper',
    'kinetic-punch',
    'obsidian-glass',
    'painted-ink',
    'warm-studio',
  ]) {
    assert.ok(styleSkill.includes(styleId), `clickvideo-style/SKILL.md missing built-in style: ${styleId}`);
  }

  const refsDir = join(ROOT, 'packages/visual-skills/skills/clickvideo-workflow/references');
  for (const playbook of [
    'archetype-repo-launch.md',
    'archetype-saas-demo.md',
    'archetype-tech-explainer.md',
    'archetype-raw-take-polish.md',
  ]) {
    assert.ok(existsSync(join(refsDir, playbook)), `Missing playbook: ${playbook}`);
  }
  const rubric = readFileSync(join(refsDir, 'critique-rubric.md'), 'utf8');
  assert.ok(rubric.includes('Clean-Context Blind Critic Protocol'));
  assert.ok(rubric.includes('phone_360_sheet.png'));

  const fakeHome = tempDir(t, 'cv-skill-v12-');
  const installed = installClickVideoSkills({ home: fakeHome, targets: ['claude', 'codex', 'gemini', 'agents'] });
  assert.equal(installed.installed.length, 20);
  const stamp = JSON.parse(readFileSync(join(fakeHome, '.claude/skills/clickvideo-workflow/.clickvideo-skill.json'), 'utf8'));
  assert.equal(stamp.version, '1.0.0');
  assert.ok(existsSync(join(fakeHome, '.claude/skills/clickvideo-workflow/references/archetype-repo-launch.md')));
});
