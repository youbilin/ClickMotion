import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import {
  buildMcpConfig,
  installClickVideoSkills,
  LEGACY_V1_SKILL_NAMES,
  SKILL_NAMES,
} from '../scripts/install-skills.mjs';

const ROOT = resolve(process.cwd());

test('V2 Agent Skills contain valid frontmatter, V2 MCP tools, and zero legacy V12 symbols', () => {
  const forbiddenLegacy = ['production_plan', 'scene_upsert', 'mountSceneShell', 'project_inspect'];

  for (const skill of SKILL_NAMES) {
    const file = join(ROOT, 'skills', skill, 'SKILL.md');
    assert.ok(existsSync(file), `Missing V2 skill: ${file}`);
    const content = readFileSync(file, 'utf8');

    const fmMatch = content.match(/^---\r?\n([\s\S]*?)\r?\n---/);
    assert.ok(fmMatch, `Skill ${skill} missing YAML frontmatter`);
    const fm = fmMatch[1];
    assert.match(fm, new RegExp(`^name:\\s*${skill}\\s*$`, 'm'));
    assert.match(fm, /^description:\s*.{16,}/m);

    for (const term of forbiddenLegacy) {
      assert.equal(
        content.includes(term),
        false,
        `Legacy V12 identifier "${term}" must not appear in V2 skill ${skill}`,
      );
    }
  }

  const motionSkill = readFileSync(join(ROOT, 'skills', 'clickmotion-v2', 'SKILL.md'), 'utf8');
  for (const tool of ['research_and_script', 'export_shotlist', 'capture_web', 'voice_and_captions', 'compose_scenes', 'render_master']) {
    assert.ok(motionSkill.includes(tool), `clickmotion-v2 skill must document MCP tool "${tool}"`);
  }

  const shotlistSkill = readFileSync(join(ROOT, 'skills', 'clickcapture-shotlist', 'SKILL.md'), 'utf8');
  assert.ok(shotlistSkill.includes('shotlist.json') && shotlistSkill.includes('cvcap://shoot?list='));
});

test('installClickVideoSkills installs into agent/DeepSeek targets + custom dirs, prunes legacy V1 safely, and respects dryRun', () => {
  const work = mkdtempSync(join(tmpdir(), 'cv-skills-test-'));
  try {
    const fakeHome = join(work, 'home');
    const customDir = join(work, 'custom-harness', 'skills');

    // Seed fake ~/.deepseek/skills and ~/.agents/skills with legacy V1 skills + an unrelated user skill
    for (const base of [join(fakeHome, '.deepseek', 'skills'), join(fakeHome, '.agents', 'skills'), customDir]) {
      mkdirSync(join(base, 'clickvideo-workflow'), { recursive: true });
      writeFileSync(join(base, 'clickvideo-workflow', 'SKILL.md'), 'legacy', 'utf8');
      mkdirSync(join(base, 'clickvideo-story'), { recursive: true });
      writeFileSync(join(base, 'clickvideo-story', 'SKILL.md'), 'legacy', 'utf8');
      mkdirSync(join(base, 'custom-user-skill'), { recursive: true });
      writeFileSync(join(base, 'custom-user-skill', 'SKILL.md'), 'keep-me', 'utf8');
    }

    // 1. Dry run must not modify disk
    const dryRes = installClickVideoSkills({
      home: fakeHome,
      targets: ['deepseek', 'agents', 'claude', 'codex', 'gemini'],
      dirs: [customDir],
      pruneLegacy: true,
      dryRun: true,
    });
    assert.equal(dryRes.installed.length, SKILL_NAMES.length * 6);
    assert.equal(dryRes.pruned.length, 6);
    assert.equal(existsSync(join(fakeHome, '.deepseek', 'skills', 'clickmotion-v2')), false);
    assert.equal(existsSync(join(fakeHome, '.deepseek', 'skills', 'clickvideo-workflow')), true);

    // 2. Real install across all 5 named targets + custom dir, with pruneLegacy
    const res = installClickVideoSkills({
      home: fakeHome,
      targets: ['deepseek', 'agents', 'claude', 'codex', 'gemini'],
      dirs: [customDir],
      pruneLegacy: true,
    });
    assert.equal(res.installed.length, SKILL_NAMES.length * 6);
    assert.equal(res.pruned.length, 6);

    const expectedSkillDirs = [
      join(fakeHome, '.deepseek', 'skills'),
      join(fakeHome, '.agents', 'skills'),
      join(fakeHome, '.claude', 'skills'),
      join(fakeHome, '.codex', 'skills'),
      join(fakeHome, '.gemini', 'config', 'skills'),
      customDir,
    ];
    for (const dir of expectedSkillDirs) {
      for (const skill of SKILL_NAMES) {
        const destSkillDir = join(dir, skill);
        assert.ok(existsSync(join(destSkillDir, 'SKILL.md')), `Missing SKILL.md in ${destSkillDir}`);
        const meta = JSON.parse(readFileSync(join(destSkillDir, '.clickvideo-skill.json'), 'utf8'));
        assert.equal(meta.skill, skill);
        assert.equal(meta.version, '2.0.0');
        assert.equal(meta.schema, 'clickvideo.skill/2');
      }
      for (const legacy of LEGACY_V1_SKILL_NAMES) {
        assert.equal(existsSync(join(dir, legacy)), false, `Legacy skill ${legacy} should have been pruned from ${dir}`);
      }
    }

    // Unrelated user skills must remain untouched
    assert.equal(
      readFileSync(join(fakeHome, '.deepseek', 'skills', 'custom-user-skill', 'SKILL.md'), 'utf8'),
      'keep-me',
    );
    assert.equal(
      readFileSync(join(customDir, 'custom-user-skill', 'SKILL.md'), 'utf8'),
      'keep-me',
    );
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test('buildMcpConfig and CLI --mcp-config emit valid ClickMotion V2 MCP entry', () => {
  const cfg = buildMcpConfig();
  assert.ok(cfg?.mcpServers?.clickmotion);
  assert.equal(cfg.mcpServers.clickmotion.command, 'node');
  const entry = cfg.mcpServers.clickmotion.args[0];
  assert.ok(entry.endsWith('/mcp/server.mjs'));
  assert.ok(existsSync(entry), `MCP server entrypoint must exist at ${entry}`);

  const cliOut = execFileSync(process.execPath, [join(ROOT, 'scripts', 'install-skills.mjs'), '--mcp-config'], {
    cwd: ROOT,
    encoding: 'utf8',
    windowsHide: true,
  });
  const parsed = JSON.parse(cliOut);
  assert.deepEqual(parsed, cfg);
});
