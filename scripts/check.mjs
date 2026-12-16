import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { disallowedMedia, mediaNoticesErrors, sameNames } from './capture-compliance.mjs';
import { SKILL_NAMES } from './install-skills.mjs';

const ROOT = process.cwd();
const IGNORE_DIRS = new Set(['node_modules', '.git', 'target', 'dist', 'dist-web', '.tmp']);

function walk(dir, filterFn, acc = []) {
  if (!fs.existsSync(dir)) return acc;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (IGNORE_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, filterFn, acc);
    else if (filterFn(full, entry.name)) acc.push(full);
  }
  return acc;
}

const errors = [];

// 1. Parse every JS/MJS file in V2 codebase
const jsFiles = [
  ...walk(path.join(ROOT, 'packages/cvcap'), (_, n) => /\.(m?js)$/i.test(n)),
  ...walk(path.join(ROOT, 'apps/motion-engine'), (_, n) => /\.(m?js)$/i.test(n)),
  ...walk(path.join(ROOT, 'apps/capture-studio'), (_, n) => /\.(m?js)$/i.test(n)),
  ...walk(path.join(ROOT, 'scripts'), (_, n) => /\.(m?js)$/i.test(n)),
  ...walk(path.join(ROOT, 'tests'), (_, n) => /\.(m?js)$/i.test(n)),
  ...walk(path.join(ROOT, 'mcp'), (_, n) => /\.(m?js)$/i.test(n)),
];
for (const f of jsFiles) {
  try {
    execFileSync(process.execPath, ['--check', f], { stdio: 'pipe' });
  } catch (err) {
    errors.push(`Syntax error in ${path.relative(ROOT, f)}: ${err.stderr?.toString() || err.message}`);
  }
}
console.log(`✔ ${jsFiles.length} JavaScript/ESM files parse`);

// 2. Root package.json zero-dependency rule
const rootPkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
if (Object.keys(rootPkg.dependencies || {}).length > 0 || Object.keys(rootPkg.devDependencies || {}).length > 0) {
  errors.push('Root package.json must remain dependency-free (dependencies: {}, devDependencies: {}).');
} else {
  console.log('✔ root package.json has zero npm dependencies');
}

// 3. Strict V2 boundary isolation
const LEGACY_PATHS = [
  'packages/core',
  'packages/engine',
  'packages/studio',
  'packages/studio-app',
  'packages/scene-runtime',
  'packages/visual-skills',
  'apps/desktop',
  'apps/extension',
];

for (const f of walk(path.join(ROOT, 'packages/cvcap'), (_, n) => /\.(m?js|rs|ts|tsx)$/i.test(n))) {
  const src = fs.readFileSync(f, 'utf8');
  if (/(?:apps\/|apps\\)/.test(src)) {
    errors.push(`Boundary violation: packages/cvcap file references apps/ (${path.relative(ROOT, f)})`);
  }
}
for (const f of walk(path.join(ROOT, 'apps/capture-studio'), (_, n) => /\.(m?js|rs|ts|tsx)$/i.test(n))) {
  const src = fs.readFileSync(f, 'utf8');
  for (const bad of ['apps/motion-engine', ...LEGACY_PATHS]) {
    if (src.includes(bad)) {
      errors.push(`Boundary violation: capture-studio references "${bad}" (${path.relative(ROOT, f)})`);
    }
  }
}
for (const f of walk(path.join(ROOT, 'apps/motion-engine'), (_, n) => /\.(m?js|ts|tsx|html|css)$/i.test(n))) {
  const src = fs.readFileSync(f, 'utf8');
  for (const bad of ['apps/capture-studio', ...LEGACY_PATHS]) {
    if (src.includes(bad)) {
      errors.push(`Boundary violation: motion-engine references "${bad}" (${path.relative(ROOT, f)})`);
    }
  }
}
console.log('✔ V2 3-unit boundary isolation verified');

// Keep the optional EPL layout engine inside ClickMotion.
for (const unit of ['apps/motion-engine', 'apps/capture-studio', 'packages/cvcap']) {
  const motion = unit === 'apps/motion-engine';
  for (const manifest of walk(path.join(ROOT, unit), (_, name) => name === 'package.json')) {
    const pkg = JSON.parse(fs.readFileSync(manifest, 'utf8'));
    for (const section of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']) {
      if (pkg[section]?.elkjs && !(motion && section === 'optionalDependencies')) {
        errors.push(`elkjs must remain optional and isolated to ClickMotion (${path.relative(ROOT, manifest)})`);
      }
    }
  }
  if (motion) continue;
  for (const file of walk(path.join(ROOT, unit), (_, name) => /\.(?:[cm]?[jt]sx?|rs|toml|json|html|css|wasm\.wat|c|cpp|h|wgsl)$/i.test(name))) {
    if (/elkjs/i.test(fs.readFileSync(file, 'utf8'))) {
      errors.push(`Unexpected elkjs reference in ${path.relative(ROOT, file)}`);
    }
  }
}

const desktop = path.join(ROOT, 'apps/capture-studio/src-tauri');
const readText = (file) => fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
const packaging = [
  ...walk(desktop, (_, n) => /\.(?:nsh|nsi|ps1|sh|toml|json|ya?ml|bat|cmd|m?js)$/i.test(n) || n === 'build.rs'),
  path.join(ROOT, '.github/workflows/release.yml'),
  ...walk(path.join(ROOT, 'scripts'), (_, n) => /^(?:build|prepare|package|bundle|release)-capture/.test(n)),
];
for (const file of packaging) {
  if (disallowedMedia(readText(file))) errors.push(`Forbidden desktop media build in ${path.relative(ROOT, file)}`);
}
for (const dir of ['resources', 'bundle']) {
  for (const file of walk(path.join(desktop, dir), () => true)) {
    if (disallowedMedia(path.relative(desktop, file))) errors.push(`Forbidden desktop media file ${file}`);
  }
}
errors.push(...mediaNoticesErrors(readText(path.join(desktop, 'THIRD_PARTY_NOTICES.md')),
  readText(path.join(desktop, 'licenses/LGPL-2.1.txt'))));
const release = JSON.parse(readText(path.join(desktop, 'tauri.release.conf.json')));
if (!sameNames(release.bundle?.resources, ['THIRD_PARTY_NOTICES.md', 'licenses/', 'resources/bin/'])) {
  errors.push('Unexpected ClickCapture NSIS resource list');
}
if (process.platform === 'win32' && fs.existsSync(path.join(desktop, 'resources/bin'))) {
  try {
    execFileSync(process.execPath, ['scripts/verify-capture-media.mjs', desktop], { stdio: 'inherit' });
  } catch {
    errors.push('Staged ClickCapture media verification failed');
  }
}

// 4. ClickMotion Visual Constitution & 6-tool MCP cap
for (const f of walk(path.join(ROOT, 'apps/motion-engine'), (_, n) => /\.(m?js|html|css)$/i.test(n))) {
  const src = fs.readFileSync(f, 'utf8');
  if (src.includes('mountSceneShell')) {
    errors.push(`Visual Constitution violation: mountSceneShell found in ${path.relative(ROOT, f)}`);
  }
}
const { TOOLS } = await import(pathToFileURL(path.join(ROOT, 'apps/motion-engine/mcp/server.mjs')).href);
const { PRIMITIVES } = await import(pathToFileURL(path.join(ROOT, 'apps/motion-engine/src/script/choreography.mjs')).href);
if (!sameNames(TOOLS.map((tool) => tool.name), ['research_and_script', 'export_shotlist', 'capture_web',
  'compose_scenes', 'voice_and_captions', 'render_master', 'inspect_media', 'edit_media'])) {
  errors.push('ClickMotion MCP must expose the eight documented tools');
} else if (!sameNames(PRIMITIVES, ['cvcap-stage', 'continuous-canvas', 'code-magic-move', 'terminal-trace',
  'editorial-statement', 'benchmark-motion', 'sequence-lane'])) {
  errors.push('ClickMotion must support exactly the seven V3 primitives');
} else {
  console.log(`✔ ClickMotion Visual Constitution, ${PRIMITIVES.length} primitives and ${TOOLS.length}-tool MCP verified`);
}

// 5. ClickCapture minimalism & >=12px overlay typography
for (const f of walk(path.join(ROOT, 'apps/capture-studio/overlay'), (_, n) => /\.(html|css)$/i.test(n))) {
  const src = fs.readFileSync(f, 'utf8');
  for (const m of src.matchAll(/font-size\s*:\s*([0-9]+(?:\.[0-9]+)?)px/gi)) {
    if (Number(m[1]) < 12) {
      errors.push(`Overlay font-size ${m[1]}px < 12px in ${path.relative(ROOT, f)}`);
    }
  }
}
for (const f of walk(path.join(ROOT, 'apps/capture-studio/ui/src'), (_, n) => /\.(ts|tsx|css)$/i.test(n))) {
  const src = fs.readFileSync(f, 'utf8');
  for (const anti of ['timeline-zoom', 'audio-mixer', 'subtitle-editor']) {
    if (src.includes(anti)) {
      errors.push(`ClickCapture anti-goal UI identifier "${anti}" found in ${path.relative(ROOT, f)}`);
    }
  }
}
console.log('✔ ClickCapture minimalism & >=12px overlay typography verified');

// 6. Secret / credential shape scan
const SECRET_RE = /(?:AKIA[0-9A-Z]{16}|ghp_[A-Za-z0-9]{30,}|AIza[0-9A-Za-z_-]{35}|-----BEGIN [A-Z ]*PRIVATE KEY-----|sk-(?!\.\.)[A-Za-z0-9]{20,})/;
const scanFiles = [
  ...walk(path.join(ROOT, 'packages/cvcap'), (_, n) => /\.(m?js|rs|ts|tsx|json|md)$/i.test(n)),
  ...walk(path.join(ROOT, 'apps'), (_, n) => /\.(m?js|rs|ts|tsx|json|md|html|css)$/i.test(n)),
  ...walk(path.join(ROOT, 'scripts'), (_, n) => /\.(m?js)$/i.test(n)),
  ...walk(path.join(ROOT, 'skills'), (_, n) => /\.(md|json|m?js)$/i.test(n)),
  ...walk(path.join(ROOT, 'mcp'), (_, n) => /\.(m?js)$/i.test(n)),
];
for (const f of scanFiles) {
  const src = fs.readFileSync(f, 'utf8');
  if (SECRET_RE.test(src)) {
    errors.push(`Credential-shaped string found in ${path.relative(ROOT, f)}`);
  }
}
console.log(`✔ ${scanFiles.length} source files scanned — no credential-shaped strings`);

// 7. Required V2 documentation set
const requiredDocs = [
  'README.md',
  'ROADMAP.md',
  'llms.txt',
  'docs/ARCHITECTURE.md',
  'docs/MCP.md',
  'docs/USAGE.md',
  'docs/v2/README.md',
  'docs/v2/CVCAP_PROTOCOL.md',
  'docs/v2/CLICKCAPTURE_SPEC.md',
  'docs/v2/CLICKMOTION_SPEC.md',
];
for (const doc of requiredDocs) {
  if (!fs.existsSync(path.join(ROOT, doc))) {
    errors.push(`Missing required documentation file: ${doc}`);
  }
}
console.log(`✔ V2 documentation set complete (${requiredDocs.length} files)`);

// 8. The shipped skills and the installer must agree.
if (!sameNames(SKILL_NAMES, ['clickmotion-v3', 'clickmotion-v2', 'clickcapture-shotlist'])) {
  errors.push('Installer must include ClickMotion V3, V2 and ClickCapture shotlist skills.');
}
for (const skillName of SKILL_NAMES) {
  const skillFile = path.join(ROOT, 'skills', skillName, 'SKILL.md');
  if (!fs.existsSync(skillFile)) {
    errors.push(`Missing required skill file: skills/${skillName}/SKILL.md`);
    continue;
  }
  const skillText = fs.readFileSync(skillFile, 'utf8');
  if (skillName === 'clickmotion-v3') {
    if (skillText.trimEnd().split('\n').length >= 250) errors.push('Keep the ClickMotion V3 router below 250 lines.');
    for (const ref of ['references/primitives.md', 'references/voice-and-audio.md']) {
      if (!skillText.includes('](' + ref + ')') || !fs.existsSync(path.join(path.dirname(skillFile), ref))) {
        errors.push('Missing ClickMotion V3 reference or link: ' + ref);
      }
    }
  }
  const fmMatch = skillText.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!fmMatch) {
    errors.push(`Skill skills/${skillName}/SKILL.md is missing YAML frontmatter (--- ... ---).`);
    continue;
  }
  const fm = fmMatch[1];
  const nameMatch = fm.match(/^name:\s*(.+)$/m);
  const descMatch = fm.match(/^description:\s*(.+)$/m);
  if (!nameMatch || nameMatch[1].trim() !== skillName) {
    errors.push(`Skill skills/${skillName}/SKILL.md frontmatter "name" must equal "${skillName}".`);
  }
  if (!descMatch || descMatch[1].trim().length < 16) {
    errors.push(`Skill skills/${skillName}/SKILL.md frontmatter requires a non-empty "description".`);
  }
}
console.log(`✔ Agent Skills verified (${SKILL_NAMES.length} skills)`);

if (errors.length > 0) {
  console.error('\n✖ V2 repository check failed:\n- ' + errors.join('\n- '));
  process.exit(1);
}
console.log('\nAll V2 checks passed.');
