#!/usr/bin/env node
/**
 * Cross-Agent & DeepSeek Harness Skill Installer + MCP Config Generator for ClickVideo.
 *
 * Installs the ClickMotion V3, V2 and ClickCapture shotlist skills into:
 *   - ~/.deepseek/skills
 *   - ~/.agents/skills
 *   - ~/.claude/skills
 *   - ~/.codex/skills
 *   - ~/.gemini/config/skills
 *   - Any custom `--dir <path>` directory (repeatable or comma-separated)
 *
 * Zero dependencies. Windows-friendly by default (atomic directory copy with
 * `.clickvideo-skill.json` metadata; supports `--link`, `--dry-run`, `--prune-legacy`,
 * and `--mcp-config`).
 */

import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SOURCE_ROOT = join(ROOT, 'skills');

export const SKILL_NAMES = Object.freeze([
  'clickmotion-v3',
  'clickmotion-v2',
  'clickcapture-shotlist',
]);

export const LEGACY_V1_SKILL_NAMES = Object.freeze([
  'clickvideo-workflow',
  'clickvideo-story',
  'clickvideo-style',
  'clickvideo-motion',
  'clickvideo-sound',
]);

export function resolveTargetMap(home = homedir()) {
  return {
    deepseek: { root: join(home, '.deepseek'), skillsDir: join(home, '.deepseek', 'skills') },
    agents: { root: join(home, '.agents'), skillsDir: join(home, '.agents', 'skills') },
    claude: { root: join(home, '.claude'), skillsDir: join(home, '.claude', 'skills') },
    codex: { root: join(home, '.codex'), skillsDir: join(home, '.codex', 'skills') },
    gemini: { root: join(home, '.gemini'), skillsDir: join(home, '.gemini', 'config', 'skills') },
  };
}

export function buildMcpConfig({ repoRoot = ROOT, serverName = 'clickmotion' } = {}) {
  const entry = resolve(repoRoot, 'mcp', 'server.mjs').replaceAll('\\', '/');
  return {
    mcpServers: {
      [String(serverName || 'clickmotion')]: {
        command: 'node',
        args: [entry],
      },
    },
  };
}

function isSymlink(p) {
  try {
    return lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
}

export function installClickVideoSkills({
  home = homedir(),
  targets = null,
  dirs = [],
  link = false,
  dryRun = false,
  pruneLegacy = false,
  sourceRoot = SOURCE_ROOT,
} = {}) {
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  const targetMap = resolveTargetMap(home);

  const customDirs = (Array.isArray(dirs) ? dirs : [dirs])
    .flatMap((d) => String(d || '').split(','))
    .map((d) => d.trim())
    .filter(Boolean)
    .map((d) => resolve(d));

  let selectedKeys = [];
  if (Array.isArray(targets) && targets.length > 0) {
    const unknown = targets.filter((k) => !targetMap[k]);
    if (unknown.length > 0) {
      throw new Error(
        `Unknown skill target(s): ${unknown.join(', ')} (valid: ${Object.keys(targetMap).join(', ')})`,
      );
    }
    selectedKeys = [...new Set(targets)];
  } else if (customDirs.length === 0) {
    selectedKeys = Object.entries(targetMap)
      .filter(([, info]) => existsSync(info.root))
      .map(([key]) => key);
    if (selectedKeys.length === 0) {
      selectedKeys = ['agents'];
    }
  }

  const destinations = [
    ...selectedKeys.map((key) => ({ target: key, skillsDir: targetMap[key].skillsDir })),
    ...customDirs.map((dirPath) => ({ target: 'custom', skillsDir: dirPath })),
  ];

  const installed = [];
  const pruned = [];
  const seenSkillsDirs = new Set();

  for (const destInfo of destinations) {
    const destBase = destInfo.skillsDir;
    const normalizedKey = destBase.toLowerCase();
    if (seenSkillsDirs.has(normalizedKey)) continue;
    seenSkillsDirs.add(normalizedKey);

    if (!dryRun) mkdirSync(destBase, { recursive: true });

    if (pruneLegacy) {
      for (const legacy of LEGACY_V1_SKILL_NAMES) {
        const legacyPath = join(destBase, legacy);
        if (existsSync(legacyPath) || isSymlink(legacyPath)) {
          if (!dryRun) {
            rmSync(legacyPath, { recursive: true, force: true });
          }
          pruned.push({ target: destInfo.target, skill: legacy, path: legacyPath, dryRun });
        }
      }
    }

    for (const skill of SKILL_NAMES) {
      const src = join(sourceRoot, skill);
      if (!existsSync(join(src, 'SKILL.md'))) {
        throw new Error(`Missing source skill: ${src}`);
      }
      const dest = join(destBase, skill);
      const entry = {
        target: destInfo.target,
        skill,
        src,
        dest,
        mode: link ? 'symlink' : 'copy',
        dryRun,
      };
      if (!dryRun) {
        if (existsSync(dest) || isSymlink(dest)) {
          rmSync(dest, { recursive: true, force: true });
        }
        if (link) {
          symlinkSync(src, dest, process.platform === 'win32' ? 'junction' : 'dir');
        } else {
          cpSync(src, dest, { recursive: true, force: true });
          writeFileSync(
            join(dest, '.clickvideo-skill.json'),
            JSON.stringify(
              {
                skill,
                version: pkg.version,
                schema: 'clickvideo.skill/2',
                installedAt: new Date().toISOString(),
                source: src,
              },
              null,
              2,
            ) + '\n',
            'utf8',
          );
        }
      }
      installed.push(entry);
    }
  }

  return {
    targets: selectedKeys,
    customDirs,
    installed,
    pruned,
  };
}

function collectFlagValues(args, flagName) {
  const values = [];
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i];
    if (a === flagName && args[i + 1] && !args[i + 1].startsWith('--')) {
      values.push(args[i + 1]);
      i += 1;
    } else if (a.startsWith(`${flagName}=`)) {
      values.push(a.slice(flagName.length + 1));
    }
  }
  return values;
}

function printHelp() {
  console.log(`ClickVideo Skills & MCP Config Installer

Usage:
  node scripts/install-skills.mjs [options]

Options:
  --targets <csv>       Comma-separated targets: deepseek,agents,claude,codex,gemini
  --dir <path>          Custom skill directory (repeatable or comma-separated)
  --prune-legacy        Remove old V1/V12 skills (${LEGACY_V1_SKILL_NAMES.join(', ')})
  --link                Use directory junctions/symlinks instead of copying files
  --dry-run             Preview changes without writing or deleting files
  --mcp-config          Print ClickMotion MCP JSON config and exit
  --server-name <name>  Override MCP server key (default: clickmotion)
  --help                Show this help message
`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args.includes('--help') || args.includes('-h')) {
    printHelp();
    process.exit(0);
  }
  if (args.includes('--mcp-config')) {
    const nameVals = collectFlagValues(args, '--server-name');
    const serverName = nameVals[0] || 'clickmotion';
    console.log(JSON.stringify(buildMcpConfig({ serverName }), null, 2));
    process.exit(0);
  }

  const dryRun = args.includes('--dry-run');
  const link = args.includes('--link');
  const pruneLegacy = args.includes('--prune-legacy');
  const targetVals = collectFlagValues(args, '--targets');
  const targets = targetVals.length
    ? targetVals.flatMap((v) => v.split(',')).map((s) => s.trim().toLowerCase()).filter(Boolean)
    : null;
  const dirs = collectFlagValues(args, '--dir');

  const result = installClickVideoSkills({ targets, dirs, link, dryRun, pruneLegacy });
  const targetSummary = [
    ...result.targets,
    ...result.customDirs.map((d) => `custom(${d})`),
  ].join(', ') || 'none';

  console.log(
    `${dryRun ? '[DRY RUN] ' : ''}Installed ${result.installed.length} skill entries across: ${targetSummary}`,
  );
  for (const item of result.installed) {
    console.log(`  [${item.target}] ${item.skill} -> ${item.dest} (${item.mode})`);
  }
  if (result.pruned.length > 0) {
    console.log(`${dryRun ? '[DRY RUN] ' : ''}Pruned ${result.pruned.length} legacy V1/V12 skill(s):`);
    for (const item of result.pruned) {
      console.log(`  [${item.target}] removed ${item.skill} (${item.path})`);
    }
  }
}
