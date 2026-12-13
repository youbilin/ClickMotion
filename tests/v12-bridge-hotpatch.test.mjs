import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createProject } from '../packages/core/model.js';
import { startBridge } from '../packages/engine/bridge/index.mjs';
import { writeAsset, writeProject, resolveProjectAsset } from '../packages/engine/workspace.mjs';

const requireEngine = createRequire(new URL('../packages/engine/package.json', import.meta.url));
const { createCanvas } = requireEngine('@napi-rs/canvas');

async function setupBridge(t) {
  const root = mkdtempSync(join(tmpdir(), 'cv-v12-bridge-'));
  const workspaceDir = join(root, 'workspace');
  const configDir = join(root, 'private');
  const dir = join(workspaceDir, 'proj_v12');
  mkdirSync(join(dir, 'clips'), { recursive: true });
  mkdirSync(join(dir, 'scenes'), { recursive: true });

  const canvas = createCanvas(320, 180);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#181410';
  ctx.fillRect(0, 0, 320, 180);
  ctx.fillStyle = '#D97736';
  ctx.fillRect(40, 30, 180, 90);
  const pngBytes = await canvas.encode('png');
  const frameSrc = writeAsset(dir, 'frames', pngBytes, 'png');
  const refDataUrl = `data:image/png;base64,${pngBytes.toString('base64')}`;

  writeFileSync(join(dir, 'clips', 'clip_01.events.json'), JSON.stringify({
    events: [
      { tMs: 400, kind: 'click', nx: 0.3, ny: 0.4 },
      { tMs: 3800, kind: 'shortcut', nx: 0.7, ny: 0.6, keystroke: 'Ctrl+S' },
    ],
  }));

  writeProject(dir, createProject({
    projectId: 'proj_v12',
    title: 'V12 Bridge Parity',
    tracks: {
      visual: [
        {
          id: 'step_1',
          type: 'capture-step',
          frame: { before: frameSrc, viewport: { width: 320, height: 180 } },
          captureStatus: 'ready',
          durationMs: 1200,
          holdMs: 1200,
        },
        {
          id: 'clip_1',
          type: 'video-clip',
          src: 'clips/clip_01.mp4',
          eventsSrc: 'clips/clip_01.events.json',
          durationMs: 5000,
        },
      ],
      captions: [
        {
          id: 'cap_1',
          sceneId: 'step_1',
          startMs: 100,
          endMs: 1800,
          text: '点击这里打开设置',
          words: [
            { word: '点击这里', startMs: 100, endMs: 900 },
            { word: '打开设置', startMs: 900, endMs: 1800 },
          ],
        },
      ],
    },
    script: {
      blocks: [
        { id: 'blk_1', sceneId: 'step_1', role: 'hook', visualAnchor: '主界面', text: '点击这里打开设置。' },
        { id: 'blk_2', sceneId: 'clip_1', role: 'tour', visualAnchor: '操作流', text: '接着按下快捷键保存。' },
      ],
    },
  }));

  const bridge = await startBridge({ port: 0, configDir, workspaceDir });
  const baseUrl = `http://127.0.0.1:${bridge.runtime.port}`;
  t.after(async () => {
    await bridge.close();
    rmSync(root, { recursive: true, force: true });
  });

  const request = (path, method = 'GET', body) => fetch(baseUrl + path, {
    method,
    headers: {
      Authorization: `Bearer ${bridge.runtime.token}`,
      'Content-Type': 'application/json',
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });

  return { dir, bridge, baseUrl, request, refDataUrl };
}

test('stage-session sync updates stage-input in place without recreating session', async (t) => {
  const { request } = await setupBridge(t);
  const created = await (await request('/v1/projects/proj_v12/stage-session', 'POST', { width: 960 })).json();
  assert.ok(created.id && created.stageUrl);
  const inputUrl = created.stageUrl.replace(/stage$/, 'stage-input');
  const before = await (await fetch(inputUrl)).json();
  assert.equal(before.project.title, 'V12 Bridge Parity');

  const proj = (await (await request('/v1/projects/proj_v12')).json()).project;
  proj.title = 'Patched In-Place Title';
  const patched = await (await request('/v1/projects/proj_v12', 'PATCH', {
    expectedRevision: proj.revision,
    project: proj,
  })).json();
  assert.equal(patched.project.title, 'Patched In-Place Title');

  const syncRes = await request(`/v1/stage-sessions/${created.id}/sync`, 'POST', {});
  assert.equal(syncRes.status, 200);
  const syncJson = await syncRes.json();
  assert.equal(syncJson.ok, true);
  assert.equal(syncJson.revision, patched.project.revision);

  const after = await (await fetch(inputUrl)).json();
  assert.equal(after.project.title, 'Patched In-Place Title');
});

test('Bridge exposes V11/V12 actions (dials, script audit, style clone, cuts, telemetry, review notes) & GET diagnostics', async (t) => {
  const { dir, request, refDataUrl } = await setupBridge(t);
  const getProj = async () => (await (await request('/v1/projects/proj_v12')).json()).project;
  const act = async (tool, args = {}) => {
    const p = await getProj();
    const res = await request('/v1/projects/proj_v12/actions', 'POST', {
      expectedRevision: p.revision,
      tool,
      args,
    });
    const json = await res.json();
    assert.equal(res.status, 200, `${tool} failed: ${json.error}`);
    return json;
  };

  // 1. update_brief_dials
  const dialsRes = await act('update_brief_dials', {
    thesis: 'Direct DOM evidence beats abstract slides.',
    endingTakeaway: 'Verify pixels before shipping.',
    dials: { clock: 'reads', continuity: 'one-shape', register: 'editorial', textPolicy: 'in-world' },
  });
  assert.equal(dialsRes.brief.dials.clock, 'reads');
  assert.equal(dialsRes.brief.thesis, 'Direct DOM evidence beats abstract slides.');

  // 2. audit_script & GET /script-audit
  const auditRes = await act('audit_script', {});
  assert.equal(auditRes.ok, true);
  assert.ok(existsSync(join(dir, 'production', 'script-review.md')));
  const getAudit = await (await request('/v1/projects/proj_v12/script-audit')).json();
  assert.equal(getAudit.ok, true);

  // 3. clone_style
  const cloned = await act('clone_style', {
    images: [{ name: 'ref.png', dataUrl: refDataUrl }],
    styleId: 'studio-amber',
    name: 'Studio Amber',
  });
  assert.equal(cloned.styleId, 'studio-amber');
  assert.equal(cloned.project.canvas.theme, 'studio-amber');

  // 4. toggle_transcript_cut & clear_transcript_cuts
  const cutRes = await act('toggle_transcript_cut', { startMs: 100, endMs: 900, reason: 'transcript' });
  assert.equal(cutRes.timelineCuts.length, 1);
  const cleared = await act('clear_transcript_cuts', { onlyTranscript: true });
  assert.equal(cleared.timelineCuts.length, 0);

  // 5. plan_telemetry
  const telRes = await act('plan_telemetry', { sceneId: 'clip_1', mode: 'zoom-and-ramp', defaultScale: 1.7 });
  assert.equal(telRes.cameraBlocksAdded, 2);
  assert.ok(telRes.speedRamps.length >= 1);

  // 6. add_review_note, review-prompt, resolve_review_note, delete_review_note
  const addedNote = await act('add_review_note', {
    sceneId: 'step_1',
    timeMs: 450,
    rect: { x: 0.1, y: 0.1, w: 0.25, h: 0.2 },
    text: 'Tighten card padding',
  });
  assert.equal(addedNote.note.status, 'open');

  const promptRes = await (await request('/v1/projects/proj_v12/review-prompt')).json();
  assert.equal(promptRes.openCount, 1);
  assert.ok(promptRes.prompt.includes('Tighten card padding'));

  const snapRes = await (await request('/v1/projects/proj_v12/snapshot')).json();
  assert.ok(snapRes.markdown.includes('Open Review Notes (1)'));
  assert.ok(snapRes.markdown.includes('clock=reads'));

  const resolvedNote = await act('resolve_review_note', { noteId: addedNote.note.id, resolved: true });
  assert.equal(resolvedNote.note.status, 'resolved');

  const deletedNote = await act('delete_review_note', { noteId: addedNote.note.id });
  assert.equal(deletedNote.deletedId, addedNote.note.id);

  // 7. delivered-qa & production privacy check
  const qaRes = await (await request('/v1/projects/proj_v12/delivered-qa')).json();
  assert.equal(qaRes.available, false);
  const privateCheck = await request('/v1/projects/proj_v12/assets/production/audit.log');
  assert.notEqual(privateCheck.status, 200);
});

test('Bridge render jobs support sample_html and publish_pack deliverables', async (t) => {
  const { dir, request } = await setupBridge(t);

  for (const kind of ['sample_html', 'publish_pack']) {
    const created = await (await request('/v1/render/jobs', 'POST', { projectId: 'proj_v12', kind })).json();
    assert.ok(created.id);
    const deadline = Date.now() + 45000;
    let job;
    do {
      job = await (await request(`/v1/render/jobs/${created.id}`)).json();
      if (job.status === 'complete' || job.status === 'failed') break;
      await new Promise((r) => setTimeout(r, 60));
    } while (Date.now() < deadline);
    assert.equal(job.status, 'complete', job.error || `Timed out in status: ${job.status}`);
    assert.ok(job.result.src.endsWith('.zip'));
    const bytes = readFileSync(resolveProjectAsset(dir, job.result.src));
    assert.equal(bytes.readUInt32LE(), 0x04034b50);
    const assetRes = await request(`/v1/projects/proj_v12/assets/${job.result.src}`);
    assert.equal(assetRes.status, 200);
    if (kind === 'sample_html') {
      const htmlRes = await request(`/v1/projects/proj_v12/assets/${job.result.previewSrc}`);
      assert.equal(htmlRes.status, 200);
    }
  }
});
