# ClickVideo V2 Architecture

ClickVideo V2 enforces strict physical decoupling into three top-level units with unidirectional protocol dependency:

```text
packages/cvcap  (zero dependency on apps/)
   ├──▶ apps/capture-studio   (ClickCapture — zero imports from motion-engine)
   └──▶ apps/motion-engine     (ClickMotion  — zero imports from capture-studio)
```

## 1. Shared Protocol (`packages/cvcap`)

- **`screen/screen.cvf` + `screen/frames.idx`**: Chunked 256px/128px tile-diff stream supporting lossless QOI, lossless WebP (`VP8L`), ZPNG, and LZ4, with `FRAME_SKIP` (0 payload bytes written on static frames) and constant-stride 24-byte index records. High-dynamic captures may use `screen/screen.mkv` with all-intra FFV1.
- **`cursor.jsonl` + `events.jsonl`**: High-frequency vector pointer samples (`arrow`, `hand`, `ibeam`, `wait`, etc.) and UI Automation (`UIA`) click/focus control metadata including normalized `bbox` and password-field auto-redaction hints.
- **`shotlist.json` (`clickvideo.shotlist/1`)**: Formal task handoff format from ClickMotion (`export_shotlist`) to ClickCapture (`--shotlist` / `cvcap://shoot?list=...`).

## 2. ClickCapture (`apps/capture-studio`)

- **Rust Backend (`src-tauri/src/`)**: WGC capture with `SetIsCursorCaptureEnabled(false)`, hotkey/recording HUD/area-selector/countdown overlays, WASAPI mic+system audio, loopback `asset_server.rs` streaming `.cvcap` tiles to WebView2, single-pass export (MP4, GIF, `.cvcap`).
- **Frontend (`ui/src/`)**: React 19 + Canvas2D preview compositor (`EditRecipe`), constrained to a 2-track 120px timeline, max 15 inspector controls, and a 3-destination Export Modal.

## 3. ClickMotion (`apps/motion-engine`)

- **Depth-First Script Engine (`src/script/`)**: Rejects unsubstantiated hype, requires >=2 source proofs + explicit tradeoffs (`EvidenceGateError`), validates a 5-beat Argument Spine, audits spoken craft, and requires explicit `carryOver` transitions between consecutive shots.
- **5 Cinematic Primitives (`src/primitives/`)**:
  1. `cvcap-stage` (`cvcap-cinema-stage.js`): Loads `.cvcap` over local HTTP, zooms `2.2x+` cleanly around UIA `bbox`, dims surroundings, and supports `2.5D` depth tilt-back vector bridges.
  2. `continuous-canvas` (`continuous-canvas.js`): Single continuous SVG coordinate world with progressive edges and camera keyframes.
  3. `code-magic-move` (`code-magic-move.js`): Token-level diff morphing across code steps.
  4. `terminal-trace` (`terminal-trace.js`): Clean borderless command & log trace playback.
  5. `editorial-statement` (`editorial-statement.js`): Typographic thesis / metric contrast statement.
- **Single-Pass Renderer (`src/render/`)**: Boots ONE loopback stage server (`stage-host.mjs`), ONE headless Chromium page (`stage-runtime.html`), mixes 48kHz stereo WAV (`audio-mixer.mjs`), and pipes PNG frames directly into ONE FFmpeg encode (`master-renderer.mjs`) to output `master.mp4` + `captions.srt` + `review.html` with zero intermediate `.mp4` files.
