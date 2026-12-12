# Motion Kit API (`import { ... } from 'cv/kit'`)

## Choreography & Math
- `createChoreographer(context)`: `.cueTime(id, fallbackRatio)`, `.atCue(id, { fallbackRatio, durationMs, preset })`, `.window(startMs, endMs, timeMs)`, `.activeIndex({ count, cuePrefix, enterRatio, exitRatio }, timeMs)`, `.exitFactor(timeMs, { leadMs })`.
- `springPreset(timeMs, presetName, delayMs)`: `'apple-smooth' | 'snappy-pop' | 'editorial-calm' | 'punch-slam' | 'hand-bounce'`.
- Easings: `clamp01`, `lerp`, `smoothstep`, `easeOutExpo`, `easeOutCubic`, `easeInOutCubic`, `easeInOutQuart`, `easeOutQuint`, `easeOutBack`, `easeInOutCirc`.
- Safety & RNG: `safeRadius(v)`, `hash(seed)`, `seededRandom(seed, index)`, `microFloat(timeMs, opts)`, `beatPulse(frameState, opts)`.

## Kinetic Typography
- `splitTextUnits(text)`, `maskRevealLines(el, progress, opts)`, `dropWord(ctx, text, x, y, opts)`, `lettersTransform(el, timeMs, fn)`.
- `odometerValue(el, from, to, progress, { prefix, suffix, decimals, comma })`.
- `texWindow(ctx, drawMaskFn, sourceCanvas)`, `scrollingTape(ctx, timeMs, opts)`, `highlightSweep(el, progress, { mode })`, `redactedBlock(ctx, x, y, w, h, seed, color)`.

## Canvas2D Surface & Precision Craft (`surface.js`, exported via `cv/kit`)
- `drawSurfacePanel(ctx, x, y, w, h, r, opts)` — layered studio glass/paper surface with dual shadow & top specular rim.
- `drawContactShadow(ctx, cx, cy, rx, ry, opts)` — dual-pass tight AO core + soft ambient penumbra.
- `drawTexturedFill(ctx, tracePathFn, { kind, fillColor, lineColor, spacing, alpha, seed })` — deterministic `'drafting-grid' | 'fine-hatch' | 'cross-hatch' | 'dot-matrix' | 'brushed' | 'paper-fiber'` fills.
- `drawBevelStroke(ctx, tracePathFn, { lightColor, darkColor, width, offset })` — directional specular/shade relief rim.
- `drawTechnicalCallout(ctx, anchor, labelPos, { title, sub, accent, dark, fontPx, alpha })` — 2-segment engineering elbow leader + target reticle.
- `drawScaleRuler(ctx, x, y, length, { orientation, ticks, majorEvery, labelFn })` — calibrated tick scale / gauge.
- `drawGlowBeam(ctx, tracePathFn, opts)`, `drawLucideIcon(ctx, name, cx, cy, size, opts)`, `drawFilmFinish(ctx, W, H, opts)`.

## SVG, Icons & HUD
- `iconSvg(name, { size, strokeWidth, color })` (250+ offline Lucide icons, ISC), `hasIcon(name)`, `listIcons()`.
- `svgStrokeDraw(pathEl, progress)`, `svgPointAt(pathEl, progress)`, `drawThread(ctx, p0, p1, progress, opts)`, `mountHud(container, context, state, opts)`.

## Precision 3D Studio, Craft & Generative Layers (`cv/stage-3d`, `cv/craft-3d`, `cv/models-3d`)
- `createCinemaStage3D(el, ctx, { theme, envStyle, lens, bloom, shadows })` + `.setLens()` + `.frame()`, `createCameraDirector(camera, acts)`, `createLabelLayer(...)`.
- `LENS_FOV`, `CRAFT_MATERIAL_PRESETS`, `createProceduralPbrMaps`, `createCraftMaterial`, `createBeveledBlock`, `createChamferedExtrude`, `createLatheSolid`, `createStructuralSeams`, `createInstancedGrid`, `createContactShadow`, `frameObjectBounds`, `enableShadows`.
- `loadModel3D(src, { context, targetHeight, restOnFloor, screenMaterialName, screenCanvas })` — on-demand `.glb` loader for project `assets/models/` or `~/.clickvideo/models-3d/`.
- `resolveRenderQuality(context)`, `createTerrainLayer(opts)`, `createLiquidLayer(opts)`, `createChromeKnotLayer(opts)`, `createParticleCloudLayer(opts)` (`.project()`), `createDevice3DRig(opts)` (`.getScreenBounds()`).
- `applyPostFx(ctx, timeMs, { grain, vignette, hardCutGlitchMs, transitionActive })`.

## Generic On-Demand Cartography & 2D Camera (`cv/carto`, `cv/camera2d`, `cv/labels`)
- `loadGeoPack(packIdOrPathOrObject, { context })`, `createProjection`, `createRoute`, `createCartoStage` (supports multi-layer polygons/lines/points from `<projectDir>/assets/geo/` or inline GeoJSON).
- `createCamera2D`, `createLabels` (collision-avoiding label layout respecting subtitle safe zones).
