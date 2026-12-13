# ClickVideo MCP Server v3 (Codex / Claude / Gemini / Cursor)

`mcp/server.mjs` provides local **Model Context Protocol (MCP)** tools. Use `tools/list` on the running server for exact schemas. v3 consolidates the 75 legacy fine-grained RPCs into **12 high-cohesion core tools** with one-call configuration, semantic 16:9 web capture packs, batch `sourcePath` scene authoring, and a streamlined 3-checkpoint production workflow (`plan` -> `preview` -> `release`), while keeping internal legacy dispatch compatibility.

## Quick Setup

Requires **Node.js 20.3+**. Install the image renderer and isolated Engine once:

```bash
npm ci --prefix mcp
npm ci --prefix packages/engine
```

FFmpeg/FFprobe and local Chrome/Edge (or Engine's Playwright Chromium) are required for video rendering and browser capture.

### Claude Desktop / Cursor / Antigravity

```json
{
  "mcpServers": {
    "clickdemo": {
      "command": "node",
      "args": ["/ABSOLUTE/PATH/TO/click-demo-ext/mcp/server.mjs", "--dir", "/PATH/TO/YOUR/DEMOS"]
    }
  }
}
```

Pass `--legacy-tools` (or set `CLICKVIDEO_LEGACY_TOOLS=1`) only if a legacy client explicitly requires the old 75-tool list from `tools/list`. Existing legacy tool names also continue to execute transparently in `tools/call`.

## Core MCP v3 Tools (12 Tools)

| Tool | What it does |
|------|--------------|
| `project_inspect` | List projects, inspect workspace timeline/captures/gates, run `diagnose` diagnostics or `doctor` environment onboarding checks, inspect catalogs (`presets`, `ttsCatalog`, `styles`, `style_guide`, `visual_skills`, `bgm`, `art`, `models_3d`), or create/restore checkpoints |
| `project_configure` | Create/initialize a project (`mode: "streamlined" | "strict" | "draft"`) and configure style preset, `referenceImages` style cloning (`cloneStyleId`), `dials` (`clock`, `continuity`, `register`, `textPolicy`), `brandOverride`, `aspectRatio`, director styling, `score`/BGM/SFX, camera clusters, webcam layout, or step edits in one call |
| `production_plan` | Read-only request analysis (`proposal`, `materials`, `directions`), `creativeDecision` updates, story brief preview/submit, V11 script anti-drift audit (`auditScript: true`), or storyboard drafting/review from `bindings` |
| `production_gate` | Check gate status, run `audit` QA probes, submit or approve/reject streamlined checkpoints (`checkpoint: "plan" | "preview" | "release"`, with optional `motionBlurSamples`, `shutterAngle`, `clipRange`, `deliveredQa`) or strict gates (`gate: "G0".."G8"`) |
| `web_capture` | Capture real webpages as 16:9 semantic packs (`action: "pack"` with `privacyMode: "public-site" | "authenticated"`, `declutter`, DOM `targets` normalized ROI + element `crop`, and optional smooth scroll clip), or run `flow` / `step` / `auth` |
| `desktop_capture` | Control ClickVideo Desktop native recorder (`selector`, `status`, `pause`, `resume`, `result`, `stop`) or coordinate an active native take (`flow`) |
| `scene_upsert` | Upsert one or a batch (`scenes: [...]`) of checked `code`, `preset`, `rework`, or `blender` scenes from `source` or local `sourcePath` with `captureRefs`, running 3-frame deterministic preflight and returning preview frames |
| `media_assets` | List project assets (`list`), document source/license (`document`), search/reuse documented assets across projects (`search`, `reuse`), generate/attach 2.5D scene art (`generate_art`), or import `.glb` models (`import_3d`) |
| `voice_produce` | Set script `blocks` (V11 `role`, `question`, `visualAnchor`, `breathAfterMs`, `designedHolds`) + multi-character `cast`, synthesize cached TTS (`synthesize: true` + timeline alignment), slice a one-take human voice recording keeping the last clean take (`action: "split_take"`), `transcribe` audio/SRT, or manage desktop teleprompter dubbing |
| `inspect_visuals` | Multimodal visual/audio audit returning images and telemetry (`keyframes`, `step`, `shot_review`, `motion_audit`, `transition_strip`, `audio_audit` with 100ms dynamics, `cold_read`, `delivered_qa`, `style_compare`) |
| `render_deliverable` | Render deterministic MP4 (`video`, supporting `clipRange` & `motionBlurSamples`), `rough_cut`, `capture_preview`, interactive `html`, portable 20s HTML preview (`sample_html`), stream-copy audio swap (`remux_audio`), `publish_pack` (`captions.srt`, `chapters.txt`, `publish.md`), or `remotion` bundles |
| `cover_studio` | Select top product/camera frames (`select_frames`), plan or attach cover artwork (`plan_assets`, `attach_asset`), and compose multi-ratio covers (`compose`) |

## Recommended Streamlined Workflow (~8–10 Tool Calls)

1. **`project_configure`**: Create project (`mode: "streamlined"`, `genreId: "tech-explainer"`), set `16:9`, configure `dials` (`clock`, `continuity`, `register`, `textPolicy`), clone or choose style (`styleId` / `referenceImages`), cinema subtitles, and Score Engine BGM in one call.
2. **`web_capture`**: Capture real target pages (`action: "pack"`, `privacyMode: "public-site"`, `declutter: true`) with named `targets` (DOM ROIs + `crop: true` element cutouts) as clean visual ingredients.
3. **Author scenes locally + `scene_upsert`**: Write `scenes/*.html` using `cv/kit` physics (`registerPhysics`, `springSum`, `onTwos`, `childLag`) and `cv/web-stage` (`drawWebStage`, `drawSplitExplain`, `drawWebCardStack`) using active ground tokens, then register & preflight all scenes with `sourcePath` and `captureRefs`.
4. **`voice_produce` & `production_plan(auditScript=true)`**: Audit spoken copy against `brief.thesis`, `mustInclude`, `mustAvoid`, and acronyms, then synthesize TTS (`synthesize: true`, `alignTimeline: true`) or split a human take (`action: "split_take"`).
5. **`production_gate` & `render_deliverable`**: Submit `checkpoint: "plan"`, preview fast via `sample_html` / `clipRange`, run `checkpoint: "preview"` + `inspect_visuals`, swap audio cleanly via `remux_audio`, and release with `deliveredQa: true` + `publish_pack` (`captions.srt`, `chapters.txt`, `publish.md`).

## Transport & Security

The stdio transport supports legacy `initialize` negotiation (2024-11-05 through 2025-11-25), 2026-07-28 `server/discover`, version metadata, progress notifications and `notifications/cancelled`. Requests dispatch independently so cancellation is processed during long renders. Provider keys and `secretRef` never appear in public tool results.
