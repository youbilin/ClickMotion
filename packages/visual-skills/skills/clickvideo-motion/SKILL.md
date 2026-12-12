---
name: clickvideo-motion
description: ClickVideo Precision 2D/3D Motion Engineering — design-before-code visual blueprints (`shot.design` + `lookdev.json`), procedural PBR Three.js (`cv/stage-3d`, `cv/craft-3d`), 6-pass Canvas2D (`cv/kit`), on-demand project geo/3D modeling (`cv/carto`, `cv/models-3d`), and 5-dimension Look-Dev critique.
---

# ClickVideo Precision 2D & 3D Motion Engineering

## Core Principle: Precision Design Creates Craft — Never Blame the Medium
- **Three.js, Canvas2D, and SVG are first-class studio mediums.** Rough output happens when prompts stay vague ("draw a server", "make a 3D scene") and code jumps straight to single raw primitives (`BoxGeometry` / flat `fillRect`) with uniform plastic materials and wide-angle cameras.
- **No mechanical medium quotas**: Choose Three.js, Canvas2D, SVG/DOM, `cv/carto`, or `cv/stage-25d` based on what communicates the mechanism with highest clarity and tactile precision. Keep `.glb` imports (`cv/models-3d`), headless Blender (`render_blender_shot`), and AI artwork (`generate_scene_art`) as **on-demand accelerators** when a specific video truly needs sculpted organic characters, photoreal raytracing, or painterly illustration.
- **Keep the core light; model per video on demand**: ClickVideo intentionally ships zero domain-specific 3D props or regional map packs. Build tailored procedural assemblies or project-local assets (`<projectDir>/assets/geo/`, `<projectDir>/assets/models/`) for the author's specific video.

## 4-Step Precision Authoring Protocol

### 1. Design Before Code (Mandatory Quantitative Spec)
Before writing any `code-scene`, lock concrete numbers in **G3 `shot.design`** and **G4 `production/lookdev.json`** (`clickvideo.lookdev/1`):
- **Composition & Lens**: Pick a disciplined studio focal length (`LENS_FOV.editorial35` 38° / `normal50` 27° / `portrait85` 16°, always within `10°–75°`), anchor focal point `[x, y <= 0.82]` clear of the bottom subtitle band, and declare **≥ 2–3 depth planes** (foreground frame/HUD, midground hero mechanism, background studio/environment).
- **3-Tier Structural Decomposition**: Every hero subject MUST break down into:
  1. **Primary Mass**: Proportioned silhouette with chamfered edges (`createBeveledBlock`, `createChamferedExtrude`, `createLatheSolid`), never a raw sharp cube.
  2. **Secondary Sub-Assemblies**: Recessed bays, frames, collars, moving linkages, articulated shafts, or structural ribs.
  3. **Tertiary Micro-Detail**: Fasteners/louvers/fins (`createInstancedGrid`), hairline seams (`createStructuralSeams`), calibrated rulers (`drawScaleRuler`), technical callouts (`drawTechnicalCallout`), and specular edge rims (`drawBevelStroke`).
- **Material Contrast**: Pair at least 2 distinct surfaces with genuine tactile separation (`roughness` spread `>= 0.15` or `metalness` spread `>= 0.25` — e.g. brushed anodized metal `0.28` against matte ceramic `0.78`), driven by deterministic procedural maps (`createCraftMaterial` / `createProceduralPbrMaps`).
- **Lighting & Grounding**: Define 3-point key/fill/rim direction & ratio + grounded contact shadows (`createContactShadow` in 3D, `drawContactShadow` in 2D) so nothing ever floats.

### 2. Code-Level Craft Pipelines
- **Three.js Precision Pipeline (`cv/stage-3d` + `cv/craft-3d`)**:
  - Mount `createCinemaStage3D(el, ctx, { envStyle: 'softbox', lens: 'editorial35', shadows: true, bloom: true })` with `bloomThreshold >= 1.05` so text/matte surfaces never blow out.
  - Use `createCraftMaterial(...)` for procedural roughness/bump detail, `stage.frame(hero, { fill: 0.62, azimuthDeg: 28, elevationDeg: 18 })` for distortion-free framing, and `createContactShadow(...)` on the floor.
- **Canvas2D 6-Pass Craft Pipeline (`cv/kit`)**:
  1. Textured ground (`drawTexturedFill`: `drafting-grid` / `paper-fiber` / `dot-matrix`).
  2. Dual-pass AO contact shadows (`drawContactShadow`).
  3. Specular layered panels & shaped forms (`drawSurfacePanel`, directional gradients).
  4. Structural bevels & internal hatching (`drawBevelStroke`, `drawTexturedFill`: `fine-hatch` / `brushed`).
  5. Crisp engineering callouts, scales & icons (`drawTechnicalCallout`, `drawScaleRuler`, `drawLucideIcon`).
  6. Deterministic film/paper finish (`drawFilmFinish(ctx, W, H, { dark })`).
- **On-Demand Geo & External 3D**:
  - Maps: build project-local packs into `<projectDir>/assets/geo/<id>/` via `scripts/geo/build-geo-pack.mjs` (or pass inline GeoJSON) and load via `loadGeoPack('<id>', { context })` + `createCartoStage`. Document provenance with `document_project_asset`.
  - `.glb` / Blender: import into `<projectDir>/assets/models/` (`import_3d_asset` + `loadModel3D`), or render offline Cycles stills/clips (`render_blender_shot`) only when needed.

### 3. Cause-and-Effect Motion Cadence
- Cut 60–80s explainers into **5–7 distinct 8–16s mechanism scenes** with alternating light/dark grounds and focus-anchored transitions (`getFocusAnchor()`).
- **Every 2–3 seconds = a visible causal state change**: act out the physical/logical mechanism in real time (morphing state, mechanical actuation, race comparison, cutaway signal flow). Never bob static stickers or freeze a PPT text slide!
- Keep camera & motion C1-continuous (never wire raw discontinuous audio spikes onto camera or text).

### 4. 5-Dimension Look-Dev Audit (G4 & Shot Rework)
Inspect every 1080p keyframe (`render_scene_keyframes`, `review_production_shot`, `cold_read_audit`) across all 5 dimensions before moving on; fix defects with `rework_production_shot`:
1. **Silhouette**: Unmistakable multi-part form in 1 second?
2. **Material Contrast**: Visible roughness/metalness/texture variety (zero flat plastic)?
3. **Lighting Depth**: Clear key/fill/rim modeling and foreground/midground/background separation?
4. **Contact Grounding**: Crisp cast + contact AO shadows anchoring every object?
5. **Safe Zones**: Crisp legibility, zero collisions, zero bottom-18% subtitle intrusion?

## Progressive References
- `references/precision-craft-playbook.md` — Fuzzy vs. quantitative blueprint examples, PBR contrast matrix, 6-pass Canvas2D recipe, and on-demand geo/3D workflow.
- `references/cinema-3d-guide.md` — `cv/stage-3d` & `cv/craft-3d` API and hard-surface assembly guide.
- `references/motion-kit-api.md` — Choreography, typography, SVG, Canvas2D craft, `cv/carto`, and generative layers API.
- `references/glb-and-blender-guide.md` — Optional on-demand `.glb` import and headless Blender `bpy` bridge.
- `references/mechanisms-cookbook.md` — 12 active visual mechanism recipes.
- `references/deterministic-pitfalls.md` — Determinism & SwiftShader WebGL checklist.
