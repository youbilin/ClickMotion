import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { handleMessage } from '../mcp/server.mjs';
import { V3_TOOLS } from '../mcp/v3-tools.mjs';
import { listAllStyleSkills } from '../packages/engine/assets-library.mjs';
import { detectMediaBinaries, runMediaCommand } from '../packages/engine/render/media.mjs';
import { readProject } from '../packages/engine/workspace.mjs';

const requireEngine = createRequire(new URL('../packages/engine/package.json', import.meta.url));
const { createCanvas } = requireEngine('@napi-rs/canvas');
const { ffmpeg, ffprobe } = detectMediaBinaries();
const hasMedia = ffmpeg.available && ffprobe.available;

function tempDir(t, prefix = 'cv-v11-mcp-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function callMcp(name, args) {
  const res = await handleMessage({ id: Math.floor(Math.random() * 100000), method: 'tools/call', params: { name, arguments: args } });
  if (res.error) throw new Error(`MCP error (${name}): ${res.error.message}`);
  if (res.result?.isError) throw new Error(`Tool error (${name}): ${res.result.content?.[0]?.text}`);
  const data = JSON.parse(res.result.content[0].text);
  return { data, content: res.result.content };
}

function writeSamplePng(outPath, bg, accent) {
  const c = createCanvas(640, 360);
  const ctx = c.getContext('2d');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, 640, 360);
  ctx.fillStyle = '#2A221D';
  ctx.fillRect(72, 64, 496, 224);
  ctx.fillStyle = accent;
  ctx.beginPath();
  ctx.arc(480, 176, 44, 0, Math.PI * 2);
  ctx.fill();
  writeFileSync(outPath, c.toBuffer('image/png'));
}

function createToneWav(sec = 5, freq = 293.66, sampleRate = 48000) {
  const n = Math.round(sec * sampleRate);
  const pcm = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i += 1) {
    const s = Math.sin(2 * Math.PI * freq * (i / sampleRate)) * 0.25;
    pcm.writeInt16LE(Math.round(s * 32767), i * 2);
  }
  const hdr = Buffer.alloc(44);
  hdr.write('RIFF', 0); hdr.writeUInt32LE(36 + pcm.length, 4); hdr.write('WAVEfmt ', 8);
  hdr.writeUInt32LE(16, 16); hdr.writeUInt16LE(1, 20); hdr.writeUInt16LE(1, 22);
  hdr.writeUInt32LE(sampleRate, 24); hdr.writeUInt32LE(sampleRate * 2, 28);
  hdr.writeUInt16LE(2, 32); hdr.writeUInt16LE(16, 34);
  hdr.write('data', 36); hdr.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([hdr, pcm]);
}

test('MCP v3 preserves exact 12-tool surface while exposing all V11 schema capabilities', async () => {
  assert.equal(V3_TOOLS.length, 12);
  const byName = new Map(V3_TOOLS.map((t) => [t.name, t.inputSchema.properties]));
  assert.ok(byName.get('project_configure').dials);
  assert.ok(byName.get('project_configure').referenceImages);
  assert.ok(byName.get('production_plan').auditScript);
  assert.ok(byName.get('production_gate').motionBlurSamples);
  assert.ok(byName.get('production_gate').deliveredQa);
  assert.equal(byName.get('voice_produce').action.enum.includes('split_take'), true);
  assert.equal(byName.get('inspect_visuals').kind.enum.includes('delivered_qa'), true);
  assert.equal(byName.get('inspect_visuals').kind.enum.includes('style_compare'), true);
  assert.equal(byName.get('render_deliverable').target.enum.includes('sample_html'), true);
  assert.equal(byName.get('render_deliverable').target.enum.includes('remux_audio'), true);
  assert.equal(byName.get('render_deliverable').target.enum.includes('publish_pack'), true);
});

test('MCP v3 handlers drive V11 dials, style-clone, script-audit, split-take, compare, sample_html, and publish_pack end-to-end', { skip: !hasMedia }, async (t) => {
  const dir = tempDir(t);
  const configDir = join(dir, 'cfg');
  const emptyConfig = join(dir, 'cfg-empty');
  const projPath = join(dir, 'v11-mcp-demo');
  const refImg = join(dir, 'ref.png');
  const genImg = join(dir, 'gen.png');
  writeSamplePng(refImg, '#17120F', '#D97736');
  writeSamplePng(genImg, '#181310', '#DF7E3B');

  // 1. project_configure: dials + reference style clone without touching 9 built-in styles
  const { data: cfgRes } = await callMcp('project_configure', {
    create: true,
    projectPath: projPath,
    configDir,
    title: 'V11 MCP Full Integration',
    genreId: 'tech-explainer',
    mode: 'streamlined',
    referenceImages: [refImg],
    cloneStyleId: 'mcp-amber-ink',
    cloneStyleName: 'MCP Amber Ink',
    dials: {
      clock: 'reads',
      continuity: 'one-shape',
      register: 'editorial',
      textPolicy: 'in-world',
    },
  });
  assert.equal(cfgRes.ok, true);
  assert.equal(cfgRes.theme, 'mcp-amber-ink');
  assert.equal(cfgRes.dials.clock, 'reads');
  assert.equal(cfgRes.dials.continuity, 'one-shape');
  assert.equal(listAllStyleSkills({ configDir: emptyConfig }).length, 9);

  // 2. voice_produce (script) + brief thesis anchors + production_plan(auditScript: true)
  await callMcp('production_gate', {
    projectPath: projPath,
    action: 'submit',
    gate: 'G0',
    artifact: {
      topic: 'IP Provenance',
      audience: 'general-public',
      thesis: 'IP provenance determines whether AI agents pass verification.',
      endingTakeaway: 'Verify ASN before launching automation.',
      mustInclude: ['自治系统编号'],
      mustAvoid: ['家人们谁懂'],
      dials: { clock: 'reads', continuity: 'one-shape', register: 'editorial', textPolicy: 'in-world' },
    },
  });

  await callMcp('voice_produce', {
    projectPath: projPath,
    action: 'script',
    blocks: [
      {
        id: 'b1',
        role: 'hook',
        question: 'Why Home IPs Pass Verification',
        visualAnchor: 'Residential passport vs datacenter stamp',
        breathAfterMs: 450,
        text: '[cue:asn] 网站识别访客看的是自治系统编号。',
      },
    ],
  });

  const { data: auditRes } = await callMcp('production_plan', {
    projectPath: projPath,
    auditScript: true,
  });
  assert.equal(auditRes.ok, true);
  assert.match(auditRes.reviewMarkdown, /# Script Anti-Drift Review/);
  assert.match(auditRes.reviewMarkdown, /Why Home IPs Pass Verification/);

  // Attach one code scene so voice split_take, delivered_qa, remux_audio, sample_html, and publish_pack all operate on a populated timeline
  const sceneHtml = `<!doctype html><html><body style="margin:0;background:#17120F">
    <canvas id="c" width="640" height="360" style="width:100%;height:100%;display:block"></canvas>
    <script>
      const ctx = document.getElementById('c').getContext('2d');
      window.__CLICKVIDEO_SCENE__ = {
        async init() {},
        seek(t) {
          ctx.fillStyle = '#17120F'; ctx.fillRect(0,0,640,360);
          ctx.fillStyle = '#D97736'; ctx.fillRect(80, 90, 480, 180);
          return { focusAnchor: { cx: 0.5, cy: 0.5 } };
        },
        destroy() {},
      };
    </script>
  </body></html>`;
  const { data: sceneRes } = await callMcp('scene_upsert', {
    projectPath: projPath,
    source: sceneHtml,
    durationMs: 3200,
    runPreflight: false,
  });
  const sceneId = sceneRes.scene?.id || readProject(projPath).project.tracks.visual[0].id;
  await callMcp('voice_produce', {
    projectPath: projPath,
    action: 'script',
    blocks: [
      {
        id: 'b1',
        sceneId,
        role: 'hook',
        question: 'Why Home IPs Pass Verification',
        visualAnchor: 'Residential passport vs datacenter stamp',
        breathAfterMs: 450,
        text: '[cue:asn] 网站识别访客看的是自治系统编号。',
      },
    ],
  });

  // 3. voice_produce(action: 'split_take')
  const rawAudio = join(dir, 'raw-take.wav');
  writeFileSync(rawAudio, createToneWav(5.2, 261.63));
  const { data: splitRes } = await callMcp('voice_produce', {
    projectPath: projPath,
    action: 'split_take',
    audioPath: rawAudio,
    transcriptWords: [
      { word: '网站', startMs: 150, endMs: 450 },
      { word: '识别', startMs: 480, endMs: 780 },
      { word: '访客看的是', startMs: 800, endMs: 1200 },
      // Clean second take
      { word: '网站', startMs: 1900, endMs: 2250 },
      { word: '识别访客', startMs: 2280, endMs: 2700 },
      { word: '看的是', startMs: 2730, endMs: 3050 },
      { word: '自治系统编号', startMs: 3080, endMs: 3850 },
    ],
  });
  assert.equal(splitRes.matchedCount, 1);
  assert.equal(existsSync(join(projPath, 'audio/voice/split_b1.wav')), true);

  // 4. inspect_visuals(kind: 'style_compare')
  const { data: cmpData, content: cmpContent } = await callMcp('inspect_visuals', {
    projectPath: projPath,
    kind: 'style_compare',
    referenceImagePath: refImg,
    generatedImagePath: genImg,
  });
  assert.equal(existsSync(cmpData.outputPath), true);
  assert.equal(cmpContent.some((c) => c.type === 'image' && c.mimeType === 'image/png'), true);

  // 5. inspect_visuals(kind: 'delivered_qa') + render_deliverable('remux_audio') using fast FFmpeg synthetic clip
  const syntheticMp4 = join(projPath, 'exports', 'synth.mp4');
  await callMcp('render_deliverable', { projectPath: projPath, target: 'sample_html' });
  await runMediaCommand(ffmpeg.path, [
    '-v', 'error', '-y',
    '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=30:duration=2.2',
    '-f', 'lavfi', '-i', 'sine=frequency=220:sample_rate=48000:duration=2.2',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac',
    syntheticMp4,
  ]);
  const { data: remuxRes } = await callMcp('render_deliverable', {
    projectPath: projPath,
    target: 'remux_audio',
    videoPath: syntheticMp4,
    outputPath: join(projPath, 'exports', 'remuxed.mp4'),
  });
  assert.equal(existsSync(remuxRes.outputPath), true);

  const { data: qaRes, content: qaContent } = await callMcp('inspect_visuals', {
    projectPath: projPath,
    kind: 'delivered_qa',
    videoPath: remuxRes.outputPath,
  });
  assert.equal(existsSync(qaRes.hookSheetPath), true);
  assert.equal(existsSync(qaRes.phoneSheetPath), true);
  assert.equal(existsSync(qaRes.criticPackPath), true);
  assert.ok(qaContent.filter((c) => c.type === 'image').length >= 2);

  // 6. render_deliverable('sample_html' + 'publish_pack')
  const { data: sampleRes } = await callMcp('render_deliverable', {
    projectPath: projPath,
    target: 'sample_html',
  });
  assert.equal(existsSync(sampleRes.entryPath), true);
  assert.equal(/[A-Za-z]:\\\\|\/Users\//i.test(readFileSync(sampleRes.entryPath, 'utf8')), false);

  const { data: pubRes } = await callMcp('render_deliverable', {
    projectPath: projPath,
    target: 'publish_pack',
    videoPath: remuxRes.outputPath,
  });
  assert.equal(existsSync(pubRes.srtPath), true);
  assert.equal(existsSync(pubRes.chaptersPath), true);
  assert.equal(existsSync(pubRes.mdPath), true);
  assert.match(readFileSync(pubRes.chaptersPath, 'utf8'), /Why Home IPs Pass Verification/);
});
