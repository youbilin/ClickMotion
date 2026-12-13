---
name: clickvideo-workflow
description: ClickVideo V9 production workflow for 12-tool v3 MCP & streamlined 3-checkpoint delivery (plan -> preview -> release), semantic 16:9 web capture packs, capture-enhanced cv/web-stage explainers, voiceover alignment, multimodal inspection, and reviewed MP4 release.
---

# ClickVideo Production Workflow (V9 Streamlined & Strict)

Use this workflow whenever creating a product demo, technical explainer, or website walkthrough in ClickVideo. Keep all project workspaces (`<workspaceDir>`) outside the source repository (for example, `~/Documents/ClickVideo/<slug>`).

## 1. Core Principles

1. **High-Cohesion 12-Tool v3 Surface**: Prefer the 12 core v3 MCP tools (`project_inspect`, `project_configure`, `production_plan`, `production_gate`, `web_capture`, `desktop_capture`, `scene_upsert`, `media_assets`, `voice_produce`, `inspect_visuals`, `render_deliverable`, `cover_studio`) — or matching `node packages/engine/cli.mjs` subcommands (`plan`, `preview`, `release`, `voice`, `capture-web`, `audit`). Legacy v1/v2 names remain executable for backward compatibility, not for new workflows.
2. **Default Streamlined Mode (`mode: 'streamlined'`)**: Combines full deterministic preflight, Playwright DOM/motion QA, FFmpeg LUFS/true-peak measurement, and capture tampering guards into **3 practical checkpoints** (`plan` -> `preview` -> `release`), finishing typical explainer videos in **8–10 MCP calls**. Use `mode: 'strict'` (G0–G8) only when every intermediate stage requires manual sign-off.
3. **Never Deliver Static Screenshot Slideshows**: When explaining a website or web app (`github.com`, dashboards, SaaS tools), capture a **semantic 16:9 capture pack** (`web_capture` with `action: 'pack'`) and author **capture-enhanced `code-scene`s** using `cv/web-stage` + `cv/kit` so real DOM views, spotlight camera pans, cropped UI cards, and animated causal diagrams work together.
4. **Evidence Before Narration & Animation**: Read actual capture PNGs (`read_file`) and keyframe renders (`inspect_visuals`) with your eyes before finalizing timing or releasing.

## 2. Typical End-to-End Pipeline (~8–10 Tool Calls)

### Step A — Create & Configure Project (1 call)
Call `project_configure`:
- Set `create: true`, `workspaceDir`, `title`, `genreId: 'tech-explainer'` (for mixed UI + mechanism explanations) or `'product-demo'`, `mode: 'streamlined'`.
- Configure `aspectRatio: '16:9'`, `styleId` (inspect options first with `project_inspect(action='catalog', catalog='all')` if unsure), cinema captions, and Score Engine BGM (`score` / `bgmTrackId`) in the **same single call**.

### Step B — Capture Real Semantic Webpage Packs (1–3 calls)
Before filming any live site, probe selector reliability cleanly or pass precise CSS selectors into `web_capture`:
```json
{
  "action": "pack",
  "projectPath": "<projectDir>",
  "id": "gh_main",
  "url": "https://github.com/...",
  "privacyMode": "public-site",
  "declutter": true,
  "colorScheme": "dark",
  "targets": [
    { "name": "hero", "selector": "...", "label": "项目主页", "crop": true },
    { "name": "code", "selector": "...", "label": "目录结构", "crop": true }
  ]
}
```
- `1440x810@2x` (2880×1620) Retina PNGs + normalized `regions` + redacted element `crops` + optional smooth `scrollClip` MP4.
- Inspect every captured PNG via `read_file` before writing scene code so camera coordinates match actual layout and typography.

### Step C — Story, Voiceover & Timeline Sync (1–2 calls)
Write your narration blocks & `[cue:id]` timing anchors per `clickvideo-story`:
- Chinese `general-public` scripts: **3.6–4.6 Chinese chars/sec**, plain everyday wording (avoid unexplained raw English acronyms like `PR`, `API`, `CI/CD`), `[cue:id]` at least every 4 seconds.
- Call `voice_produce`: pass `blocks`, `cast`, `synthesize: true`, and `alignTimeline: true` (using `dashscope-tts` if configured in `presets` or `edge-tts-builtin`). It synthesizes cached audio, measures real durations, extracts `[cue:id]` timestamps (`meta.cues`), and aligns shot pacing automatically.

### Step D — Author Hybrid Scenes Locally + Batch Upsert (1 call)
Write clean ESM HTML scenes directly into `<projectDir>/scenes/*.html` using `cv/web-stage` and `cv/kit`:
- Reference `<projectDir>/scenes/*.html` via `sourcePath` and attach `captureRefs: ['<packId>']` in a **single batched `scene_upsert`** call (`scenes: [...]`).
- `scene_upsert` copies scenes locally, enforces single-frame determinism across `t=0`, `50%`, `90%`, and returns multi-frame preview PNGs.

### Step E — Plan -> Preview -> Multimodal Inspect -> Release (3–4 calls)
1. Call `production_gate({ projectPath, checkpoint: 'plan', brief, facts, blocks, storyboard, bindings, confirmed: true })` (or submit G0–G3 incrementally in `strict` mode).
2. Call `production_gate({ projectPath, checkpoint: 'preview', confirmed: true })` — runs full Playwright scene motion/contrast audit (`M-MOT-01`, `M-MOT-02`, `M-MOT-03`, `M-MOT-05`, `M-MOT-07`) and audio/sync measurements (`M-AUD-*`).
3. Call `inspect_visuals({ projectPath, kind: 'keyframes' })` AND `inspect_visuals({ projectPath, kind: 'cold_read' })` and visually review the returned screenshots to confirm legible text contrast, zero overlapping badges/subtitles, and crisp webpage crops.
4. Fix any visual defects with `scene_upsert` -> re-run `preview`, then finalize with `production_gate({ projectPath, checkpoint: 'release', render: true, preset: 'master', outputPath, confirmed: true })` (or `render_deliverable`).
5. Run `ffprobe` on the output MP4 to verify video resolution, frame rate, duration, and AAC audio track before presenting the deliverable.

## 3. Quality Guardrails

- **Do not commit workspaces**: Demo project folders and rendered MP4s belong outside `click-demo-ext`.
- **Keep capture & diagram assets genuine**: Never fake webpage pixels in Canvas2D when a live page exists; conversely, never let a static screenshot linger for 4+ seconds without active camera pans, spotlights, moving diagram tokens, or smooth scroll clips.
