import { existsSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';
import { DEFAULT_CONFIG_DIR, getUserPresets } from './config/index.mjs';
import { detectMediaBinaries } from './render/media.mjs';
import { probeHardwareEncoders } from './render/hw-encoder.mjs';
import { detectBrowserInfo } from './browser.mjs';
import { readProject } from './workspace.mjs';
import { renderCacheDir } from './render/segment-cache.mjs';
import { resolveTargetMap, SKILL_NAMES } from '../../scripts/install-skills.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

function sanitizeTtsSummary(providers = {}) {
  const tts = providers.tts || {};
  const active = tts.activeProvider || 'edge-tts-builtin';
  let hasCredential = false;
  let model = null;
  let voice = null;

  if (active === 'dashscope-tts') {
    const d = tts.dashscopeTts || {};
    hasCredential = Boolean(d.hasCredential);
    model = d.model || null;
    voice = d.rolePreset || d.voice || null;
  } else if (active === 'openai-compatible') {
    const o = tts.openaiCompatible || {};
    hasCredential = Boolean(o.hasCredential);
    model = o.model || null;
    voice = o.voice || null;
  } else if (active === 'edge-tts-builtin' || active === 'edge-tts-python') {
    hasCredential = true;
    voice = tts.edgeTts?.voice || null;
  } else if (active === 'custom-script') {
    hasCredential = Boolean(tts.customScript?.command);
    voice = tts.customScript?.voice || null;
  }

  return { activeProvider: active, hasCredential, model, voice };
}

function inspectInstalledSkills(home = homedir()) {
  const map = resolveTargetMap(home);
  const targets = [];
  for (const [key, info] of Object.entries(map)) {
    if (key !== 'claude' && !existsSync(info.root)) continue;
    let installedCount = 0;
    const missing = [];
    for (const skill of SKILL_NAMES) {
      if (existsSync(join(info.skillsDir, skill, 'SKILL.md'))) installedCount += 1;
      else missing.push(skill);
    }
    targets.push({
      target: key,
      skillsDir: info.skillsDir,
      installedCount,
      totalCount: SKILL_NAMES.length,
      synced: missing.length === 0,
      missing,
    });
  }
  return {
    totalSkills: SKILL_NAMES.length,
    targets,
    allSynced: targets.length > 0 && targets.every((t) => t.synced),
  };
}

/**
 * Runs environment & configuration health checks without exposing secrets or secretRef identifiers,
 * and emits a ready-to-paste MCP v3 JSON configuration snippet for AI coding clients.
 */
export async function runDoctor({ configDir = DEFAULT_CONFIG_DIR, projectPath, home = homedir(), probeEncoders = true } = {}) {
  const major = Number(process.versions.node.split('.')[0]) || 0;
  const node = { version: process.version, major, ok: major >= 20 };

  const engineNodeModules = existsSync(join(ROOT, 'packages/engine/node_modules'));
  const mcpNodeModules = existsSync(join(ROOT, 'mcp/node_modules'));
  const dependencies = {
    engineNodeModules,
    mcpNodeModules,
    ok: engineNodeModules && mcpNodeModules,
  };

  const media = detectMediaBinaries();
  const encoders = media.ffmpeg.available && probeEncoders
    ? await probeHardwareEncoders({ ffmpeg: media.ffmpeg.path, listAll: true, timeoutMs: 2500 })
    : { selected: 'libx264', available: [], platform: process.platform, skipped: !probeEncoders };

  const browser = detectBrowserInfo();

  let config = null;
  let configError = null;
  try {
    const presets = getUserPresets(configDir);
    config = {
      workspaceDir: presets.workspaceDir,
      defaultTheme: presets.stylePresets?.defaultTheme || 'obsidian-glass',
      defaultAspectRatio: presets.stylePresets?.defaultAspectRatio || '16:9',
      dashscopeConfigured: Boolean(presets.providers?.dashscope?.hasCredential),
      tts: sanitizeTtsSummary(presets.providers),
      asr: { activeProvider: presets.providers?.asr?.activeProvider || 'script-vad' },
      imageGen: {
        activeProvider: presets.providers?.imageGen?.activeProvider || 'procedural',
        agentCallPolicy: presets.providers?.imageGen?.agentCallPolicy || 'delegate-to-agent',
      },
    };
  } catch (err) {
    configError = err.message;
  }

  const skills = inspectInstalledSkills(home);

  let project = null;
  if (projectPath) {
    const absProj = resolve(projectPath);
    if (existsSync(join(absProj, 'project.json')) || existsSync(join(absProj, 'session.json'))) {
      try {
        const info = readProject(absProj);
        const cacheDir = renderCacheDir(info.projectDir);
        const cachedSegments = existsSync(cacheDir)
          ? readdirSync(cacheDir).filter((n) => n.endsWith('.mp4') && !n.startsWith('.tmp_')).length
          : 0;
        project = {
          exists: true,
          projectId: info.project.projectId,
          title: info.project.title,
          mode: info.project.production?.mode || 'legacy',
          scenes: (info.project.tracks?.visual || []).length,
          captures: (info.project.captures || []).length,
          cachedSegments,
        };
      } catch (err) {
        project = { exists: true, error: err.message };
      }
    } else {
      project = { exists: false, path: absProj };
    }
  }

  const issues = [];
  const recommendations = [];
  if (!node.ok) {
    issues.push(`Node.js >= 20 required (detected ${node.version}).`);
    recommendations.push('Install Node.js 20 LTS or newer.');
  }
  if (!dependencies.engineNodeModules) {
    issues.push('packages/engine/node_modules missing.');
    recommendations.push('Run: npm ci --prefix packages/engine');
  }
  if (!dependencies.mcpNodeModules) {
    issues.push('mcp/node_modules missing.');
    recommendations.push('Run: npm ci --prefix mcp');
  }
  if (!media.ffmpeg.available || !media.ffprobe.available) {
    issues.push('FFmpeg and/or FFprobe not found on PATH.');
    recommendations.push('Install FFmpeg + FFprobe or configure CLICKVIDEO_FFMPEG_PATH / CLICKVIDEO_FFPROBE_PATH.');
  }
  if (!browser.available) {
    issues.push('Chromium / Chrome / Edge browser executable not found.');
    recommendations.push('Install Chromium via: npx playwright install chromium --prefix packages/engine (or install Edge/Chrome).');
  }
  if (configError) {
    issues.push(`User configuration error: ${configError}`);
  }
  if (!skills.allSynced) {
    recommendations.push('Sync latest ClickVideo Agent Skills via: npm run install:skills');
  }
  if (config && config.tts.activeProvider === 'edge-tts-builtin' && !config.dashscopeConfigured) {
    recommendations.push('Optional: configure Bailian / DashScope API key in ClickVideo Studio Settings for Qwen-Audio-3.1 pro narration.');
  }

  const mcpConfigSnippet = {
    mcpServers: {
      clickvideo: {
        command: 'node',
        args: [join(ROOT, 'mcp', 'server.mjs')],
      },
    },
  };

  return {
    ok: node.ok && dependencies.ok && media.ffmpeg.available && media.ffprobe.available && browser.available && !configError,
    root: ROOT,
    node,
    dependencies,
    media,
    encoders,
    browser,
    config,
    ...(configError ? { configError } : {}),
    skills,
    ...(project ? { project } : {}),
    issues,
    recommendations,
    mcpConfigSnippet,
  };
}
