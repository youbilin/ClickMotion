import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { compileCodeSteps } from '../apps/motion-engine/src/render/compile-code.mjs';
import { CdpBeginFrameDriver, launchFrameBrowser, PlaywrightSeekDriver } from '../apps/motion-engine/src/render/frame-driver.mjs';
import { auditGeometry } from '../apps/motion-engine/src/render/geometry-audit.mjs';
import { composeTimeline } from '../apps/motion-engine/src/render/master-renderer.mjs';
import { planSegments } from '../apps/motion-engine/src/render/segment-cache.mjs';
import { startStageHost } from '../apps/motion-engine/src/render/stage-host.mjs';

const motion = createRequire(new URL('../apps/motion-engine/package.json', import.meta.url));
const { createCanvas, loadImage } = motion('@napi-rs/canvas');

function scene(id, x, radius, zoom) {
  return { id, primitive: 'continuous-canvas', durationMs: 1200, props: {
    nodes: [{ id, label: 'X', x, y: 0, radius, accent: true, sharedId: 'target' }],
    cameraKeyframes: [{ atMs: 0, x: 0, y: 0, zoom }],
  } };
}

function fixture() {
  const from = scene('a', -280, 40, 1);
  const to = scene('b', 200, 60, 1.4);
  to.carryOver = { fromSegmentId: 'a', mechanism: 'zoom-dive', anchor: 'X', transitionMs: 800 };
  return composeTimeline({ script: { segments: [from, to] }, resolution: '720p' }).timeline;
}

async function openStage(t, timeline, mode = 'seek') {
  const host = await startStageHost();
  t.after(() => host.close());
  const browser = await launchFrameBrowser(mode);
  t.after(() => browser.close());
  const driver = mode === 'cdp' ? new CdpBeginFrameDriver(browser) : new PlaywrightSeekDriver(browser);
  const viewport = { width: timeline.width, height: timeline.height };
  const init = () => driver.init(host.stageUrl, timeline, viewport);
  await init();
  const errors = [];
  driver.page.on('pageerror', (err) => errors.push(err.message));
  t.after(() => assert.deepEqual(errors, []));
  const frame = (ms) => driver.captureFrameAt(ms, { format: 'png' });
  return { page: driver.page, frame, init };
}

function inspect() {
  const item = document.querySelector('.cm-shared-overlay [data-shared-id]');
  const slots = [...document.querySelectorAll('.cm-segment-slot')];
  return {
    rect: item?.getBoundingClientRect().toJSON() ?? null,
    layers: item && [...item.children].map((el) => [el.tagName, +el.style.opacity]),
    filters: slots.map((slot) => slot.style.filter),
    hidden: document.querySelectorAll('.cm-segment-slot [data-shared-id][style*="visibility: hidden"]').length,
  };
}

test('shared SVG geometry, foreground pixels and depth are deterministic across seeks and cuts', async (t) => {
  const timeline = fixture();
  const { page, frame, init } = await openStage(t, timeline);
  const png = await frame(1600);
  const mid = await page.evaluate(inspect);
  assert.deepEqual(mid.layers, [['svg', 0.5], ['svg', 0.5]]);
  assert.deepEqual(mid.filters, ['blur(3px)', 'blur(3px)']);
  assert.equal(mid.hidden, 2);
  // 40px and 84px screen radii at x=360 and x=920, both centered at 0.41H.
  assert.ok(Math.abs(mid.rect.x - 578) < 0.1 && Math.abs(mid.rect.y - 233.2) < 0.1);
  assert.ok(Math.abs(mid.rect.width - 124) < 0.1 && Math.abs(mid.rect.height - 124) < 0.1);
  const ctx = createCanvas(1280, 720).getContext('2d');
  ctx.drawImage(await loadImage(png), 0, 0);
  const brightness = (x) => Math.max(...ctx.getImageData(x - 8, 285, 16, 20).data.filter((_, i) => i % 4 === 0));
  assert.ok(brightness(640) > 160, 'interpolated label visible');
  assert.ok(brightness(360) < 80 && brightness(920) < 80, 'no ghosts at endpoints');
  await frame(1200);
  assert.equal((await page.evaluate(inspect)).rect.x, 320);
  await frame(2000);
  assert.deepEqual(await page.evaluate(inspect), { rect: null, layers: null, filters: ['', ''], hidden: 0 });
  await frame(800);
  assert.ok(png.equals(await frame(1600)), 'revisiting the same virtual instant must give the same pixels');
  const to = timeline.segments[1];
  for (const change of [() => { to.carryOver.mechanism = 'hard-contrast-cut'; },
    () => { to.carryOver.mechanism = 'camera-pan'; to.carryOver.transitionMs = 0; },
    () => { to.carryOver.transitionMs = 800; to.props.nodes[0].appearAtMs = 100; },
    () => { to.props.nodes[0].appearAtMs = 0; to.props.nodes.push({ ...to.props.nodes[0], id: 'duplicate' }); }]) {
    change();
    await init();
    await frame(1600);
    assert.equal((await page.evaluate(inspect)).layers, null);
  }
});

test('CDP renders a compiled code token into a statement from the two-shot cache slice', async (t) => {
  const code = { id: 'code', primitive: 'code-magic-move', durationMs: 1200,
    props: { code: 'const bytes = encode(frame);', sharedTokens: { encode: 'encoder' } } };
  const title = { id: 'title', primitive: 'editorial-statement', durationMs: 1200,
    props: { sharedId: 'encoder', statement: 'encode' }, carryOver: { mechanism: 'token-morph' } };
  const graph = scene('prior', 0, 80, 1);
  Object.assign(graph.props.nodes[0], { label: 'encode', sharedId: 'encoder' });
  code.carryOver = { mechanism: 'token-morph' };
  const { timeline } = composeTimeline({ script: { segments: [graph, code, title] }, resolution: '720p' });
  timeline.filmGrain = 0.025;
  await compileCodeSteps(timeline);
  const { page, frame, init } = await openStage(t, timeline, 'cdp');
  await frame(1290);
  assert.equal((await page.evaluate(inspect)).layers[0][0], 'svg');
  await frame(1380);
  const label = await page.evaluate(inspect);
  assert.deepEqual(label.layers, [['SPAN', 1]]);
  assert.ok(label.rect.height < 40, 'the 160px node ring must not stretch the code token');
  assert.equal(await page.evaluate(() => document.querySelector('.cm-shared-overlay').textContent), 'encode');
  const png = await frame(2580);
  const mid = await page.evaluate(inspect);
  assert.equal(mid.hidden, 2);
  assert.deepEqual(mid.layers.map(([tag]) => tag), ['DIV']);
  assert.ok(mid.rect.width > 60 && mid.rect.height > 36);
  timeline.segments.shift();
  await init();
  assert.ok(png.equals(await frame(2580)));
  await frame(3000);
  assert.equal((await page.evaluate(inspect)).hidden, 0);
});

test('a moving label may enter its own node without triggering a false overlap', async () => {
  const graph = scene('graph', 0, 110, 1);
  graph.carryOver = { mechanism: 'token-morph' };
  const title = { id: 'title', primitive: 'editorial-statement', durationMs: 1200,
    props: { sharedId: 'target', statement: 'X' } };
  const { timeline } = composeTimeline({ script: { segments: [title, graph] }, resolution: '720p' });
  const { geometryAudit } = await auditGeometry(timeline, null, { generateContactSheet: false });
  assert.deepEqual(geometryAudit.errors, []);
});

test('audit samples the actual transition peak and cache dependencies stop at cuts', async () => {
  const timeline = fixture();
  const to = timeline.segments[1];
  const second = { ...to.props.nodes[0], id: 'other', sharedId: 'opposite', x: -200 };
  to.props.nodes.push(second);
  timeline.segments[0].props.nodes.push({ ...second, x: 280 });
  const { geometryAudit } = await auditGeometry(timeline, null, { generateContactSheet: false });
  assert.ok(geometryAudit.errors.some((e) => e.rule === 'OVERLAP' && e.atMs === 1600 && e.elementId === 'shared:target'));
  const keys = async () => (await planSegments(timeline, '.', {})).map(({ file }) => file);
  const before = await keys();
  timeline.segments[0].props.nodes[0].sharedId = 'different';
  const after = await keys();
  assert.ok(after.every((key, i) => key !== before[i]));
  to.carryOver.transitionMs = 0;
  const cut = await keys();
  timeline.segments[0].props.nodes[0].sharedId = 'target';
  assert.equal((await keys())[1], cut[1]);
});
