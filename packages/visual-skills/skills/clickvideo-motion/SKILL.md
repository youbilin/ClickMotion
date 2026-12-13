---
name: clickvideo-motion
description: ClickVideo v1.0.0 (V12) Motion Engineering — register-coupled physics (springSum, onTwos, childLag, anticipationCurve, shapeMorphProgress), intentional designedHolds, shape-morph continuity transitions, telemetry auto-zoom & speed-ramps, zero-flicker stage hot-patching, deterministic subframe motion blur, clipRange fast renders, and borderless cv/web-stage hybrids.
---

# ClickVideo Precision Motion & Hybrid Web Engineering (V12 / `v1.0.0`)

Every shot must move like studio choreography anchored to the project's **register** and **continuity** dial — never artificial constant wobble, never unmotivated static slides, and never hardcoded blue gradients overriding the style palette.

## 1. Register Physics & Craft Primitives (`cv/kit`)

Use `cv/kit` deterministic physics helpers inside pure `seek(timeMs)` functions:
- **`registerPhysics(register)` / `REGISTER_PHYSICS`**: Match spring stiffness/damping & hold rhythm cleanly to `'editorial' | 'clean' | 'handmade' | 'kinetic'`.
- **`springSum(timeMs, impulses, config)`**: Closed-form damped harmonic spring superposition over timestamped impulses — **100% pure & byte-identical on backward seek**, zero state mutation needed.
- **`childLag(timeMs, depth, { fps, framesPerLevel })`**: Hierarchical follow-through (1–4 frames of natural secondary lag per child tier).
- **`anticipationCurve(t)`**: Brief recoil windup before decisive action snaps forward ("fast actions, slow meanings").
- **`onTwos(timeMs, fps)`**: Quantizes motion cleanly onto 12fps-equivalent cadence when using `register: 'handmade'`.
- **`shapeMorphProgress(timeMs, opts)`**: Normalized morph curve bridging geometry handoffs across scenes.

## 2. Continuity, Holds, Telemetry & Hot-Patching

- **`shape-morph` Continuity Transition**: Prefer `transition: { type: 'shape-morph', durationMs: 520 }` when morphing a key hero region smoothly into the next shot. Combine with `dials.continuity: 'one-shape' | 'journey' | 'morph-chain' | 'cut-on-beat' | 'chaptered'` in `brief`.
- **Intentional Reading Holds (`designedHolds`)**: Declare real contemplative pauses in `script.blocks[].designedHolds` (`[{ startMs, endMs, reason }]`) — ClickVideo QA (`M-MOT-02`, `M-MOT-03`, and delivered `pixel-qa.mjs`) honors declared holds cleanly instead of forcing distracting ambient bounce.
- **Fast Actions, Slow Meanings**: Snap state changes crisply (`180–360ms` with `anticipationCurve`/`springSum`), then hold the settled answer clearly so eyes can read it before the next beat arrives.
- **Telemetry Auto-Zoom & Idle Speed-Ramps (`video-clip`)**: When working with continuous captures (`clips/clip_*.events.json` telemetry), run `project_configure({ projectPath, telemetryPlan: { mode: 'zoom-and-ramp', defaultScale: 1.6, idleThresholdMs: 2400, idleRate: 3.0 } })` (or `clickvideo telemetry` / Studio PropsPanel) to synthesize smooth Z1 camera clusters on clicks/shortcuts and accelerate dead air via `video-clip.speedRamps` (`0.25..8x`).
- **Zero-Flicker Stage Hot-Patching**: Studio 2.0 `Preview` uses `POST /v1/stage-sessions/:id/sync` + `window.__CV_STAGE__.patch(input)` (`clickvideo.stage.patch`), rebuilding only scene iframes whose signature changed while preserving live playback scrubbing.
- **Subframe Motion Blur (`motionBlurSamples` & `shutterAngle`)**: Pass `motionBlurSamples: 3..6` (`shutterAngle: 180`) on `render_deliverable(target='video')` or `production_gate(checkpoint='release')` for silky film-shutter trails on fast whips and spring snaps.
- **Fast Iteration (`clipRange` & `sample_html`)**: Debug motion changes over `clipRange: [startMs, endMs]` or interactively inspect `render_deliverable(target='sample_html')` before rendering the full master.

## 3. Borderless Hybrid Real-Web Stages (`cv/web-stage`)

When showing live web UI (`captureRefs: ['<id>']`), never treat presets as a single rigid bezel cage. Mix clean frameless camera zooms (`drawWebStage`), split mechanism stages (`drawSplitExplain`), cropped evidence decks (`drawWebCardStack`), and DOM scroll clips (`drawWebClipFrame`) colored strictly from `context.style.activeGround`.
- Derive panel, rim, and spotlight contrast cleanly from `context.style.activeGround.bg`, `surface`, `ink`, and `accent` — **never hardcode navy/cyan fallbacks** inside scene HTML.
- Keep all primary visuals and labels above `0.82 * H` (`M-MOT-05` subtitle safe zone), maintain `seek(t)` idempotency (zero `rAF`, `setInterval`, `Math.random()`, `Date.now()`), and pass `M-MOT-01` (`>= 1.5%` active silhouette separation on Frame 0).

## Progressive References
- `references/web-stage-guide.md` — `cv/web-stage` API signatures and safe zones.
- `references/motion-kit-api.md` — `cv/kit` 6-pass Canvas2D primitives & choreo helpers.
- `references/stage-25d-api.md` — Multi-layer 2.5D parallax & custom sprite composition.
- `references/cinema-3d-guide.md` — Three.js procedural PBR & studio IBL.
- `references/glb-and-blender-guide.md` — Clipping vector geodata, `.glb` assets, and offline Blender Cycles shots.
- `references/mechanisms-cookbook.md`, `references/painted-ink-guide.md`, `references/precision-craft-playbook.md`, `references/deterministic-pitfalls.md`
