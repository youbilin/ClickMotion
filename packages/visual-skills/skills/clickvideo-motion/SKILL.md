---
name: clickvideo-motion
description: ClickVideo Precision 2D/3D Motion Engineering — visual blueprints (shot.design + lookdev.json), hybrid real-browser + animated mechanism explainers (cv/web-stage), procedural PBR Three.js (cv/stage-3d, cv/craft-3d), 6-pass Canvas2D (cv/kit), on-demand geo/3D modeling (cv/carto, cv/models-3d), and Look-Dev critique.
---

# ClickVideo Precision 2D/3D & Hybrid Web Motion Engineering

Every authored scene (`code-scene`) must feel like a cohesive motion studio frame: layered typography, volumetric depth, continuous purposeful animation, and zero generic slideware.

## 1. Authoring Real-Web + Mechanism Hybrids (`cv/web-stage`)

When a shot carries `captureRefs: ['<id>']` (from `web_capture` semantic packs), **never redraw fake UI screenshots manually**. Use one of the 5 parametric V10 interactive presets (`web-interactive-tour`, `web-split-mechanism`, `web-evidence-cards`, `chaos-to-order-hook`, `code-diff-spotlight`) for 80% of standard beats, or import `cv/web-stage` alongside `cv/kit` for bespoke custom scenes:

- `loadCaptureAssets(context.captures['<id>'])`: Preloads Retina `before`/`after` captures, interaction frames (`beforeImage`/`afterImage`), element crops (`assets.crops.<region>`), normalized DOM coordinates (`assets.capture.regions`), and scroll/action video clips (`assets.seekVideo(t)`). Uses an offscreen `<canvas>` bitmap cache for byte-exact GPU seek determinism.
- `computeWebCamera(regions, stops, timeMs, cuesById)`: Evaluates smooth C1 camera pans & zooms anchored directly to real DOM selectors or audio `[cue:id]` timestamps.
- `computeWebInteraction(captureOrAssets, steps, timeMs, cuesById)`: Evaluates curved cursor glide, hover pointer/text switch, press spring bounce, double concentric click ripples, deterministic `before -> after` switch, and typed text preview. Presets derive matching `click`/`typing` `sfxTriggers` automatically.
- `drawWebCursor(ctx, stageMetrics, camera, cursorState, opts)`: Draws the vector cursor, hover halo, and click ripples inside the zoomed camera viewport.
- `drawWebStage(ctx, img, box, camera, opts)`: Renders studio browser chrome, scaled high-DPI viewport, `before -> after` interaction swap, cursor/ripples, spotlight dimming, glowing corner brackets, and collision-dodging callout tags.
- `drawSplitExplain(ctx, W, H, opts)`: Split-screen composition putting the **real browser view on one side** and an **animated Canvas2D mechanism (`renderMechanism(mCtx, box)`) on the other**, connected by a volumetric optical beam.
- `drawWebCardStack(ctx, cards, W, H, progress, opts)`: 3D-fanned deck showcasing cropped DOM components (`assets.crops`).
- `drawWebClipFrame(ctx, videoEl, box, opts)`: Renders deterministically sought real browser scroll/interaction clips.

See `references/web-stage-guide.md` for full API signatures, options, and safe-zone defaults.

## 2. Authoring Pure 2D / 2.5D / 3D Visuals (`cv/kit`, `cv/stage-3d`, `cv/stage25d`, `cv/carto`)

When explaining abstract concepts (cold open hooks, branching topology, architectural mental models, spatial systems, geographic flows), use:
- **`cv/kit` (`references/motion-kit-api.md`)**: 6-pass Canvas2D depth craft (`drawSurfacePanel`, `drawGlowBeam`, `drawFilmFinish`, `drawTechnicalCallout`, `drawContactShadow`, `drawBevelStroke`, `drawLucideIcon`), easing, and C1 choreo curves.
- **`cv/stage25d` (`references/stage-25d-api.md`)**: Multi-layer 2.5D panoramic parallax with custom matte-cut sprites (`media_assets(action='generate_art')`).
- **`cv/stage-3d` & `cv/craft-3d` (`references/cinema-3d-guide.md`)**: Procedural PBR Three.js with studio key/fill/rim lighting (`THREE.PMREMGenerator`).
- **`cv/carto` & `cv/models-3d` (`references/glb-and-blender-guide.md`)**: On-demand clipped vector geodata and `.glb` / Cycles 3D assets.

## 3. Local File Authoring + Batch `scene_upsert`

Write scene HTML files directly to `<projectDir>/scenes/<shotId>.html` and register them cleanly via `scene_upsert({ projectPath, scenes: [{ sourcePath, props, captureRefs }] })`:
- Every `seek(t)` MUST be **100% pure and idempotent** — running `seek(900)` after `seek(1800)` must produce identical bytes (`mae <= 0.002`, `maxCh <= 8`).
- Never use `requestAnimationFrame`, `setInterval`, `Math.random()`, `Date.now()`, or cumulative velocity integration inside `seek(t)`. Use pure functions of `t` and deterministic noise/trig.

## 4. Measured Motion & Contrast Gatekeeping (Pass Before Release)

Every scene must pass Playwright telemetry in `production_gate(checkpoint='preview')`:
- **`M-MOT-01` Silhouette Contrast (`>= 1.5%`)**: Always paint a rich studio gradient backdrop (`#080C17 -> #162442`) beneath foreground panels (`#182338` / `#0F172A`) so shapes separate immediately at `t = 0`.
- **`M-MOT-02` Active Mid-Section Motion (`staticRatio <= 0.35`)**: Avoid freezing everything between `30%–88%` of shot duration. Keep camera drift, flowing particles/tokens along Bezier paths, glowing scanlines, or staggered card sweeps alive until the end of the shot.
- **`M-MOT-05` Cinema Subtitle Safe Zone (`0` overlaps)**: Keep all primary visuals, badges, and callouts above `H * 0.82` (`safeBottomFraction = 0.18`).
- **`lookdev` Inspection**: Always inspect rendered keyframes (`inspect_visuals(action='keyframes')`) with `read_file` to catch cramped padding, clipped CJK characters, or muddy dark-on-dark surfaces.
