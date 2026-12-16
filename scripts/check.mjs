import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
export function sameNames(actual, expected) {
  return Array.isArray(actual) && actual.length === expected.length
    && expected.every((name) => actual.includes(name));
}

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

import { verifySnapshot } from './verify-cvcap.mjs';
verifySnapshot();
const policy = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const sdkDir = path.join(ROOT, 'packages/cvcap');
const metadata = JSON.parse(fs.readFileSync(path.join(sdkDir, 'package.json'), 'utf8'));
if (!policy.private || !metadata.private || metadata.license !== 'Apache-2.0') {
  errors.push('Verify application publication settings and SDK licensing.');
}
for (const name of ['LICENSE', 'LICENSE-MIT', 'NOTICE', 'THIRD_PARTY_WASM.txt']) {
  if (!fs.existsSync(path.join(sdkDir, name))) errors.push('Missing CVCap notice ' + name);
}

if (policy.license !== 'MPL-2.0') errors.push('Check the Motion package license.');
for (const name of ['apps/capture-studio', 'vendor/cvcap', 'docs/v4', 'migration', '.github/workflows/release.yml']) {
  if (fs.existsSync(path.join(ROOT, name))) errors.push('Unexpected public source path ' + name);
}
// 1. Parse every JS/MJS file in this repository
const jsFiles = [
  ...walk(path.join(ROOT, 'packages/cvcap'), (_, n) => /\.(m?js)$/i.test(n)),
  ...walk(path.join(ROOT, 'apps/motion-engine'), (_, n) => /\.(m?js)$/i.test(n)),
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

for (const f of walk(path.join(ROOT, 'apps/motion-engine'), (_, n) => /\.(m?js|ts|tsx|html|css)$/i.test(n))) {
  const src = fs.readFileSync(f, 'utf8');
  for (const bad of ['apps/capture-studio', ...LEGACY_PATHS]) {
    if (src.includes(bad)) {
      errors.push(`Boundary violation: motion-engine references "${bad}" (${path.relative(ROOT, f)})`);
    }
  }
}
console.log('✔ Application and SDK boundary isolation verified');

// Keep the optional EPL layout engine inside ClickMotion.
for (const unit of ['apps/motion-engine', 'packages/cvcap']) {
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

// 4. ClickMotion Visual Constitution & 8-tool MCP cap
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

// 6. Secret / credential shape scan
const SECRET_RE = /(?:AKIA[0-9A-Z]{16}|ghp_[A-Za-z0-9]{30,}|AIza[0-9A-Za-z_-]{35}|-----BEGIN [A-Z ]*PRIVATE KEY-----|sk-ws-[A-Za-z0-9._-]{16,}|sk-(?!\.\.)[A-Za-z0-9]{20,})/;
const scanFiles = [
  ...walk(path.join(ROOT, 'tests'), (_, n) => /\.(m?js|json)$/i.test(n)),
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

const requiredDocs = ["README.md","LICENSE","docs/v2/CVCAP_PROTOCOL.md","mcp/server.mjs","apps/motion-engine/package.json","tests/v3-cvcap-worker.test.mjs"];
for (const doc of requiredDocs) {
  if (!fs.existsSync(path.join(ROOT, doc))) {
    errors.push(`Missing required documentation file: ${doc}`);
  }
}
if (fs.existsSync(path.join(ROOT,'apps/capture-studio'))) errors.push('Unexpected second application');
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
    for (const ref of ['references/media.md', 'references/primitives.md', 'references/voice-and-audio.md']) {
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
  console.error('\n✖ ClickMotion repository check failed:\n- ' + errors.join('\n- '));
  process.exit(1);
}
console.log('\nAll ClickMotion checks passed.');
