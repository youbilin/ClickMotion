# ClickVideo Architecture (`v1.0.0`)

ClickVideo (`click-video`) is a local-first AI product demo, technical explainer, and interactive walkthrough studio. It combines a deterministic browser/Canvas/WebGL/3D stage runtime, Playwright-powered interactive web capture, a Windows Desktop native recorder, an MV3 Chrome extension, a React Studio 2.0 workbench, and a 12-tool MCP v3 server.

---

## 1. Repository Layout & Dependency Boundaries

| Package / App | Role | Runtime Deps |
|---|---|---|
| `packages/core/` | Pure, platform-agnostic schema (`model.js`), C1 camera & spring cursor math (`motion-engine.js`), non-destructive cut/ramp timing (`time-edits.js`), destructive PII redaction (`pii-redactor.js`), single-file HTML/GIF/MP4 encoders, and immutable editing operations (`editor-operations.js`). | **Zero** (`chrome.*`-free) |
| `packages/engine/` | Node.js orchestration: Bridge HTTP/WS server (`bridge/`), Playwright web capture (`auto-recorder/`), script anti-drift auditor (`script-audit.mjs`), compact context snapshots (`project-snapshot.mjs`), review notes (`review-notes.mjs`), telemetry auto-zoom/speed-ramp planner (`telemetry-planner.mjs`), TTS/ASR/split-take AI router (`ai-router/`), reference style cloner (`style-clone.mjs`), cover engine, pixel/audio QA, and multi-worker MP4/HTML/publish-pack mastering (`render/`). | Isolated in `packages/engine/package.json` |
| `packages/scene-runtime/` | Deterministic headless Chromium stage (`stage.js`, `stage-embed.js`, `kit/`, `web-stage`, `stage-3d`, `craft-3d`, `stage-25d`, `carto`, `models-3d`). Supports `init`, `seek`, and zero-flicker `patch`. | Built static bundle |
| `packages/studio-app/` | React 19 + TypeScript Studio 2.0 workbench (`Hub`, `Editor`, `Preview`, `Timeline`, `ScriptPanel`, `PropsPanel`, `CapturesPanel`, `ExportPanel`, `QaReview`, `CoverWorkshop`, `Dubbing`, `Settings`). | React / Vite (`packages/studio-app`) |
| `packages/studio/` | Lightweight zero-dep standalone Studio shell for extension-only workflows (`chrome.*`-free except `adapter.js`). | **Zero** |
| `packages/visual-skills/` | 5 modular Agent Skills (`clickvideo-*`), 9 built-in Style Skills, 3 Genres, and 25 built-in Scene Skills. | Static assets |
| `apps/extension/` | Chrome MV3 extension (`activeTab`, `storage`, `scripting`, `unlimitedStorage`) for on-demand DOM click/typing capture and local IndexedDB storage. | **Zero** |
| `apps/desktop/` | Tauri v2 + Rust native Windows recorder (WGC 60fps capture + global input `events.json` telemetry + WASAPI audio + Windows OCR + invisible teleprompter overlay + WebView2 hosting Studio 2.0). | Rust / Tauri |
| `mcp/` | Stdio JSON-RPC 2.0 MCP v3 server exposing 12 high-cohesion tools over local project bundles. | `@napi-rs/canvas` only |

---

## 2. Core Data Flow

```text
[Sources: Extension Recorder | Playwright web_capture | Desktop WGC + events.json | Code Scenes]
                                         │
                                         ▼
                        [Local Workspace: project.json + assets]
                    ┌────────────────────┼────────────────────┐
                    ▼                    ▼                    ▼
        [Studio 2.0 Workbench]    [MCP v3 Server]       [Unified CLI]
         • Hot-patch Preview       • 12 core tools       • clickvideo setup
         • Canvas Overlay Edit     • snapshot (low-tok)  • snapshot / telemetry
         • Edit-by-Transcript      • Blind Critic QA     • sample / render
                    └────────────────────┼────────────────────┘
                                         ▼
           [Deterministic Outputs: MP4 (60fps) · 20s Sample HTML ·
            Interactive Tour HTML · GIF · Covers · Publish Pack]
```

---

## 3. V12 Key Mechanisms

### 3.1 Zero-Flicker Live Stage Hot-Patching
Studio separates **structural scene changes** (adding/removing scenes, swapping HTML entry paths, resizing canvas) from **metadata/property updates** (titles, `props`, transitions, `dials`, captions, camera keyframes, `reviewNotes`):
1. `POST /v1/stage-sessions/:id/sync` reloads the latest project from disk and calls `host.update(safeSession, safeFrames)` in `packages/engine/render/asset-host.mjs` without recreating the capability server.
2. Studio sends `postMessage({ type: 'clickvideo.stage.patch', timeMs })` to `stage-embed.js`.
3. `window.__CV_STAGE__.patch(input)` selectively unmounts only code-scene iframes whose `entry`, `virtualSkill`, `theme`, `props`, or `captureRefs` changed, updates the timeline, and immediately re-seeks to `timeMs`.

### 3.2 Canonical V11/V12 Project Schema (`packages/core/model.js`)
- **`brief`**: `topic`, `audience`, `thesis`, `endingTakeaway`, `coreMetaphor`, `outOfScope[]`, `spokenTerms[]`, `mustInclude[]`, `mustAvoid[]`, `strictScriptCoverage`, and **Per-Film Dials** (`dials: { clock, continuity, register, textPolicy }`).
- **`script.blocks[]`**: spoken narration with `[cue:id]` tags, `role` (`hook`, `pain`, `tour`, `mechanism`, `contrast`, `turn`, `action`, `callback`, `outro`, `bridge`), `question`, `visualAnchor`, `breathAfterMs`, and `designedHolds: [{ startMs, endMs, reason }]`.
- **`captures[]`**: semantic `1440x810@2x` browser packs with `regions`, element `crops`, and chained `before -> after` `interactions`.
- **`tracks.visual[]` (`video-clip`)**: supports `eventsSrc` telemetry linkage and `speedRamps: [{ id, startMs, endMs, rate, reason }]`.
- **`director.timelineCuts[]`**: reversible non-destructive source-time cuts shared across visuals, captions, and audio PCM (`cutPcm`).
- **`reviewNotes[]`**: human/critic annotations `{ id, sceneId, timeMs, rect, author, text, status, createdAt, resolvedAt }` with automatic metadata PII redaction.

### 3.3 Telemetry-Driven Auto-Zoom & Idle Speed-Ramp
When `apps/desktop` records a continuous window/region video (`clips/*.mp4`), it saves synchronized mouse/keyboard events to `clips/*.events.json`. `telemetry-planner.mjs` clusters nearby clicks/keystrokes into smooth `tracks.camera` blocks and detects idle intervals (`>= idleThresholdMs`) to emit `speedRamps` (or reversible `timelineCuts`).

### 3.4 Compact Context Snapshots (`project-snapshot.md`)
Instead of reading multi-kilobyte raw `project.json` payloads on every agent iteration, `buildProjectSnapshotMarkdown()` compiles a ~2 KB digest containing project metadata, `dials`, thesis, open `reviewNotes`, per-scene timeline/role/anchor table, telemetry/cut counts, and script/pixel QA alerts.

### 3.5 Deterministic Rendering & Delivered QA
- **Incremental Segment Cache**: Per-scene SHA-256 segment caching under `.cache/render-segments`.
- **Subframe Motion Blur**: Deterministic `motionBlurSamples` (`1..8`) + `shutterAngle` frame averaging.
- **Fast Iteration**: `sample_html` (portable 20s HTML scrubber with `?t=` deep-links), `clipRange: [startMs, endMs]` slice rendering, and `remux_audio` (`-c:v copy` audio swap).
- **Delivered-Pixel & Audio Audit**: `pixel-qa.mjs` extracts `hook_sheet.png` (0–3s muted feed), `phone_360_sheet.png` (360px mobile legibility), and `critic_pack.json`, scanning for blank frame 0, black frames, flashes, and unplanned freezes; `audio-audit.mjs` checks LUFS, True Peak, SNR, and 100ms RMS dynamics (`hasPreHeroBreath`, `silenceSpans`, `dynamicSpreadDb`).
