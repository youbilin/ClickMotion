import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { handleToolCall } from '../mcp/server.mjs';
import { initProduction, gateStatus, approveGate, submitGateArtifact, updateCreativeDecision, auditProduction } from '../packages/engine/production.mjs';
import { planStoryBrief } from '../packages/engine/story-brief.mjs';
import { setScriptBlocks } from '../packages/engine/editing.mjs';
import { createProject } from '../packages/core/model.js';
import { writeProject, readProject } from '../packages/engine/workspace.mjs';
import { addCodeScene } from '../packages/engine/scenes.mjs';
import { chromiumPath } from '../packages/engine/browser.mjs';
import { auditSceneMotion } from '../packages/engine/render/stage-composer.mjs';
import { sceneReadings, requiredMetrics, checkReport, createQaReport } from '../packages/engine/production-qa.mjs';
import { narrativeIssues } from '../packages/engine/creative.mjs';

const mcp = async (name, args) => JSON.parse((await handleToolCall(name, args)).content[0].text);
const direction = { id: 'intro', topic: 'Demo', keyQuestion: 'How does it work?', audience: 'general-public' };
const brief = { ...direction, durationTargetSec: 3, visualMode: 'illustration' };
const duration = { id: 'short', durationTargetSec: 3 };
const style = { id: 'warm', subStyle: 'warm-studio' };
const beat = (id, blockIds, minMs, maxMs) => ({ id, blockIds, minMs, maxMs, factRefs: ['f.demo'] });
const content = { id: 'plan', beats: [beat('subject',['b0','b1'],1800,2400), beat('context',['b2'],600,1200)] };
const choose = (dir, kind, candidate, options = {}) => updateCreativeDecision(dir, { expectedRevision: gateStatus(dir).revision,
  action: 'select', kind, candidates: [candidate], selectedId: candidate.id, note: 'test choice', confirmed: true, ...options });
const approve = (dir, gate) => approveGate(dir, { expectedRevision: gateStatus(dir).revision, gate, confirmed: true, note: 'test approval' });
function workspace(t) {
  const dir = mkdtempSync(join(tmpdir(), 'cv-v8-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('creative opt-in, separate decisions, preview parity, retry, conflict, persistence and withdrawal', async t => {
  const dir = workspace(t);
  const init = await mcp('init_production', { projectPath: dir, creative: 'creative/1', genreId: 'product-demo' });
  const request = { projectPath: dir, kind: 'duration', action: 'propose', candidates: [duration], note: 'suggested' };
  const proposed = await mcp('update_creative_decision', { ...request, expectedRevision: init.revision });
  assert.equal(proposed.creative.decisions.duration.status,'proposed');
  assert.throws(() => choose(dir,'duration',duration,{ confirmed: false }), /confirmation/);
  const chosen = choose(dir,'duration',duration);
  assert.equal(choose(dir,'duration',duration).revision, chosen.revision);
  assert.throws(() => choose(dir,'duration',duration,{ expectedRevision: init.revision }), /changed/);
  assert.deepEqual(chosen.next.pending, ['direction']);
  assert.throws(() => choose(dir,'duration',duration,{ action: 'propose', confirmed: false }), /Withdraw/);
  const preview = planStoryBrief(dir, { ...brief, previewOnly: true });
  assert.match(preview.issues.join(), /direction/);
  assert.deepEqual(gateStatus(dir),chosen);
  assert.equal((await submitGateArtifact(dir,{ gate: 'G0', artifact: brief })).ok,false);
  assert.throws(() => choose(dir,'content',content), /duration and direction/);
  choose(dir,'direction',direction);
  assert.equal((await submitGateArtifact(dir,{ gate: 'G0', artifact: { ...brief, durationTargetSec: 9 } })).ok,false);
  assert.equal((await submitGateArtifact(dir,{ gate: 'G0', artifact: brief })).gates.G0.status,'machine-passed');
  approve(dir,'G0');
  choose(dir,'content',content);
  const withdrawn = choose(dir,'direction',direction,{ action: 'withdraw' });
  assert.equal(withdrawn.gates.G0.status,'stale');
  assert.equal(withdrawn.creative.decisions.content.status,'stale');
  assert.equal(withdrawn.creative.decisions.duration.status,'selected');
  assert.deepEqual((await mcp('gate_status',{ projectPath: dir })).creative, withdrawn.creative);
  await assert.rejects(auditProduction(dir),/GATE_BLOCKED/);
  const file = join(dir,'production/gates.json');
  writeFileSync(file,readFileSync(file,'utf8').replace('creative/1','creative/2'));
  assert.throws(() => gateStatus(dir), /mismatch/);
});

test('creative policy is opt-in only for new workspaces', t => {
  const dir = workspace(t);
  assert.throws(() => initProduction(dir,{ creative: 'creative/9' }),/schema/);
  writeProject(dir,createProject());
  assert.throws(() => initProduction(dir,{ creative: 'creative/1' }),/new project/);
  initProduction(dir);
  assert.throws(() => initProduction(dir,{ creative: 'creative/1' }),/already/);
  assert.throws(() => choose(dir,'duration',duration),/creative/);
  assert.equal(gateStatus(dir).creative,undefined);
});

test('creative G2 and G3 enforce bindings and timing on both planner and direct submissions', async t => {
  const dir = workspace(t);
  initProduction(dir,{ mode: 'draft', creative: 'creative/1' });
  choose(dir,'duration',duration);
  choose(dir,'direction',direction);
  choose(dir,'style',style);
  const submit = (gate,artifact) => submitGateArtifact(dir,{ gate, artifact });
  assert.ok((await submit('G0',{ ...brief, subStyle: style.subStyle })).ok);
  approve(dir,'G0');
  const fact = { id: 'f.demo', claim: 'A demo', confidence: 'medium', sources: [{ title: 'Demo', publisher: 'Example', url: 'https://example.test' }] };
  assert.ok((await submit('G1',{ facts: [fact] })).ok);
  const blocks = ['b0','b1','b2'].map(id => ({ id, text: '[cue:start] A demo.', factRefs: ['f.demo'] }));
  setScriptBlocks(dir,{ blocks });
  assert.match((await submit('G2')).issues.join(),/content/);
  const invalid = structuredClone(content);
  invalid.beats[0].factRefs = ['missing'];
  choose(dir,'content',invalid);
  assert.match((await submit('G2')).issues.join(),/uncovered fact/);
  choose(dir,'content',content);
  assert.ok((await submit('G2')).ok);
  approve(dir,'G2');
  const plan = await mcp('plan_production',{ projectPath: dir });
  assert.deepEqual(plan.storyboard.shots.map(s => s.beatId),['subject','subject','context']);
  const invalidBoard = structuredClone(plan.storyboard);
  invalidBoard.shots[0].durationMs = 200;
  invalidBoard.shots[2].durationMs = 1800;
  invalidBoard.shots[1].beatId = 'context';
  const review = await mcp('plan_production',{ projectPath: dir, storyboard: invalidBoard });
  const direct = await submit('G3',invalidBoard);
  for (const issues of [review.review.issues, direct.issues]) {
    assert.match(issues.join(), /s1 .*wrong beatId/);
    assert.match(issues.join(), /subject: 1200ms.*s2 \[1200-3000ms\]/);
  }
  assert.ok((await submit('G3',plan.storyboard)).ok);
  assert.equal(approve(dir,'G3').next.gate,'G6');
  const revised = structuredClone(content);
  revised.beats[0].minMs = 2200;
  const status = choose(dir,'content',revised);
  assert.deepEqual(status.creative.rewriteBlockIds,['b0','b1']);
  assert.equal(status.creative.decisions.style.selectedId,'warm');
  assert.equal(status.next.gate,'G2');
  assert.equal(status.gates.G3.status,'stale');
});

test('180s plan identifies the 160 seconds outside the subject by shot and time range', t => {
  const dir = workspace(t);
  initProduction(dir,{ creative: 'creative/1' });
  choose(dir,'duration',{ id: 'long', durationTargetSec: 180 });
  choose(dir,'direction',direction);
  const { creative } = choose(dir,'content',{ id: 'long', beats: [beat('subject',['a'],120000,160000),beat('other',['b'],20000,60000)] });
  const project = { script: { blocks: ['a','b'].map(id => ({ id, factRefs: ['f.demo'] })) } };
  const shots = [{ id: 'main', beatId: 'subject', blockId: 'a', durationMs: 20000 },{ id: 'aside', beatId: 'other', blockId: 'b', durationMs: 160000 }];
  assert.match(narrativeIssues(creative,project,{ shots }).join(), /subject: 20000ms.*aside \[20000-180000ms\]/);
});

test('comparable directions separate submitted evidence from assumptions and permissions', async () => {
  const requirements = { topic: 'Pricing', audience: 'engineer', mustInclude: ['cost'], outcome: 'Check entitlement', captureGoals: ['result'] };
  const research = [{ claim: 'Account required', source: 'supplied manual' }];
  const plan = await mcp('plan_production',{ request: 'Desktop pricing demo', requirements, research, interpretation: { scope: 'window' } });
  assert.deepEqual(plan.questions,[]);
  assert.equal(plan.directions.length,2);
  assert.notEqual(plan.directions[0].focus,plan.directions[1].focus);
  assert.ok(plan.directions.every(d => d.audience === 'engineer' && d.benefit && d.limitation && d.gaps.length && d.evidence[0].source));
  assert.ok(plan.unverified.length);
  assert.equal(plan.stages.recording,'permission-required');
  assert.equal(plan.stages.result,'unverified');
  const pricing = await mcp('plan_production',{ request: '介绍某网站的永久免费方案' });
  assert.match(pricing.explicit.request, /免费/);
  assert.doesNotMatch(JSON.stringify(pricing.directions), /永久免费/);
});

const audio = { sampleCount: 100, measurement: { integratedLufs: 'ffmpeg-loudnorm', truePeakDbtp: 'ffmpeg-loudnorm' },
  integratedLufs: -14, truePeakDbtp: -1, nanSamples: 0, clippedSamples: 0 };
function qaWorkspace(t) {
  const projectDir = workspace(t);
  initProduction(projectDir);
  const info = readProject(projectDir);
  info.project.tracks.visual = [{ id: 's', type: 'code-scene', durationMs: 6000 }];
  return info;
}

test('QA checks measured values against evidence, time bounds, thresholds, provenance and build', t => {
  const info = qaWorkspace(t);
  const readings = requiredMetrics.slice(0,13).map((id,i) => ({ id, sceneId: 's', value: [0,0,0,24,5,5,5,0.1,0.2,0.1,500,0,0][i], timeMs: 100 }));
  const make = (a = audio) => createQaReport(info,'build',[{ readings }],a);
  const report = make();
  const check = (r, hash='build') => checkReport(r, hash, info.project, info.projectDir);
  assert.deepEqual(check(report),[]);
  assert.ok(check(report,'new-build').length);
  for (const edit of [r => r.metrics.pop(), r => r.metrics.push(r.metrics[0]), r => r.metrics[0].value = 1,
    r => r.metrics[0].threshold = [0,2], r => r.metrics[0].timeMs = -1, r => r.metrics[0].source = 'external',
    r => delete r.metrics[0].evidence, r => r.metrics[0].evidence.file = '../bad.json']) {
    const invalid = structuredClone(report);
    edit(invalid);
    assert.ok(check(invalid).length);
  }
  assert.equal(make({ ...audio, measurement: { integratedLufs: 'estimated-rms', truePeakDbtp: 'estimated-sample-peak' } }).summary.blockers,2);
  assert.equal(make({ ...audio, clippedSamples: 2, truePeakDbtp: 0, integratedLufs: -30 }).summary.blockers,3);
  assert.equal(make({ ...audio, sampleCount: 0 }).summary.blockers,3);
  readings[0].timeMs = 6001;
  assert.equal(make().metrics[0].source,'missing');
});

test('QA supplementation respects output cuts, complete scene coverage and measured failures', t => {
  const info = qaWorkspace(t), { project, projectDir } = info;
  project.tracks.visual.push({ id: 'next', type: 'code-scene', durationMs: 2000 });
  project.director = { timelineCuts: [{ startMs: 2000, endMs: 4000 }] };
  const id = 'M-TXT-02';
  const first = { id, sceneId: 's', timeMs: 3999, value: 0 };
  const second = { id, sceneId: 'next', timeMs: 4000, value: 0 };
  const generate = (readings, overrides = {}, engineRows = []) => {
    const data = JSON.stringify({ schema: 'clickvideo.qa.evidence/1', source: 'external', method: 'fixture',
      measuredAt: new Date().toISOString(), projectId: project.projectId, genreId: project.production.genreId,
      buildHash: 'build', readings, ...overrides });
    const external = { file: 'qa/evidence/fixture.json', sha256: 'sha256:' + createHash('sha256').update(data).digest('hex') };
    writeFileSync(join(projectDir, 'production', external.file), data);
    return createQaReport(info,'build',[{ readings: engineRows, incompleteText: true }],audio,external);
  };
  createQaReport(info,'build',[],audio);
  const report = generate([first,second]);
  assert.equal(report.metrics[1].source,'external');
  assert.equal(report.metrics.at(-1).source,'engine');
  for (const extra of [[], [{ ...second, timeMs: 3999 }], [{ ...second, timeMs: 6000 }], [second, { ...second, sceneId: 'unknown' }]]) {
    assert.equal(generate([first,...extra]).metrics[1].source,'missing');
  }
  for (const invalid of [{ measuredAt: 1 }, { measuredAt: '2026-02-30T00:00:00.000Z' }, { buildHash: 'old' }, { durationMs: 8000 }]) {
    assert.throws(() => generate([first,second],invalid), /Invalid evidence/);
  }
  const failed = generate([first,second],{},[{ ...first, value: 1 }]);
  const failure = failed.metrics[1];
  assert.equal(failure.source,'engine');
  assert.equal(failure.passed,false);
  assert.equal(failure.timeMs,3999);
  const complete = generate([first,second]);
  const altered = { ...complete, engine: failed.engine };
  const issues = checkReport(altered,'build',project,projectDir);
  assert.ok(issues.includes('Failed or inconsistent measurement: M-TXT-02'));
  writeFileSync(join(projectDir,'production',complete.external.file), '{}');
  assert.deepEqual(checkReport(complete,'build',project,projectDir), ['Evidence changed.']);
});

let hasBrowser = false;
try { hasBrowser = Boolean(chromiumPath()); } catch {}
test('real DOM probe flags intersecting text, low contrast and prolonged stillness', { skip: !hasBrowser }, async t => {
  const dir = workspace(t);
  writeProject(dir,createProject());
  const { sceneId } = addCodeScene(dir, { durationMs: 6000, source: `<body style="background:#fff;color:#eee">
    <div style="position:absolute;top:30px;font-size:40px">Overlap</div>
    <div style="position:absolute;top:30px;font-size:40px">Overlap</div>
    <script>window.__CLICKVIDEO_SCENE__={init(){},seek(){},destroy(){}}</script></body>` });
  const result = await auditSceneMotion(dir,{ sceneId, width: 640, height: 360 });
  const info = readProject(dir);
  info.project.production.genreId = 'product-demo';
  const report = createQaReport(info,'build',[sceneReadings(result)],audio);
  for (const id of ['M-TXT-02','M-PAL-01','M-MOT-02','M-MOT-03','M-MOT-07']) {
    const m = report.metrics.find(r => r.id === id);
    assert.equal(m.source,'engine',id);
    assert.equal(m.passed,false,id);
  }
});
