import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createProject, normalizeBrief, normalizeFilmDials, normalizeScript } from '../packages/core/model.js';
import { writeProject, readProject } from '../packages/engine/workspace.mjs';
import { initProduction, submitGateArtifact, sceneFingerprint } from '../packages/engine/production.mjs';
import { auditBriefJargon, scanDynamicJargon } from '../packages/engine/jargon.mjs';
import { auditScriptGovernance } from '../packages/engine/script-audit.mjs';
import { auditSceneMotion } from '../packages/engine/render/stage-composer.mjs';
import { addCodeSceneChecked } from '../packages/engine/scenes.mjs';
import { streamlinedPlan } from '../packages/engine/streamlined-workflow.mjs';
import { chromiumPath } from '../packages/engine/browser.mjs';

let hasBrowser = false;
try { hasBrowser = Boolean(chromiumPath()); } catch {}

function workspace(t, prefix = 'cv-v11-m1-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const VALID_SCENE_HTML = `<!doctype html><html><body style="margin:0;background:#F4F0E6;font-family:sans-serif">
  <canvas id="c" width="960" height="540" style="width:100%;height:100%;display:block"></canvas>
  <script>
    const c = document.getElementById('c');
    const ctx = c.getContext('2d');
    window.__CLICKVIDEO_SCENE__ = {
      async init() { this.seek(0); },
      seek(timeMs) {
        const hold = timeMs >= 2000 && timeMs <= 5500;
        const x = hold ? 480 : 120 + (timeMs / 8000) * 600;
        ctx.fillStyle = '#F4F0E6';
        ctx.fillRect(0, 0, 960, 540);
        ctx.fillStyle = '#1E5649';
        ctx.fillRect(48, 48, 280, 48);
        ctx.fillStyle = '#B44728';
        ctx.beginPath();
        ctx.arc(x, 260, 64, 0, Math.PI * 2);
        ctx.fill();
        return { focusAnchor: { cx: 0.5, cy: 0.48 } };
      },
      destroy() {},
    };
  </script>
</body></html>`;

test('V11 normalizeBrief and normalizeScript preserve thesis, dials, outOfScope, spokenTerms, and block metadata across roundtrips', () => {
  const brief = normalizeBrief({
    topic: 'IP 与 ASN 基础',
    audience: 'general-public',
    thesis: 'IP 是门牌号、ASN 是户口本，两步就能分清机房与真家宽。',
    endingTakeaway: '日常挑绿区低风险家庭宽带，账号自然更稳。',
    coreMetaphor: '门牌号与户口本',
    outOfScope: ['路由器刷机', 'BGP 路由表配置'],
    spokenTerms: ['门牌号', '户口本'],
    analogyMap: { ASN: '颁发门牌号的户口管理机构' },
    dials: { clock: 'reads', continuity: 'one-shape', register: 'handmade', textPolicy: 'in-world' },
  });

  assert.equal(brief.thesis.includes('门牌号'), true);
  assert.equal(brief.coreMetaphor, '门牌号与户口本');
  assert.deepEqual(brief.outOfScope, ['路由器刷机', 'BGP 路由表配置']);
  assert.deepEqual(brief.spokenTerms, ['门牌号', '户口本']);
  assert.equal(brief.analogyMap.length, 1);
  assert.deepEqual(brief.dials, { clock: 'reads', continuity: 'one-shape', register: 'handmade', textPolicy: 'in-world' });

  const reNormalized = normalizeBrief({ ...brief, facts: [{ claim: 'x', source: 'https://example.com' }] });
  assert.equal(reNormalized.thesis, brief.thesis);
  assert.deepEqual(reNormalized.dials, brief.dials);

  const script = normalizeScript({
    blocks: [{
      id: 'b0',
      role: 'hook',
      question: '为什么会触发验证？',
      visualAnchor: '写字楼 server block 亮起红灯',
      breathAfterMs: 700,
      designedHolds: [{ startMs: 1200, endMs: 4200, reason: 'Viewer reads comparison' }],
      text: '[cue:a] 先看门牌号，再看户口本。',
    }],
  });
  assert.equal(script.blocks[0].role, 'hook');
  assert.equal(script.blocks[0].breathAfterMs, 700);
  assert.equal(script.blocks[0].designedHolds.length, 1);
  assert.deepEqual(normalizeFilmDials({ clock: 'invalid', continuity: 'journey' }), {
    clock: 'voice', continuity: 'journey', register: 'editorial', textPolicy: 'in-world',
  });
});

test('script governance blocks mustAvoid/outOfScope violations, missing spokenTerms, and dynamic jargon while emitting advisories', () => {
  const govFail = auditScriptGovernance({
    brief: {
      topic: '普通人如何挑选网络出口',
      audience: 'general-public',
      durationTargetSec: 12,
      thesis: '分清机房与家宽即可避坑。',
      outOfScope: ['路由器刷机'],
      mustAvoid: ['科学上网教程'],
      spokenTerms: ['户口本'],
      mustInclude: ['门牌号'],
    },
    script: {
      blocks: [
        {
          id: 'b0',
          role: 'hook',
          text: '[cue:c0] 大家好，今天我们来聊路由器刷机与 CORS 和 BGP 参数。',
        },
        {
          id: 'b1',
          text: '[cue:c1] 综上所述，这是一个超过二十二个字的非常冗长而且极其难以一口气读完的书面语长难句陈述。',
        },
      ],
    },
  });

  assert.equal(govFail.ok, false);
  assert.ok(govFail.errors.some((e) => e.includes('路由器刷机')));
  assert.ok(govFail.errors.some((e) => e.includes('大家好')));
  assert.ok(govFail.errors.some((e) => e.includes('spokenTerm') && e.includes('户口本')));
  assert.ok(govFail.errors.some((e) => e.includes('mustInclude') && e.includes('门牌号')));
  assert.ok(govFail.warnings.some((w) => w.includes('综上所述')));
  assert.ok(govFail.warnings.some((w) => w.includes('CORS') && w.includes('BGP')));
  assert.ok(govFail.warnings.some((w) => w.includes('spoken chars')));

  const dyn = scanDynamicJargon('Check https://example.com/CORS for ASN and CIDR ranges', {
    explainedTerms: new Set(['asn']),
    spokenTerms: new Set(),
  });
  assert.deepEqual(dyn, ['CIDR']);

  const jargonRes = auditBriefJargon({
    brief: { audience: 'general-public', analogyMap: [] },
    script: { blocks: [{ id: 'b0', text: '[cue:x] 看看 CIDR 和 BGP。' }] },
  });
  assert.equal(jargonRes.dynamicJargonWarnings.length, 2);
});

test('G0-G3 streamlined workflow enforces script governance, respects one-shape/reads dials and designedHold, and fixes preflightHash IPv4 drift', { skip: !hasBrowser }, async (t) => {
  const dir = workspace(t);
  const projectPath = join(dir, 'v11-g2');
  writeProject(projectPath, createProject({ projectId: 'v11-g2', title: 'V11 G2 Test', canvas: { width: 960, height: 540, fps: 30 } }));
  initProduction(projectPath, { title: 'V11 G2 Test', genreId: 'tech-explainer', mode: 'streamlined' });

  // Verify dial continuity='one-shape' + clock='reads' + designedHold pass without multi-shotSize changes or <3s beat gaps
  const planRes = await streamlinedPlan(projectPath, {
    confirmed: true,
    brief: {
      topic: '单个形状演示门牌号对比',
      genreId: 'tech-explainer',
      audience: 'general-public',
      visualMode: 'illustration',
      durationTargetSec: 8,
      keyQuestion: '如何一眼看出门牌差异？',
      outcome: '识别真实家用网络标识',
      thesis: '一个圆形从左到右停驻对比，三秒就能读出网络差异。',
      endingTakeaway: '看清门牌再接入',
      coreMetaphor: '门牌对比尺',
      outOfScope: ['硬件拆解'],
      spokenTerms: ['门牌'],
      mustInclude: ['门牌'],
      mustAvoid: ['硬件拆解'],
      purposes: ['diagram'],
      dials: { clock: 'reads', continuity: 'one-shape', register: 'editorial', textPolicy: 'in-world' },
    },
    facts: [
      { id: 'f0', claim: '门牌状态直观可辨认', covers: ['门牌'], confidence: 'medium', sources: [{ title: 'Spec', publisher: 'ClickVideo', url: 'https://example.com/spec' }] },
    ],
    blocks: [
      {
        id: 'b0',
        role: 'hook',
        question: '圆点在停顿期间代表什么？',
        visualAnchor: '红色圆点从左向右滑动并停留',
        breathAfterMs: 1200,
        designedHolds: [{ startMs: 2000, endMs: 5500, reason: 'Intentional viewer reading hold' }],
        text: '[cue:start] 先看这个门牌位置，[cue:hold] 停下来对比清楚。',
        factRefs: ['f0'],
      },
    ],
    storyboard: {
      schema: 'clickvideo.storyboard/1',
      fps: 30,
      shots: [
        {
          id: 's0',
          blockId: 'b0',
          shotSize: 'medium',
          durationMs: 8000,
          designedHolds: [{ startMs: 2000, endMs: 5500, reason: 'Reading pause' }],
          camera: [{ op: 'pushIn', at: 0, cue: 'start' }, { op: 'hold', at: 5400, cue: 'hold' }],
        },
      ],
    },
  });

  assert.equal(planRes.ok, true, JSON.stringify(planRes.issues));
  assert.equal(existsSync(join(projectPath, 'production', 'script-review.md')), true);
  const reviewMd = readFileSync(join(projectPath, 'production', 'script-review.md'), 'utf8');
  assert.ok(reviewMd.includes('门牌对比尺') && reviewMd.includes('红色圆点从左向右滑动并停留'));

  // Add code scene whose props contain an IPv4 literal (104.248.1.1) — writeProject redacts to [IP],
  // and post-write sceneFingerprint MUST still match stored preflightHash (bug fix verified end-to-end!).
  const added = await addCodeSceneChecked(projectPath, {
    source: VALID_SCENE_HTML,
    durationMs: 8000,
    props: { shotId: 's0', stops: [{ label: '节点 104.248.1.1' }] },
  });
  const saved = readProject(projectPath);
  const sc = saved.project.tracks.visual.find((s) => s.id === added.sceneId);
  assert.equal(sc.preflightHash, sceneFingerprint(sc, saved.projectDir, saved.project), 'preflightHash must survive IPv4 redaction');

  // Verify G6 passes cleanly without spurious hash mismatch
  const g6 = await submitGateArtifact(projectPath, { gate: 'G6', artifact: {}, expectedRevision: saved.project.revision });
  assert.equal(g6.ok, true, JSON.stringify(g6.issues));

  // Verify designedHold exempts the intentional 3.5s hold from static penalty!
  const audit = await auditSceneMotion(projectPath, { sceneId: sc.id });
  assert.equal(audit.ok, true, JSON.stringify(audit.issues));
  assert.ok(audit.metrics.maxStagnantMs < 4000, `Expected maxStagnantMs < 4000 under designedHold, got ${audit.metrics.maxStagnantMs}`);
});
