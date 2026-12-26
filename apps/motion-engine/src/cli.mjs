#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { legacyHint } from './tool-hints.mjs';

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
    console.log('ClickMotion CLI (V4)\nCommands: doctor | research | shotlist | capture-web | voice | compose | render | review | inspect-media | inspect-cvcap --file <package> | edit-media | tools [--compact]\nInventory: inspect-media --action inventory|locate --file <movie.mp4> [--time-ms N]\nStudio: studio-edit --file <project.motion.json> [--instance ID | --object ID] [--view objects|clips|parts|layout|selects|dialogue|captions|actions|focus] [--aspect landscape|portrait] [--offset N] [--input proposal.json]\nEvidence: inspect-media --action evidence --file <movie.mp4> [--start-ms N --end-ms N] [--version V --offset N | --version V --id obs-01]\nTiming: inspect-media --action timing --file <movie.mp4> [--click 3 | --offset 6]\nLocal: edit-media --file <movie.mp4> --workspace <dir> --action state|select|patch|render|reject|apply|protect|undo|redo|export [--input <request.json> | --brief <review.json>] [--revision N --draft ID --out <new.mp4>]\nReview: review --timing --video <movie.mp4> [--out <review.html>]');
    return;
  }

  if (cmd === 'doctor') {
    const { TOOLS } = await import('../mcp/server.mjs');
    const { detectBrowserInfo } = await import('./render/browser.mjs');
    const { detectMediaBinaries } = await import('./render/media.mjs');
    const { probeHardwareEncoders } = await import('./render/hw-encoder.mjs');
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
    const { TOOLS } = await import('../mcp/server.mjs');
    if (flags.compact) {
      console.log(JSON.stringify({ tools: TOOLS.map(t => t.name), studio:['studio-read','studio-propose'], inspect: TOOLS.find(t => t.name === 'inspect_media').inputSchema.properties.action.enum }));
      return;
    }
    console.log(JSON.stringify(TOOLS.map((t) => ({ name: t.name, description: t.description })), null, 2));
    return;
  }

  if(cmd==='studio-edit'){
    const {studioTool}=await import('./studio/studio-tools.mjs');
    if(typeof flags.file!=='string')throw new Error('Expected --file <project.motion.json>');
    const result=await studioTool({assetPath:flags.file,action:flags.input?'studio-propose':'studio-read',
      proposal:flags.input?JSON.parse(fs.readFileSync(flags.input,'utf8')):undefined,
      view:flags.view,aspect:flags.aspect,clipId:flags.clip,objectId:flags.object,instanceId:flags.instance,offset:Number(flags.offset??0)},flags.file);
    if(!result.ok)process.exitCode=1;
    console.log(JSON.stringify(result));
    return;
  }

  if (cmd === 'inspect-cvcap') {
    const { listMediaTracks, openCvcap, validateCvcap } = await import('../../../packages/cvcap/index.js');
    if (typeof flags.file !== 'string') throw new Error('Expected --file <package.cvcap>');
    const check = await validateCvcap(flags.file);
    if (!check.ok) throw new Error(check.errors.join(', '));
    const reader = await openCvcap(flags.file);
    try {
      const { schema, video, sourceSize } = reader.manifest;
      const tracks = listMediaTracks(reader.manifest);
      const samples = [];
      for (const ms of [0, Math.max(0, video.durationMs - 1)]) {
        const frame = await reader.getFrameAt(ms);
        samples.push({ ms, frameIndex: frame.frameIndex, bytes: frame.data.byteLength });
      }
      console.log(JSON.stringify({ ok: true, schema, video, sourceSize, tracks, samples }, null, 2));
    } finally {
      await reader.close();
    }
    return;
  }

  if (cmd === 'inspect-media') {
    const { inspectMedia } = await import('./media/inspect-media.mjs');
    const assetPath = path.resolve(flags.file || '');
    const action = flags.action || 'overview';
    if (action === 'timing' && typeof flags.file !== 'string') throw new Error('Expected --file <movie.mp4>');
    const integerFlag = key => flags[key] === undefined ? undefined :
      typeof flags[key] === 'string' && /^\d+$/.test(flags[key]) ? Number(flags[key]) : NaN;
    const result = await inspectMedia({
      action,
      assetPath,
      clientCapabilities: { vision: Boolean(flags.vision) },
      authScope: {
        allowed: flags.denied ? false : true,
        allowTiming: action === 'timing',
        allowImages: Boolean(flags['allow-images']),
        revoked: Boolean(flags.revoked),
      },
      budget: {
        maxImageCalls: flags['max-images'] ? Number(flags['max-images']) : 4,
        usedImageCalls: 0,
      },
      startMs:integerFlag('start-ms'),endMs:integerFlag('end-ms'),version:flags.version,observationId:flags.id,
      offset: integerFlag('offset'),
      clickNumber: integerFlag('click'),
      timeMs: flags['time-ms'] ? Number(flags['time-ms']) : 0,
      outDir: flags['out-dir'] ? path.resolve(flags['out-dir']) : null,
    });
    if (['timing','evidence'].includes(action) && !result.ok) process.exitCode = 1;
    console.log(JSON.stringify(result, null, ['timing','evidence'].includes(action) ? 0 : 2));
    return;
  }

  function selection(){
    const s={};
    if(flags.audio!==undefined)s.audioStream=flags.audio==='mute'?'mute':/^\d+$/.test(flags.audio)?Number(flags.audio):NaN;
    if(flags.fps!==undefined)s.outputFps=typeof flags.fps==='string'?Number(flags.fps):NaN;
    if(flags.digest!==undefined)s.videoSha256=flags.digest;
    return s;
  }

  if (cmd === 'edit-media' && (flags.action || flags.input || flags.brief)) {
    const { handleToolCall } = await import('../mcp/server.mjs');
    const read = file => JSON.parse(fs.readFileSync(path.resolve(file), 'utf8'));
    const request = flags.input ? read(flags.input) : {};
    Object.assign(request,selection());
    if (flags.brief) request.brief = read(flags.brief);
    if (flags.file) request.assetPath = path.resolve(flags.file);
    if (!request.assetPath) throw new Error('Expected --file <movie.mp4>');
    if (flags.workspace) request.workspaceDir = path.resolve(flags.workspace);
    if (flags.out) request.outputPath = path.resolve(flags.out);
    if (flags.draft) request.draftId = flags.draft;
    if (flags.revision != null) {
      if (typeof flags.revision !== 'string' || !/^\d+$/.test(flags.revision)) throw new Error('Invalid --revision');
      request.baseRevision = request.expectedRevision = Number(flags.revision);
    }
    request.action = flags.action ?? request.action ?? (request.brief || request.patch ? 'patch' : 'state');
    const { structuredContent } = await handleToolCall('edit_media', request);
    if (!structuredContent.ok) process.exitCode = 1;
    console.log(JSON.stringify(structuredContent, null, 2));
    return;
  }

  if (cmd === 'edit-media') {
    const { createMediaEditSession } = await import('./media/edit-media.mjs');
    const assetPath = path.resolve(flags.file || '');
    const outPath = path.resolve(flags.out || 'output-cut.mp4');
    const clipsRaw = flags.clips
      ? (fs.existsSync(flags.clips) ? fs.readFileSync(flags.clips, 'utf8') : flags.clips)
      : '[]';
    const parsed = JSON.parse(clipsRaw);
    const clips = Array.isArray(parsed) ? parsed : parsed.clips;
    const workspaceDir = path.resolve(flags.workspaceDir || flags.workspace || path.dirname(outPath));
    const session = await createMediaEditSession({ assetPath, workspaceDir });
    const baseRevision = session.getState().revision;
    const prop = session.propose({
      baseRevision,
      ...selection(),operationId: flags['operation-id'],
      intent: flags.intent || 'cli-deterministic-cut',
      clips,
    });
    if (!prop.ok) {
      console.error(JSON.stringify(prop, null, 2));
      process.exit(1);
    }
    const rendered = await session.renderDraft(prop.draft.draftId, outPath);
    const applied = rendered.ok && session.apply(prop.draft.draftId, { expectedRevision: baseRevision });
    if (!applied?.ok) process.exitCode = 1;
    console.log(JSON.stringify({ ok: Boolean(applied?.ok), draft: prop.draft, render: rendered, applied }, null, 2));
    return;
  }

  if (cmd === 'review') {
    const { generateReviewPlayer } = await import('./review-player/index.mjs');
    if (flags.timing) {
      if (typeof flags.video !== 'string') throw new Error('Expected review --timing --video <movie.mp4>');
      const { loadTiming } = await import('./media/delivery-timing.mjs');
      const { sha256File } = await import('./media/inspect-media.mjs');
      const assetPath = path.resolve(flags.video);
      const pair = await loadTiming(assetPath, {allowed: !flags.denied, allowTiming:true, revoked: !!flags.revoked}, sha256File);
      if (!pair.ok) throw new Error(pair.error);
      const outputPath = path.resolve(flags.out || assetPath + '.review.html');
      if (path.dirname(outputPath) !== path.dirname(assetPath) || !/\.html$/i.test(outputPath)) {
        throw new Error('Save the HTML review alongside the delivered movie.');
      }
      const written = generateReviewPlayer({ outputPath, title:flags.title || '成片复核',
        videoFile:'./'+encodeURIComponent(path.basename(assetPath)), timing:pair.data, videoDigest:pair.digest });
      console.log(written);
      return;
    }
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
  const toolName = Object.hasOwn(toolMap, cmd) && toolMap[cmd];
  if (!toolName) {
    console.error(legacyHint(cmd) || `Unknown command: ${cmd}`);
    process.exit(1);
  }
  const { handleToolCall } = await import('../mcp/server.mjs');
  const res = await handleToolCall(toolName, inputJson);
  console.log(res.content[0].text);
}

main().catch((err) => {
  console.error(err?.stack || err?.message || String(err));
  process.exit(1);
});
