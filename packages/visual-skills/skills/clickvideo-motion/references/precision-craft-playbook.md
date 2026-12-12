# Precision Visual Craft Playbook (Anti-Vagueness Engineering Guide)

Rough Three.js and Canvas2D visuals are almost never a technology limit — they are a **specification deficit**. Replace vague adjectives with quantitative parameters before writing a single line of scene code.

## 1. Fuzzy Prompt vs. Quantitative Design Blueprint

| Dimension | Fuzzy Prompt (Produces Crude Toys) | Quantitative Blueprint (`shot.design` + `lookdev.json`) |
| --- | --- | --- |
| **Camera** | "Put a camera looking at the model" | `lens: 'normal50'` (`27°` FOV), `stage.frame(hero, { fill: 0.62, azimuthDeg: 28, elevationDeg: 18, screenOffset: [-0.08, 0.03] })` |
| **Geometry** | "Draw a dark server box with lights" | Tier 1: `createBeveledBlock(2.8, 4.2, 1.8, { radius: 0.06 })`; Tier 2: 6 recessed extruded bay frames + turned intake bezel (`createLatheSolid`); Tier 3: 24 instanced perimeter hex bolts (`createInstancedGrid`) + `createStructuralSeams(geom, { opacity: 0.24 })` |
| **Material** | `MeshStandardMaterial({ color: '#333' })` | Pair `anodized-dark` (`roughness: 0.32, metalness: 0.78, texture: 'brushed-metal'`) against `matte-ceramic` plinth (`roughness: 0.78, metalness: 0.04, texture: 'matte-ceramic'`) + single calibrated accent (`emissiveIntensity: 1.35`, `bloomThreshold: 1.08`) |
| **Lighting** | "Add a light" | Softbox PMREM (`envStyle: 'softbox'`), warm key `2.6` at `[10, 18, 12]`, cool rim `1.4` at `[-14, 9, -12]`, hemisphere fill `0.7`, PCFSoft shadow map + `createContactShadow({ width: 4.6, depth: 3.4, opacity: 0.5 })` |
| **Canvas2D** | `fillRect` + `3px` stroke + flat text | 6-pass pipeline: `drawTexturedFill('drafting-grid')` → `drawContactShadow` → `drawSurfacePanel` → `drawTexturedFill('fine-hatch')` + `drawBevelStroke` → `drawTechnicalCallout` + `drawScaleRuler` → `drawFilmFinish` |

## 2. PBR Material Contrast Matrix (Three.js `cv/craft-3d`)

Never give every mesh the same uniform roughness (`0.5`). Pair contrasting materials so light tells the viewer what each part is made of:

| Pair Role | Recommended Preset | Roughness | Metalness | Procedural Map |
| --- | --- | --- | --- | --- |
| **Hero Structural Body** | `anodized-dark` or `architectural-panel` | `0.32–0.62` | `0.32–0.72` | `brushed-metal` / `panel-grid` |
| **Machined Trim / Fasteners** | `brushed-aluminum` or `precision-knurl` | `0.24–0.32` | `0.82–0.88` | `brushed-metal` / `knurled` |
| **Stage Plinth / Architectural Base** | `matte-ceramic` or `warm-stone` | `0.74–0.86` | `0.02–0.05` | `matte-ceramic` |
| **Translucent Cover / Lens** | `optical-glass` | `0.08` | `0.05` | none (`clearcoat: 1.0`) |
| **Single Signal Accent** | `accent-emissive` | `0.22` | `0.10` | none (`emissiveIntensity: 1.2–1.5`) |

## 3. Canvas2D 6-Pass Studio Shading Recipe (`cv/kit`)

1. **Ground Texture Pass**: Fill base ground, then overlay subtle `drawTexturedFill(ctx, g => g.rect(0, 0, W, H), { kind: 'drafting-grid' | 'paper-fiber', spacing: 28 })`.
2. **Contact AO Pass**: Ground every elevated card, vehicle, device, or diagram node with `drawContactShadow(ctx, cx, bottomY, rx, ry, { opacity: 0.34 })`.
3. **Volume & Specular Surface Pass**: Render structural enclosures via `drawSurfacePanel` or directional linear gradients (never flat solid `roundRect` + thick uniform stroke).
4. **Surface Detail & Bevel Pass**: Clip interior regions with `drawTexturedFill(..., { kind: 'fine-hatch' | 'brushed' | 'dot-matrix' })` and trace edge relief with `drawBevelStroke`.
5. **Engineering Annotation Pass**: Pin crisp 2-segment elbow callouts (`drawTechnicalCallout`), calibrated gauges (`drawScaleRuler`), and crisp icons (`drawLucideIcon`) — strictly above `y = 0.80 * H`.
6. **Optical Finish Pass**: Close every frame with `drawFilmFinish(ctx, W, H, { dark })` for unified studio grain, directional light wash, and subtle edge vignette.

## 4. On-Demand Per-Project Geo & 3D Asset Workflow

ClickVideo stays lightweight by shipping **zero** regional map datasets or topic-specific 3D models. When a specific video calls for real geography or custom meshes:

- **Geographic Maps (`<projectDir>/assets/geo/<id>/`)**:
  1. Source verified public-domain/licensed GeoJSON for the exact region required by the video.
  2. Clip layers on demand into the project directory:
     ```bash
     node scripts/geo/build-geo-pack.mjs --input raw_rivers.geojson --out <projectDir>/assets/geo/region-a --id region-a --bbox 101.5,24.5,109.5,30.5 --layer rivers --source <url> --license CC0-1.0
     ```
  3. Repeat `--layer terrain` / `coastlines` / `contours` / `borders` into the same `--out` folder to compose multi-layer packs (or pass an inline GeoJSON `FeatureCollection` directly for schematic geography).
  4. Load inside any scene via `const pack = await loadGeoPack('region-a', { context })` and record attribution via `document_project_asset`.
- **Custom 3D Models (`<projectDir>/assets/models/`)**:
  - Prefer procedural Three.js (`cv/craft-3d`) for architectural, mechanical, hardware, data, and stylized forms so every sub-part can animate deterministically with `[cue:id]`.
  - When a shot genuinely needs a sculpted organic mesh or CAD export, import `.glb` with `import_3d_asset(scope: 'project')` and load via `loadModel3D('assets/models/<name>.glb', { context })`.

## 5. Minimal `clickvideo.lookdev/1` Template for G4

```json
{
  "schema": "clickvideo.lookdev/1",
  "mediums": ["three-js", "canvas-2d"],
  "palette": { "ground": "#0C111C", "surface": "#1E242E", "ink": "#F8FAFC", "accent": "#38BDF8", "maxAccents": 1 },
  "camera": { "lensFovDeg": 38, "focalAnchor": [0.5, 0.44], "depthPlanes": ["foreground telemetry", "midground hero assembly", "background softbox cyclorama"] },
  "lighting": { "key": "45deg warm key 2.6", "fill": "cool hemisphere 0.75", "rim": "rear accent rim 1.5", "shadowModel": "PCFSoft 2048 + grounded AO contact shadow" },
  "materials": [
    { "name": "housing", "finish": "brushed-metal", "roughness": 0.30, "metalness": 0.80, "texture": "brushed-metal" },
    { "name": "plinth", "finish": "matte-ceramic", "roughness": 0.78, "metalness": 0.04, "texture": "matte-ceramic" }
  ],
  "detailHierarchy": {
    "primary": ["Proportioned chamfered main chassis"],
    "secondary": ["Recessed bay frames and lathe-turned rotor assembly"],
    "tertiary": ["Instanced fasteners, structural hairline seams, calibrated scale ticks"]
  },
  "styleframeChecks": {
    "establishing": { "silhouette": true, "materialContrast": true, "lightingDepth": true, "contactGrounding": true, "safeZones": true, "notes": "Wide silhouette reads cleanly with 3-plane depth." },
    "medium": { "silhouette": true, "materialContrast": true, "lightingDepth": true, "contactGrounding": true, "safeZones": true, "notes": "Brushed metal catch-lights contrast matte base." },
    "close": { "silhouette": true, "materialContrast": true, "lightingDepth": true, "contactGrounding": true, "safeZones": true, "notes": "Bevels, bolts, and callouts stay clear of bottom 18%." }
  }
}
```
