import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createProject } from '../packages/core/model.js';
import { ensureWorkspace, writeProject } from '../packages/engine/workspace.mjs';
import { addCodeSceneChecked } from '../packages/engine/scenes.mjs';
import { chromiumPath } from '../packages/engine/browser.mjs';

let hasBrowser = false;
try { hasBrowser = Boolean(chromiumPath()); } catch {}

function tempDir(t, prefix = 'cv-craft-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('cv/craft-3d procedural PBR textures, chamfered extrude, lathe, seams, instanced micro-detail, contact shadow, and studio framing render deterministically', { skip: !hasBrowser }, async (t) => {
  const dir = tempDir(t, 'cv-craft3d-');
  ensureWorkspace(dir);
  writeProject(dir, createProject({ projectId: 'craft-3d', canvas: { width: 960, height: 540, fps: 30 } }));

  const source = `<!doctype html><html><body style="margin:0;overflow:hidden;background:#0C111C;">
    <div id="root" style="width:100vw;height:100vh;"></div>
    <script type="module">
      import * as THREE from 'three';
      import {
        createCinemaStage3D, createCraftMaterial, createBeveledBlock, createChamferedExtrude,
        createLatheSolid, createStructuralSeams, createInstancedGrid, createContactShadow,
        enableShadows, LENS_FOV,
      } from 'cv/kit';

      let stage, assembly, dial;
      window.__CLICKVIDEO_SCENE__ = {
        init(_props, ctx) {
          stage = createCinemaStage3D(document.getElementById('root'), ctx, {
            theme: 'studio-dark',
            envStyle: 'softbox',
            lens: 'normal50',
            bloom: true,
            shadows: true,
          });
          if (Math.abs(stage.camera.fov - LENS_FOV.normal50) > 0.1) throw new Error('Lens preset not applied');

          assembly = new THREE.Group();
          const darkMetal = createCraftMaterial('anodized-dark', { repeat: [2, 2] });
          const alu = createCraftMaterial('brushed-aluminum');
          const panelMat = createCraftMaterial('architectural-panel', { repeat: [2, 2] });
          const knurl = createCraftMaterial('precision-knurl');
          const accent = createCraftMaterial('accent-emissive', { color: '#38BDF8', emissive: '#38BDF8', emissiveIntensity: 1.4 });

          // Tier 1: Primary chamfered architectural housing
          const baseGeom = createBeveledBlock(3.2, 0.55, 2.2, { radius: 0.08 });
          const baseMesh = new THREE.Mesh(baseGeom, panelMat);
          baseMesh.position.y = 0.275;
          assembly.add(baseMesh);
          const seams = createStructuralSeams(baseGeom, { color: '#94A3B8', opacity: 0.26 });
          seams.position.copy(baseMesh.position);
          assembly.add(seams);

          // Tier 2: Extruded sub-chassis & precision turned rotor
          const finGeom = createChamferedExtrude([[-1.1, 0], [1.1, 0], [0.85, 0.85], [-0.85, 0.85]], { depth: 1.4, bevelThickness: 0.04, bevelSize: 0.035 });
          const finMesh = new THREE.Mesh(finGeom, darkMetal);
          finMesh.position.set(0, 0.55, -0.1);
          assembly.add(finMesh);

          const latheGeom = createLatheSolid([[0.0, 0], [0.52, 0], [0.56, 0.08], [0.46, 0.42], [0.34, 0.48], [0.0, 0.48]], { segments: 40 });
          dial = new THREE.Mesh(latheGeom, knurl);
          dial.position.set(0, 1.4, -0.1);
          assembly.add(dial);

          const collar = new THREE.Mesh(new THREE.TorusGeometry(0.49, 0.025, 12, 48), accent);
          collar.rotation.x = Math.PI / 2;
          collar.position.set(0, 1.44, -0.1);
          assembly.add(collar);

          // Tier 3: Instanced fasteners along perimeter
          const boltGeom = new THREE.CylinderGeometry(0.04, 0.04, 0.06, 12);
          const bolts = createInstancedGrid(boltGeom, alu, [
            { pos: [-1.35, 0.56, 0.85] }, { pos: [1.35, 0.56, 0.85] },
            { pos: [-1.35, 0.56, -0.85] }, { pos: [1.35, 0.56, -0.85] },
          ]);
          assembly.add(bolts);

          enableShadows(assembly);
          stage.scene.add(assembly);
          stage.scene.add(createContactShadow({ width: 4.8, depth: 3.6, opacity: 0.52 }));
          stage.frame(assembly, { fill: 0.62, azimuthDeg: 30, elevationDeg: 22 });
        },
        seek(_t, state) {
          const p = state.progress;
          assembly.rotation.y = -0.35 + p * 0.9;
          dial.rotation.y = p * Math.PI * 2;
          stage.render();
        },
        destroy() { stage?.dispose(); },
      };
    </script>
  </body></html>`;

  const result = await addCodeSceneChecked(dir, { source, durationMs: 2400, previewWidth: 640, previewHeight: 360 });
  assert.equal(result.images.length, 3);
  assert.ok(!result.images[0].bytes.equals(result.images[2].bytes), '3D craft assembly must visibly animate across frames');
});

test('Canvas2D craft primitives (contact shadow, textured fill, bevel stroke, technical callout, scale ruler) render deterministically', { skip: !hasBrowser }, async (t) => {
  const dir = tempDir(t, 'cv-craft2d-');
  ensureWorkspace(dir);
  writeProject(dir, createProject({ projectId: 'craft-2d', canvas: { width: 960, height: 540, fps: 30 } }));

  const source = `<!doctype html><html><body style="margin:0;overflow:hidden;background:#0F172A;">
    <canvas id="c" width="960" height="540" style="width:100vw;height:100vh;display:block;"></canvas>
    <script type="module">
      import {
        drawSurfacePanel, drawContactShadow, drawTexturedFill, drawBevelStroke,
        drawTechnicalCallout, drawScaleRuler, drawFilmFinish,
      } from 'cv/kit';

      let ctx;
      window.__CLICKVIDEO_SCENE__ = {
        init() { ctx = document.getElementById('c').getContext('2d'); },
        seek(_t, state) {
          const W = 960, H = 540, p = state.progress;
          ctx.fillStyle = '#0B1120';
          ctx.fillRect(0, 0, W, H);
          drawTexturedFill(ctx, g => g.rect(0, 0, W, H), { kind: 'drafting-grid', lineColor: 'rgba(148,163,184,0.08)', spacing: 24 });

          const bx = 260 + p * 120;
          const by = 220;
          drawContactShadow(ctx, bx + 110, by + 132, 130, 26, { opacity: 0.42 });
          drawSurfacePanel(ctx, bx, by, 220, 120, 18, { dark: true, accentRim: 'rgba(56,189,248,0.45)' });
          drawTexturedFill(ctx, g => g.roundRect(bx + 12, by + 12, 196, 96, 10), { kind: 'fine-hatch', lineColor: 'rgba(56,189,248,0.14)', spacing: 10 });
          drawBevelStroke(ctx, g => g.roundRect(bx + 12, by + 12, 196, 96, 10), { width: 1.4 });
          drawTechnicalCallout(ctx, [bx + 204, by + 36], [bx + 290, by - 26], { title: 'CALIBRATED CORE', sub: '0.02mm TOLERANCE', accent: '#38BDF8', dark: true, fontPx: 18 });
          drawScaleRuler(ctx, 140, 440, 680, { ticks: 20, majorEvery: 5, labelFn: (i) => String(i * 5) });
          drawFilmFinish(ctx, W, H, { dark: true });
        },
        destroy() {},
      };
    </script>
  </body></html>`;

  const result = await addCodeSceneChecked(dir, { source, durationMs: 2000, previewWidth: 640, previewHeight: 360 });
  assert.equal(result.images.length, 3);
  assert.ok(!result.images[0].bytes.equals(result.images[2].bytes), 'Canvas2D craft scene must visibly animate across frames');
});
