#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { handleToolCall, TOOLS } from '../mcp/server.mjs';
import { detectBrowserInfo } from './render/browser.mjs';
import { detectMediaBinaries } from './render/media.mjs';
import { probeHardwareEncoders } from './render/hw-encoder.mjs';
import { generateReviewPlayer } from './review-player/index.mjs';

function parseFlags(args) {
  const flags = {};
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i];
    if (!a.startsWith('--')) continue;
    const key = a.slice(2);
    const next = args[i + 1];
    if (next !== undefined && !next.startsWith('--')) {
      flags[key] = next;
      i += 1;
    } else {
      flags[key] = true;
    }
  }
  return flags;
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  const flags = parseFlags(rest);

  if (!cmd || cmd === 'help' || cmd === '--help') {
    console.log('ClickMotion CLI (V2)\nCommands: doctor | research | shotlist | capture-web | voice | compose | render | review | tools');
    return;
  }

  if (cmd === 'doctor') {
    const browser = detectBrowserInfo();
    const media = detectMediaBinaries();
    const encoders = probeHardwareEncoders();
    console.log(JSON.stringify({
      ok: browser.available && media.ffmpeg.available && media.ffprobe.available,
      browser,
      media,
      encoders,
      mcpTools: TOOLS.map((t) => t.name),
    }, null, 2));
    return;
  }

  if (cmd === 'tools') {
    console.log(JSON.stringify(TOOLS.map((t) => ({ name: t.name, description: t.description })), null, 2));
    return;
  }

  if (cmd === 'review') {
    const timelinePath = path.resolve(flags.timeline || 'timeline.json');
    const timeline = JSON.parse(fs.readFileSync(timelinePath, 'utf8'));
    const outPath = path.resolve(flags.out || path.join(path.dirname(timelinePath), 'review.html'));
    const written = generateReviewPlayer({
      outputPath: outPath,
      videoFile: flags.video || './master.mp4',
      timeline,
      title: timeline.title || 'ClickMotion Review',
    });
    console.log(written);
    return;
  }

  const inputJson = flags.input ? JSON.parse(fs.readFileSync(path.resolve(flags.input), 'utf8')) : flags;
  if (cmd === 'render' && typeof inputJson.maxWorkers === 'string') inputJson.maxWorkers = Number(inputJson.maxWorkers);
  const toolMap = {
    research: 'research_and_script',
    shotlist: 'export_shotlist',
    'capture-web': 'capture_web',
    voice: 'voice_and_captions',
    compose: 'compose_scenes',
    render: 'render_master',
  };
  const toolName = toolMap[cmd];
  if (!toolName) {
    console.error(`Unknown command: ${cmd}`);
    process.exit(1);
  }
  const res = await handleToolCall(toolName, inputJson);
  console.log(res.content[0].text);
}

main().catch((err) => {
  console.error(err?.stack || err?.message || String(err));
  process.exit(1);
});
