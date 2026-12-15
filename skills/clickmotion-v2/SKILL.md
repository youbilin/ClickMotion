---
name: clickmotion-v2
description: Produce depth-first technical explainer and product demo videos using ClickMotion's 6-tool MCP (`research_and_script`, `export_shotlist`, `capture_web`, `voice_and_captions`, `compose_scenes`, `render_master`). Use whenever the user asks to create, script, narrate, capture, or render a V2 ClickVideo/ClickMotion video from a repository, docs, or web app.
---

# ClickMotion V2 Production Skill

ClickMotion produces non-PPT technical videos from a continuous 5-primitive stage, lossless `.cvcap` screen captures, word-aligned voiceovers, and a single-pass H.264/AAC FFmpeg render (`master.mp4`).

## 1. 6-Tool MCP Pipeline

Run tools in this order (all share one `workspaceDir`):

1. **`research_and_script`** — Inspect real source files/docs first, validate the Stage 1–3 gates, and write `research.md` + `script.json`.
2. **`export_shotlist`** *(only if `script.json` has `desktopShot` / `sourceKind: "desktop-capture"`)* — Emits `shotlist.json` (`clickvideo.shotlist/1`) and a `cvcap://shoot?list=...` deep link for ClickCapture.
3. **`capture_web`** *(only if `script.json` uses live web UI)* — Captures `1440x810@2x` pages with cookie/banner declutter, password/email/token redaction, DOM `bbox` coordinates, and `.cvcap` output.
4. **`voice_and_captions`** — Synthesizes TTS (`mode: "tts"`) or slices a one-take human recording (`mode: "split-take"`), aligns word-level captions, resolves `[cue:id]` timestamps, updates segment durations in `script.json`, and writes `voice-manifest.json` + `captions.srt`.
5. **`compose_scenes`** — Binds `script.json`, `shotlist.json` `.cvcap` packages (`cvcapPaths`), `webCaptures`, and `voice-manifest.json` into a continuous `timeline.json`.
6. **`render_master`** — Boots one headless Chromium stage + FFmpeg to emit `master.mp4` (or `preview.mp4`), `captions.srt`, and `review.html` in a single encode pass.

After rendering, inspect `review.html` (or collect the user's JSON Revision Brief from **Copy Revision Brief**), patch `script.json`, and re-run `voice_and_captions` -> `compose_scenes` -> `render_master`.

## 2. Stage 1–3 Validation Gates (Pass on First Call)

`research_and_script` throws `EvidenceGateError` if any rule below is violated:

- **`nonObviousInsight`**: string `>= 12` chars explaining why the intuitive assumption fails. Never use vague hype (`10x faster`, `exponentially better`, `提升高达数倍`, `极大赋能`, `革命性突破`, `颠覆性升级`, `大幅提升`).
- **`hardProofs`**: at least **2** objects, each with a non-empty `claim` AND at least one verifiable anchor (`filePath`, `symbol`, `command`, `metricValue`, or `beforeAfter`).
- **`tradeOffs`**: at least **1** non-empty string naming a real boundary, cost, or failure mode.
- **`beats`** *(5 required keys on the Argument Spine)*:
  1. `concreteStakes` — specific failure, latency, or visual artifact
  2. `mentalModel` — single unifying engineering mental model
  3. `causalMechanism` — step-by-step data/state causal chain
  4. `proofInAction` — verified code, CLI trace, web capture, or `.cvcap` proof
  5. `sharpBoundary` — where the mechanism stops helping
- **Spoken craft (`auditSpokenCraft`)**:
  - Segment `0` must NOT start with filler (`大家好`, `欢迎来到`, `今天我们来聊聊`, `今天聊聊`, `本期视频`, `hello everyone`, `hi guys`, `welcome back`, `in this video`).
  - No AI clichés anywhere (`综上所述`, `总而言之`, `极大赋能`, `毋庸置疑`, `赋能行业`, `众所周知`, `总得来说`, `总的来说`).
  - First mention of any niche acronym (`WGC`, `YUV`, `WASAPI`, `UIA`, `AST`, `GOP`, `FFV1`, `QOI`, `VP8L`, `LRU`, `IPC`) MUST include a plain-language gloss in the same segment (e.g., `QOI（无损快速图像格式）` or `UIA（界面自动化接口）`).
- **Continuity (`carryOver`)**:
  - Every segment at index `> 0` MUST include `carryOver: { fromSegmentId, mechanism, anchor }`.
  - Valid `mechanism` values: `camera-pan`, `zoom-dive`, `depth-tilt-bridge`, `token-morph`, `trace-continuation`, `hard-contrast-cut`.

## 3. Five Non-PPT Visual Primitives

Every segment's `primitive` must be one of these 5 (keep primary visual content above the `0.82H` caption safe zone):

1. **`editorial-statement`** — Full-bleed thesis or metric contrast.
   - `props`: `{ statement, metricBefore?, metricAfter? }`
2. **`cvcap-stage`** — Lossless `.cvcap` or hi-res web state stage with spring-damped vector cursor and `2.2x+` macro zoom around `focusBbox`.
   - Attach `desktopShot: { shotId, ... }` (or `cvcapPaths[shotId]`) or `webCapture: { shotId }`.
   - `props`: `{ zoomScale?, focusBbox?: { x, y, w, h }, zoomWindow?: { startMs, endMs }, playbackRate?, tiltBridge?: { startMs, nodes: string[] } }`
3. **`continuous-canvas`** — Single infinite SVG coordinate world (`1920x1080` reference) with pan/zoom camera keyframes and node morphing.
   - `props`: `{ nodes: [{ id, x, y, label, sublabel?, accent?, morphTo?: { x, y }, morphAtMs?, morphDurationMs? }], edges: [{ from, to, appearAtMs?, pulse?, accent? }], cameraKeyframes: [{ atMs, x, y, zoom }] }`
4. **`code-magic-move`** — Token-level diff morphing across code steps.
   - `props`: `{ steps: [{ atMs, title?, code, focusLines?: number[], activeLine?: number, transitionMs? }] }`
   - Note: `focusLines` and `activeLine` are **1-based** line numbers.
5. **`terminal-trace`** — Borderless CLI typing and log replay.
   - `props`: `{ command, typeDurationMs?, lines: [{ atMs, text, badge?, highlight?, error? }] }`

## 4. Palettes, Captions, Audio & CLI Fallback

- **`palette`** (`compose_scenes`): `obsidian-amber` (default), `editorial-paper`, `graphite-mint`, `cobalt-ink`.
- **`captionStyle`** (`research_and_script` / `voice_and_captions`): `editorial-serif`, `cinema-subtitle`, `apple-glass`, `minimal-outline`.
- **`scorePreset`** (`render_master`): `editorial-minimal`, `warm-documentary`, `precision-pulse`, `silent`.
- **Narration markup**: wrap emphasis words in `**word**` and place `[cue:id]` anchors to sync visual transitions.
- **Voiceover options (`voice_and_captions`)**:
  - `mode: "tts"` uses `synthetic` for offline CI/preview by default. Choose `bailian` (DashScope), `qwen-audio-local` (native JSON), `qwen3-tts-local` (vLLM-Omni), `openai-compatible` (generic speech gateway), `kokoro-local`, `fish-audio`, `minimax` or `edge-tts` for speech. Set endpoints and credentials in the server environment. Pass `model`, `voice`, `speed`, and supported language or style options via the tool. Only use cloud synthesis when the user intends to send narration to that service.
  - `mode: "split-take"` with `audioPath` (one-take human `.wav`/`.mp3`) and optional `transcriptWords` (automatically keeps the latest clean retake per segment).
- **CLI parity** (when debugging outside MCP):
  - `node apps/motion-engine/src/cli.mjs doctor`
  - `node apps/motion-engine/src/cli.mjs tools`
  - `node apps/motion-engine/src/cli.mjs research --input research-args.json`

## 5. Minimal Valid `research_and_script` Payload

```json
{
  "workspaceDir": "./.clickmotion-proj",
  "targetPath": "./packages/cvcap",
  "topic": "Zero-Byte Static Frames in CVCap",
  "nonObviousInsight": "UI screencasts stay static over 70% of ticks, so tile-hashing into FRAME_SKIP saves more bits than inter-frame motion compensation without chroma blur.",
  "hardProofs": [
    { "claim": "Static ticks emit FRAME_SKIP with 0 payload bytes", "filePath": "packages/cvcap/src/writer.js", "symbol": "CvcapWriter.writeFrame" },
    { "claim": "Random seeks stay under 15ms via 24-byte frames.idx records", "filePath": "packages/cvcap/src/tile-diff.js", "metricValue": "24 bytes/frame" }
  ],
  "tradeOffs": [
    "Lossless 4:4:4 RGBA tile deltas use more disk during full-screen video playback than H.264 4:2:0."
  ],
  "beats": {
    "concreteStakes": "H.264 4:2:0 blurs crisp 12px UI labels whenever zoomed past 2x.",
    "mentalModel": "Store desktop pixels as 256px immutable RGBA tiles plus a separate 120Hz cursor vector stream.",
    "causalMechanism": "CvcapWriter hashes each 256px tile and writes 0 bytes (FRAME_SKIP) when no tile changed.",
    "proofInAction": "Zooming 2.2x onto a clicked Export button keeps every glyph pixel-exact.",
    "sharpBoundary": "Best for UI, IDE, and terminal walkthroughs rather than full-screen live camera footage."
  },
  "segments": [
    {
      "id": "seg_01",
      "beat": "concreteStakes",
      "primitive": "editorial-statement",
      "durationMs": 3500,
      "narration": "在屏幕演示里，**有损压缩** 放大两倍就会糊字 [cue:blur]。",
      "props": { "statement": "4:2:0 blurs UI text at 2.2x zoom", "metricBefore": "4:2:0", "metricAfter": "4:4:4" }
    },
    {
      "id": "seg_02",
      "beat": "causalMechanism",
      "primitive": "code-magic-move",
      "durationMs": 5000,
      "narration": "我们用 QOI（快速无损图像格式）只编码发生变化的瓦片 [cue:skip]。",
      "carryOver": { "fromSegmentId": "seg_01", "mechanism": "token-morph", "anchor": "4:4:4 tile delta" },
      "props": {
        "steps": [
          { "atMs": 0, "title": "writer.js", "code": "if (dirtyTiles.length === 0) return FRAME_SKIP;", "focusLines": [1], "activeLine": 1 }
        ]
      }
    }
  ]
}
```
