# ClickVideo Precision 3D Engine (`cv/stage-3d` & `cv/craft-3d`)

## 1. Studio Stage Setup (`createCinemaStage3D`)
```js
import * as THREE from 'three';
import {
  createCinemaStage3D, createCameraDirector, createCraftMaterial,
  createBeveledBlock, createChamferedExtrude, createLatheSolid,
  createStructuralSeams, createInstancedGrid, createContactShadow,
  enableShadows, LENS_FOV,
} from 'cv/kit';

const stage = createCinemaStage3D(document.getElementById('root'), context, {
  theme: 'studio-dark',  // 'studio-dark' | 'studio-light' | 'cyber-deep' | 'clay-warm'
  envStyle: 'softbox',   // 'softbox' (studio strips, default) | 'room' (RoomEnvironment)
  lens: 'editorial35',   // 'wide24' (53°) | 'editorial35' (38°) | 'normal50' (27°) | 'portrait85' (16°) | 'macro105' (13°)
  bloom: true,
  bloomThreshold: 1.08,  // Keep >= 1.05 so white surfaces/text never blow out
  shadows: true,
});
```
Exposes: `stage.scene`, `stage.camera`, `stage.renderer`, `stage.composer`, `stage.labels`, `stage.setLens(presetOrFov)`, `stage.frame(objectOrBox, opts)`, `stage.render()`, `stage.dispose()`.

## 2. Domain-Agnostic 3D Craft Primitives (`cv/craft-3d`)
Zero hardcoded business props — compose any subject cleanly from 3-tier structural building blocks:

- **Procedural PBR Materials & Maps**:
  - `createProceduralPbrMaps(kind, { size, seed, repeat, contrast, gridDivisions })` — deterministic `roughnessMap` + `bumpMap` (`'brushed-metal' | 'matte-ceramic' | 'panel-grid' | 'knurled' | 'wood-grain' | 'paper-grain'`).
  - `createCraftMaterial(presetOrOpts, overrides)` — ready-to-use PBR materials (`'anodized-dark'`, `'brushed-aluminum'`, `'matte-ceramic'`, `'warm-stone'`, `'architectural-panel'`, `'precision-knurl'`, `'warm-wood'`, `'optical-glass'`, `'accent-emissive'`).
- **Hard-Surface Geometry & Micro-Detail**:
  - `createBeveledBlock(w, h, d, { segments, radius })` — chamfered rounded solid with catch-light edges.
  - `createChamferedExtrude(shapeOrPoints, { depth, bevelThickness, bevelSize, bevelSegments, centerZ })` — turns any 2D contour into a beveled 3D solid.
  - `createLatheSolid(profile, { segments })` — turns `[radius, y]` profiles into precision cylinders, dials, lenses, vessels, or columns.
  - `createStructuralSeams(geometry, { thresholdAngle, color, opacity })` — crisp architectural/CAD hairline edges.
  - `createInstancedGrid(geometry, material, transforms)` — single-draw-call arrays for fasteners, louvers, ribs, or architectural columns.
  - `enableShadows(group)` — enables shadow casting/receiving across a sub-assembly.
- **Physical Grounding & Lens Framing**:
  - `createContactShadow({ width, depth, opacity, color, y })` — dual-pass soft AO plane anchoring props to the floor.
  - `frameObjectBounds(camera, target, { fill, azimuthDeg, elevationDeg, screenOffset })` (also `stage.frame(...)`) — deterministic bounding-box camera framing without wide-angle distortion.

## 3. Multi-Act Camera Director (`createCameraDirector`)
```js
const framing = stage.frame(heroGroup, { fill: 0.62, azimuthDeg: 28, elevationDeg: 18, apply: false });
const director = createCameraDirector(stage.camera, [
  { atMs: 0, pos: framing.pos, lookAt: framing.lookAt, fov: LENS_FOV.editorial35, transitionMs: 0 },
  { atMs: ch.cueTime('inspect', 0.45), pos: (u) => [lerp(framing.pos[0], -2.8, u), 2.4, 5.2], lookAt: framing.lookAt, fov: LENS_FOV.normal50, transitionMs: 1000 },
]);
// In seek(timeMs):
director.seek(timeMs);
stage.render();
stage.labels.render([{ worldPos: [0, 3.2, 0], title: '精密主腔', sub: 'Anodized Alloy', offset: [110, -24], alpha: 1 }]);
```
