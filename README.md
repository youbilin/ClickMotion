# ClickVideo V2

Two decoupled products connected by one open lossless desktop capture protocol (`.cvcap`):

1. **ClickCapture (`apps/capture-studio`)** — High-craft lossless desktop screen recorder built with Rust + Tauri v2 + Windows Graphics Capture (`WGC`) + React/Canvas2D. Captures crisp 4:4:4 RGBA screen tiles **with zero OS cursor burned into pixels**, records 120Hz `cursor.jsonl` + UIA control `bbox` / password auto-redaction (`events.jsonl`), mixes dual-track WASAPI audio (`mic.wav` + `system.wav`), supports guided Shotlist mode (`--shotlist` / `cvcap://shoot?list=...`), and exports MP4, GIF, or `.cvcap` packages.
2. **ClickMotion (`apps/motion-engine`)** — AI-native depth-first technical video engine. Mines verifiable repository evidence into a 5-beat Argument Spine, composes continuous non-PPT stages from 7 visual primitives (including `2.2x+` macro `.cvcap` zoom & `2.5D` depth-tilt bridges), aligns word-level voice/captions within the `0.82H` bottom safe zone, renders a H.264/AAC `master.mp4` directly from headless Chromium + FFmpeg, and ships a lightweight `review.html` annotation player + a **6-tool MCP server**.
3. **CVCap Protocol (`packages/cvcap`)** — Shared lossless tile-diff protocol SDK for Node.js, Browser/WebView2, and Rust. It preserves V2 QOI/WebP packages and adds ZPNG, LZ4, and an FFV1 MKV fallback (`FRAME_SKIP` writes 0 bytes on unchanged ticks).

> Legacy ClickVideo V1 (Chrome MV3 extension & Electron desktop workbench) is preserved verbatim on branch [`archive/v1`](../../tree/archive/v1).

## V3 rendering controls

ClickMotion renders up to eight shots at once, subject to physical cores and estimated available memory. It stores silent H.264 segments and their checksums under the workspace's `.clickmotion-cache/`. Deleting this directory forces a fresh render. Every run rebuilds the audio mix and final MP4. The result reports `cache.hits`, `cache.misses`, `concurrency` and `workerPlan`.

- Pass `maxWorkers: 2` to `render_master` or `--maxWorkers 2` to the render CLI to reduce parallelism. A full cache hit needs zero workers.
- Run `node scripts/benchmark-motion.mjs --smoke` for a local export check. See the [render benchmark](docs/v3/CLICKMOTION_M2_PROGRESS.md) for the comparison matrix and longer runs.
- Set `CLICKMOTION_SEG_CACHE=0` or pass `segmentCache: false` to `render_master` for single-pass export.
- Set `renderQuality: "lossless"` on a segment or render request for PNG frame transport instead of JPEG quality 95. Final delivery remains H.264/AAC.
- Hardware encoding is probed automatically. Use `CLICKMOTION_HW_ENCODER=0` or `CLICKCAPTURE_ENCODER=libx264` to select a local software encoder.

## V3 composition and audio

- The [ClickMotion V3 skill](skills/clickmotion-v3/SKILL.md) includes [a seven-shot example](skills/clickmotion-v3/references/primitives.md) and [voice and audio settings](skills/clickmotion-v3/references/voice-and-audio.md) for Bailian, self-hosted Qwen and compatible speech endpoints.
- Match a canvas node's `sharedId` to a code token in `props.sharedTokens` or a statement's `props.sharedId` for a continuous transition. Set `carryOver.transitionMs` on the incoming shot. In `compose_scenes`, optional `filmGrain: 0.025` textures dark generated backgrounds.
- `compose_scenes` lays out continuous canvases with missing coordinates using optional ELK, with a built-in `linear-spine` fallback. Existing explicit coordinates work unchanged. Use `cameraSteps` for `fitAll`, `focusNodeId` or `focusGroupId`. Automatic zoom keeps the graph in frame.
- Check `geometryAudit.errors` and `geometryAudit.warnings` after composition. Correct overlaps, clipping and caption collisions before rendering. Passing compositions produce `contact-sheet.png`. Set `generateContactSheet` explicitly to request or suppress the sheet. For legacy workflows, `skipGeometryAudit: true` skips the browser check.
- Code steps use precompiled Shiki tokens. Set `props.lang` on `code-magic-move` to choose the language.
- `render_master` mixes the [sample bank](apps/motion-engine/assets/audio/README.md) with voice tracks and normalizes the stereo master. The default `targetLufs` is `-14`. Use `-16` for spoken programs or `scorePreset: "silent"` to keep voice only.

See the [V3 design and milestone plan](docs/v3/README.md).

## Repository Topology

```text
click-demo-ext/
├── packages/cvcap/        # Lossless .cvcap & shotlist.json protocol (Node + Browser + Rust)
├── apps/capture-studio/   # ClickCapture Tauri v2 desktop app + overlays + React/Canvas2D editor
├── apps/motion-engine/    # ClickMotion depth-first script engine, 7 primitives, renderer, 6-tool MCP
├── mcp/server.mjs         # Compatibility MCP shim delegating to apps/motion-engine/mcp/server.mjs
├── skills/                # clickmotion-v3, clickmotion-v2, clickcapture-shotlist
└── docs/                  # V2 specifications and V3 plans and verification records
```

## Quick Start

```bash
# Install isolated workspace dependencies (root remains zero-dependency)
npm ci --prefix packages/cvcap
npm install --prefix apps/motion-engine
npm install --prefix apps/capture-studio/ui

# Static V2 checks (syntax, boundary isolation, visual constitution, secret scan)
npm run check

# Build ClickCapture React workbench & check Rust crates
rustup target add wasm32-unknown-unknown
npm run build:capture
npm run test:rust:cvcap
npm run check:rust:capture

# Check Chromium/FFmpeg readiness & run V2 test suite (Phase 0..3 closed-loop E2E)
npm run motion:doctor
npm test

# Install Agent Skills & generate MCP client config (DeepSeek / Claude / Codex / Gemini)
npm run install:skills -- --targets deepseek,agents
npm run mcp:config
```

## Documentation

- [V2 Overview](docs/v2/README.md)
- [CVCap Protocol Spec](docs/v2/CVCAP_PROTOCOL.md)
- [ClickCapture Spec](docs/v2/CLICKCAPTURE_SPEC.md)
- [ClickMotion Spec](docs/v2/CLICKMOTION_SPEC.md)
- [Architecture](docs/ARCHITECTURE.md)
- [MCP Reference (6 Tools)](docs/MCP.md)
- [Usage Guide](docs/USAGE.md)
