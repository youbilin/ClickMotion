# ClickVideo MCP Server v3 (`v1.0.0`)

`mcp/server.mjs` provides a local **Model Context Protocol (MCP)** stdio JSON-RPC 2.0 server giving Claude Code, Claude Desktop, Codex, Gemini CLI, Cursor, and Antigravity full control over ClickVideo workspaces.

V3 exposes **12 high-cohesion core tools** with streamlined 3-checkpoint production (`plan` -> `preview` -> `release`), semantic 16:9 web captures, batch `sourcePath` scenes, V11 anti-drift governance, and V12 compact snapshots, telemetry planning, transcript cuts, and human-in-the-loop review notes.

## Quick Setup

Requires **Node.js 20.3+**, **FFmpeg / FFprobe**, and local **Chrome / Edge** (or Engine Playwright Chromium).

```bash
npm ci --prefix mcp
npm ci --prefix packages/engine
node packages/engine/cli.mjs setup
```

### MCP Client Configuration (`Claude Desktop / Cursor / Codex / Antigravity`)

Run `node packages/engine/cli.mjs mcp-config` to print the ready-to-paste snippet for your machine:

```json
{
  "mcpServers": {
    "clickdemo": {
      "command": "node",
      "args": ["/ABSOLUTE/PATH/TO/click-video/mcp/server.mjs", "--dir", "/PATH/TO/YOUR/DEMOS"]
    }
  }
}
```

Pass `--legacy-tools` (or set `CLICKVIDEO_LEGACY_TOOLS=1`) only if a legacy client requires the deprecated 75-tool list from `tools/list`. Existing legacy tool names continue to execute transparently in `tools/call`.

## Core MCP v3 Tools (12 Tools)

| Tool | What it does |
|------|--------------|
| `project_inspect` | List projects, inspect workspace timeline/captures/gates, generate low-token compact context snapshots (`action: "snapshot"`), read/export human review annotations (`action: "review_notes"`), run `diagnose` or `doctor` checks, inspect catalogs (`presets`, `styles`, `style_guide`, `visual_skills`, `bgm`, `art`, `models_3d`), or manage checkpoints |
| `project_configure` | Create/initialize a project (`mode: "streamlined" \| "strict" \| "draft"`), configure style preset, `referenceImages` style cloning (`cloneStyleId`), V11 `dials`, `brandOverride`, `aspectRatio`, director styling, `score`/BGM/SFX, camera clusters, webcam layout, step edits, `reviewNote` / `resolveReviewNoteId` / `deleteReviewNoteId`, `telemetryPlan`, or `transcriptCuts` |
| `production_plan` | Read-only request analysis (`proposal`, `materials`, `directions`), `creativeDecision` updates, story brief preview/submit, V11 script anti-drift audit (`auditScript: true`), or storyboard drafting/review from `bindings` |
| `production_gate` | Check gate status, run `audit` QA probes, submit or approve/reject streamlined checkpoints (`checkpoint: "plan" \| "preview" \| "release"`, supporting `motionBlurSamples`, `shutterAngle`, `clipRange`, `deliveredQa`) or strict gates (`gate: "G0".."G8"`) |
| `web_capture` | Capture real webpages as 16:9 semantic packs (`action: "pack"` with `privacyMode: "public-site" \| "authenticated"`, `declutter`, DOM `targets` normalized ROI + element `crop`, and optional smooth scroll clip), or run `flow` / `step` / `auth` |
| `desktop_capture` | Control ClickVideo Desktop native recorder (`selector`, `status`, `pause`, `resume`, `result`, `stop`) or coordinate an active native take (`flow`) |
| `scene_upsert` | Upsert one or a batch (`scenes: [...]`) of checked `code`, `preset`, `rework`, or `blender` scenes from `source` or local `sourcePath` with `captureRefs`, running 3-frame deterministic preflight and returning preview frames |
| `media_assets` | List project assets (`list`), document source/license (`document`), search/reuse documented assets across projects (`search`, `reuse`), generate/attach 2.5D scene art (`generate_art`), or import `.glb` models (`import_3d`) |
| `voice_produce` | Set script `blocks` (with `role`, `question`, `visualAnchor`, `breathAfterMs`, `designedHolds`) + multi-character `cast`, synthesize cached TTS (`synthesize: true` + timeline alignment), slice a one-take human recording keeping the last clean take (`action: "split_take"`), `transcribe` audio/SRT, or manage desktop teleprompter dubbing |
| `inspect_visuals` | Multimodal visual/audio audit returning images and telemetry (`keyframes`, `step`, `shot_review`, `motion_audit`, `transition_strip`, `audio_audit` with 100ms dynamics, `cold_read`, `delivered_qa`, `style_compare`) |
| `render_deliverable` | Render deterministic MP4 (`video`, supporting `clipRange` & `motionBlurSamples`), `rough_cut`, `capture_preview`, interactive `html`, portable 20s HTML preview (`sample_html`), stream-copy audio swap (`remux_audio`), `publish_pack` (`captions.srt`, `chapters.txt`, `publish.md`), or `remotion` bundles |
| `cover_studio` | Select top product/camera frames (`select_frames`), plan or attach cover artwork (`plan_assets`, `attach_asset`), and compose multi-ratio covers (`compose`) |

## Recommended Streamlined V12 Workflow

1. **Configure & Dial In (`project_configure`)**: Initialize (`mode: "streamlined"`, `genreId`), set `16:9`, configure `dials` (`clock`, `continuity`, `register`, `textPolicy`), select or clone a style (`styleId` / `referenceImages`), configure cinema captions and Score Engine BGM.
2. **Capture Real Evidence (`web_capture` / `desktop_capture`)**: Capture `1440x810@2x` DOM packs (`action: "pack"`, `declutter: true`) or continuous desktop video clips, and run `telemetryPlan` to auto-generate focus zooms and idle speed-ramps.
3. **Author Scenes (`scene_upsert`)**: Build `scenes/*.html` with `cv/kit` physics and `cv/web-stage` hybrids using active ground tokens, attaching `captureRefs`.
4. **Govern Script & Voice (`production_plan`, `voice_produce`)**: Author anti-drift brief anchors (`thesis`, `endingTakeaway`, `mustInclude`, `mustAvoid`) and block metadata, run `auditScript: true`, then synthesize TTS or `split_take` a human recording.
5. **Fast Preview, Blind Critic & Human Loop (`project_inspect`, `render_deliverable`, `production_gate`)**:
   - Inspect compact context anytime with `project_inspect(action="snapshot")`.
   - Export fast interactive preview via `render_deliverable(target="sample_html")`.
   - Resolve human Studio pins via `project_inspect(action="review_notes")` and `project_configure(resolveReviewNoteId=...)`.
   - Release with `deliveredQa: true` -> run a clean-context Blind Critic review on `hook_sheet.png` and `phone_360_sheet.png` -> export `publish_pack`.

## Transport & Security

- Stdio JSON-RPC 2.0 supporting protocol negotiation (`2024-11-05` through `2026-07-28`), `server/discover`, progress notifications, and `notifications/cancelled`.
- Provider API keys and `secretRef` identifiers are never leaked into project bundles, snapshots, or MCP responses.
