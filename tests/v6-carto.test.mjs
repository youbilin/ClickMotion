import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createProjection, createRoute, loadGeoPack } from '../packages/scene-runtime/kit/carto.js';
import { buildGeoPack, clipLine } from '../scripts/geo/build-geo-pack.mjs';
import { createProject } from '../packages/core/model.js';
import { writeProject } from '../packages/engine/workspace.mjs';
import { inventory } from '../packages/engine/project-assets.mjs';
import { addCodeSceneChecked } from '../packages/engine/scenes.mjs';
import { chromiumPath } from '../packages/engine/browser.mjs';

const sampleRivers = {
  type: 'FeatureCollection',
  features: [
    {
      type: 'Feature',
      properties: { name: 'North Stream', scalerank: 4 },
      geometry: { type: 'LineString', coordinates: [[100.5, 26.2], [103.0, 27.1], [106.2, 28.4], [110.5, 29.0]] },
    },
    {
      type: 'Feature',
      properties: { name: 'South Fork', scalerank: 6 },
      geometry: { type: 'MultiLineString', coordinates: [[[102.2, 25.0], [104.5, 26.8], [107.8, 27.6]]] },
    },
  ],
};

const sampleTerrain = {
  type: 'FeatureCollection',
  features: [
    {
      type: 'Feature',
      properties: { name: 'Highland Basin', elevation: 1200 },
      geometry: { type: 'Polygon', coordinates: [[[102.0, 25.5], [108.5, 25.5], [108.5, 29.5], [102.0, 29.5], [102.0, 25.5]]] },
    },
  ],
};

test('on-demand geo pack builder clips lines & polygons, writes integrity hashes, and projections round-trip', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'cv-geo-build-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const bbox = [101.5, 24.5, 109.5, 30.5];

  assert.deepEqual(clipLine([[-1, 1], [4, 1], [4, 2], [-1, 2]], [0, 0, 3, 3]), [[[0, 1], [3, 1]], [[3, 2], [0, 2]]]);

  const packDir = join(dir, 'assets/geo/sample-basin');
  const r1 = buildGeoPack(Buffer.from(JSON.stringify(sampleRivers)), packDir, {
    id: 'sample-basin',
    bbox,
    layerName: 'rivers',
    source: 'synthetic-test',
    license: 'CC0-1.0',
  });
  const r2 = buildGeoPack(Buffer.from(JSON.stringify(sampleTerrain)), packDir, {
    id: 'sample-basin',
    bbox,
    layerName: 'terrain',
    source: 'synthetic-test',
    license: 'CC0-1.0',
  });
  assert.equal(r1.count, 2);
  assert.equal(r2.count, 1);

  const pack = JSON.parse(readFileSync(join(packDir, 'pack.json'), 'utf8'));
  const riversRaw = readFileSync(join(packDir, 'rivers.geojson'));
  const terrainRaw = readFileSync(join(packDir, 'terrain.geojson'));
  assert.equal(createHash('sha256').update(riversRaw).digest('hex'), pack.layers.rivers.sha256);
  assert.equal(createHash('sha256').update(terrainRaw).digest('hex'), pack.layers.terrain.sha256);

  // LCC regional projection round-trip accuracy
  const lcc = createProjection(pack);
  for (const f of JSON.parse(riversRaw).features) {
    for (const line of f.geometry.coordinates) {
      for (const p of line) {
        const screen = lcc.toWorld(p), q = lcc.toLonLat(screen);
        assert.ok(screen.every((v, i) => v >= -1e-6 && v <= pack.worldSize[i] + 1e-6));
        assert.ok(Math.hypot(p[0] - q[0], p[1] - q[1]) < 1e-9);
      }
    }
  }

  // Equirectangular fallback projection round-trip accuracy (equatorial / global)
  const eq = createProjection({ bbox: [-20, -15, 25, 20], projection: { kind: 'equirectangular' }, worldSize: [1920, 1080] });
  const eqPt = [12.34, -5.67];
  const eqBack = eq.toLonLat(eq.toWorld(eqPt));
  assert.ok(Math.hypot(eqPt[0] - eqBack[0], eqPt[1] - eqBack[1]) < 1e-9);

  // Inline FeatureCollection loading & missing pack rejection
  const inlinePack = await loadGeoPack(sampleRivers, { layerName: 'rivers' });
  assert.equal(inlinePack.layerData.rivers.features.length, 2);
  await assert.rejects(loadGeoPack('missing-pack'), /context|Unknown/i);
});

test('route length, duplicate points, clamping and arbitrary seek order', () => {
  const resolve = id => ({ a: [0, 0], b: [1, 0], c: [10, 0] })[id];
  const route = createRoute({ waypoints: ['a', 'b', 'b', 'c'], resolve });
  assert.deepEqual(route.pointAt(2), [10, 0]);
  assert.deepEqual(route.pointAt(-1), [0, 0]);
  assert.deepEqual(route.pointAt(0.5), [5, 0]);
  assert.throws(() => createRoute({ waypoints: ['a', 'a'], resolve }), /distinct/);
});

let browser = false;
try { browser = Boolean(chromiumPath()); } catch {}
test('sandbox loads project-local on-demand geo pack and reverse-seeks a moving route', { skip: !browser }, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'cv-carto-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeProject(dir, createProject({ title: 'Carto On-Demand' }));
  const packDir = join(dir, 'assets/geo/sample-basin');
  const bbox = [101.5, 24.5, 109.5, 30.5];
  buildGeoPack(Buffer.from(JSON.stringify(sampleRivers)), packDir, { id: 'sample-basin', bbox, layerName: 'rivers' });
  buildGeoPack(Buffer.from(JSON.stringify(sampleTerrain)), packDir, { id: 'sample-basin', bbox, layerName: 'terrain' });

  // Asset inventory tracks project geo files under kind === 'geo'
  const inv = inventory(dir, { kind: 'geo' });
  assert.ok(inv.items.some(item => item.src === 'assets/geo/sample-basin/rivers.geojson' && item.kind === 'geo'));
  assert.ok(inv.items.some(item => item.src === 'assets/geo/sample-basin/pack.json' && item.kind === 'geo'));

  const source = `<canvas width=960 height=540></canvas><script type=module>
    import { loadGeoPack, createCartoStage } from 'cv/carto';
    import { createCamera2D } from 'cv/camera2d';
    import { createLabels } from 'cv/labels';
    let stage, camera, labels;
    window.__CLICKVIDEO_SCENE__ = {
      async init(_props, ctx){
        const pack = await loadGeoPack('sample-basin', { context: ctx });
        stage = createCartoStage(document.querySelector('canvas'), { pack });
        stage.rivers({ emphasize: ['North Stream'] });
        stage.addRoute({ id: 'demo', durationMs: 2000, width: 24, waypoints: [{ via: [103, 26] }, { via: [108, 29] }] });
        camera = createCamera2D({ viewport: [960, 540], world: stage.worldSize, resolve: stage.resolveTarget,
          keyframes: [{ op: 'follow', target: 'demo.head', zoom: 0.48, lagMs: 140 }] });
        labels = createLabels(document.querySelector('canvas').getContext('2d'));
        labels.add({ id: 'start', text: 'Start', anchor: stage.resolveTarget('demo.head', 0) });
      },
      seek(t){ const view = camera.at(t); stage.render(view, t); labels.layout(view); labels.draw(); }, destroy(){}
    };</script>`;
  const result = await addCodeSceneChecked(dir, { source, durationMs: 2000 });
  assert.ok(!result.images[0].bytes.equals(result.images[2].bytes));
});
