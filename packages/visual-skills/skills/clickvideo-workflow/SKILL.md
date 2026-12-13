---
name: clickvideo-workflow
description: ClickVideo v1.0.0 (V12) production workflow for the 12-tool MCP v3, 3-checkpoint delivery (plan -> preview -> release), 4 archetype playbooks, Studio 2.0 direct canvas & transcript editing, compact snapshots, telemetry auto-zoom/speed-ramps, zero-flicker preview, Clean-Context Blind Critic QA, and publish packs.
---

# ClickVideo Production Workflow (V12 / `v1.0.0`)

Use this workflow whenever creating a product demo, technical explainer, software walkthrough, or visual essay in **ClickVideo**. Keep all project workspaces (`<workspaceDir>`) outside the source repository (for example, `~/Documents/ClickVideo/<slug>`).

## 1. Choose an Archetype Playbook First
- **Repo / OSS / CLI Launch** -> `references/archetype-repo-launch.md`
- **SaaS Product Demo** -> `references/archetype-saas-demo.md`
- **Engineering / System Explainer** -> `references/archetype-tech-explainer.md`
- **Raw One-Take / Unscripted Polish** -> `references/archetype-raw-take-polish.md`

## 2. Core Principles

1. **High-Cohesion 12-Tool v3 Surface**: Use the 12 core v3 MCP tools (`project_inspect`, `project_configure`, `production_plan`, `production_gate`, `web_capture`, `desktop_capture`, `scene_upsert`, `media_assets`, `voice_produce`, `inspect_visuals`, `render_deliverable`, `cover_studio`). Never invent external scripts or commit demo workspaces inside `click-video`.
2. **Compact Context Discipline (`snapshot`)**: Call `project_inspect(action="snapshot")` (or `clickvideo snapshot <dir>`) to write/read `production/project-snapshot.md` (~2 KB) instead of reading multi-megabyte raw `project.json`.
3. **Design From Project Identity, Never Rigid Templates**: Configure **Per-Film Dials** (`dials: { clock, continuity, register, textPolicy }`) and optionally clone an existing visual aesthetic from 1–4 reference frames (`referenceImages`) rather than forcing every topic into generic dark tech-blue cards.
4. **Real Web & Desktop Evidence + Telemetry**: Capture Retina DOM packs (`web_capture` `action: "pack"`) or continuous native recordings (`desktop_capture`), wrap DOM scenes cleanly via `cv/web-stage` + `cv/kit` with `designedHolds`, and run `project_configure(telemetryPlan={ mode: "zoom-and-ramp" })` (or `clickvideo telemetry`) on `video-clip` captures to turn click/shortcut telemetry (`eventsSrc`) into smooth Z1 zooms and `video-clip.speedRamps`.
5. **Anti-Drift Scripts, Zero-Flicker Preview & Blind Critic QA**: Audit scripts early (`production_plan(auditScript=true)`), inspect interactive previews via Studio 2.0 zero-flicker preview or `render_deliverable(target="sample_html")`, iterate cleanly with `clipRange`, Edit-by-Transcript `transcriptCuts`, and `remux_audio`, resolve Studio human `reviewNotes`, and clear Clean-Context Blind Critic QA (`references/critique-rubric.md`) before release.

## 3. End-to-End V12 Pipeline (`v1.0.0`)

### Step A — Create, Style & Dial In the Project (`project_configure`)
- Set `create: true`, `workspaceDir`, `title`, `genreId` (`'product-demo' | 'tech-explainer' | 'history-documentary'`), `mode: "streamlined"`, `aspectRatio: "16:9"`, captions, and Score Engine BGM (`score` / `bgmTrackId`).
- Set **Per-Film Dials** matching the film's medium:
  - `clock`: `'voice'` (default spoken explainer) | `'music'` (beat-driven showcase) | `'reads'` (quiet reading / silent essay)
  - `continuity`: `'chaptered'` | `'one-shape'` (single evolving core diagram/hero) | `'journey'` | `'morph-chain'` (`shape-morph` across beats) | `'cut-on-beat'`
  - `register`: `'editorial'` | `'clean'` | `'handmade'` | `'kinetic'`
  - `textPolicy`: `'in-world'` | `'hero'` | `'none'`
- Optional **Reference Style Clone**: pass `referenceImages: ['ref1.png', ...]` + `cloneStyleId` + `cloneStyleName` to extract authentic palette, ground polarity, and contrast rules into your user library (`~/.clickvideo/styles/`) without mutating the 9 built-in styles.

### Step B — Capture Real Webpage / Desktop Evidence (`web_capture`, `desktop_capture`)
- Capture real DOM pages at Retina resolution (`action: "pack"`, `privacyMode: "public-site" | "authenticated"`, `declutter: true`, `targets`, `interactions`).
- Inspect captured PNGs before authoring scene code so camera boxes and annotations match real pixel geometry.
- For native continuous screen recordings (`video-clip` with `eventsSrc`), run `project_configure(telemetryPlan={ mode: "zoom-and-ramp", defaultScale: 1.6, idleThresholdMs: 2400, idleRate: 3.0 })`.

### Step C — Story Governance, Spoken Copy & Audio Sync (`production_plan`, `voice_produce`)
- Author the brief anchors (`thesis`, `endingTakeaway`, `coreMetaphor`, `outOfScope`, `spokenTerms`, `mustInclude`, `mustAvoid`) and per-block metadata (`role`, `question`, `visualAnchor`, `breathAfterMs`, `designedHolds: [{ startMs, endMs, reason }]`) per `clickvideo-story`.
- Run `production_plan({ projectPath, auditScript: true })` (or `clickvideo script-audit`) to catch opening clichés, AI-slop phrasing, undefined acronyms, `mustAvoid` leakage, or long clauses (`> 22` CJK chars) before synthesizing voiceovers.
- Synthesize TTS (`voice_produce` with `blocks`, `cast`, `synthesize: true`, `alignTimeline: true`) **or** record in a single natural human take and split retakes automatically via `voice_produce({ projectPath, action: "split_take", audioPath, transcriptWords })` (keeps the **last clean take** per block).
- Apply non-destructive **Edit-by-Transcript** cuts anytime via `project_configure(transcriptCuts={ mode: "toggle" | "clear" | "replace", ... })` or Studio ScriptPanel word pills.

### Step D — Author Scenes & Transitions (`scene_upsert`)
- Compose `scenes/*.html` using `cv/kit` physics (`registerPhysics`, `springSum`, `onTwos`, `childLag`, `anticipationCurve`, `shapeMorphProgress`) and `cv/web-stage`, deriving every background/stroke/accent color from `context.style.activeGround` tokens.
- Use `transition: { type: "shape-morph", durationMs: 520 }` between continuous beats when `continuity` calls for morphing geometry, and declare intentional pauses via `script.blocks[].designedHolds` instead of fake camera jitter.

### Step E — Fast Preview, Human Pins, Blind Critic & Publish Pack
1. **Plan & Preview**:
   - `production_gate({ projectPath, checkpoint: "plan", ..., confirmed: true })` -> reviews `production/script-review.md` and locks storyboard.
   - `render_deliverable({ projectPath, target: "sample_html" })` (or `clickvideo sample <dir>`) -> produces a portable 20s HTML scrubber preview for quick timing checks.
   - Studio 2.0 `Preview` hot-patches edits in place via `window.__CV_STAGE__.patch(input)` (`POST /v1/stage-sessions/:id/sync`), supports direct canvas redaction resize/draw + `0.82H` safe-zone toggle + pin/rect review annotations (`reviewNotes`), and opens a dedicated `QaReview` workspace.
   - Inspect user pins via `project_inspect({ projectPath, action: "review_notes" })` and mark completed fixes via `project_configure({ projectPath, resolveReviewNoteId })`.
2. **Surgical Fixes Without Full Re-Renders**:
   - Re-render a single slice via `render_deliverable({ target: "video", clipRange: [startMs, endMs], motionBlurSamples: 4 })`.
   - Swap fixed voice/score audio onto an existing MP4 in seconds via `render_deliverable({ target: "remux_audio", videoPath })`.
3. **Final Release + Clean-Context Blind Critic + Publish Pack**:
   - Run `production_gate({ projectPath, checkpoint: "release", render: true, preset: "master", motionBlurSamples: 4, deliveredQa: true, outputPath, withCover: true, confirmed: true })` -> produces `hook_sheet.png`, `phone_360_sheet.png`, `critic_pack.json`, `project-snapshot.md`, and master MP4.
   - Run Clean-Context Blind Critic QA (`references/critique-rubric.md`) + `inspect_visuals({ projectPath, kind: "audio_audit", spectrogram: true })` -> export `render_deliverable({ projectPath, target: "publish_pack", videoPath })` (`captions.srt`, `chapters.txt`, `publish.md`).

## CLI Shortcuts (`clickvideo` / `node packages/engine/cli.mjs`)
- `setup` / `init` / `mcp-config` — Install Playwright/FFmpeg deps, scaffold project, print MCP client config.
- `snapshot <dir>` / `script-audit <dir>` / `telemetry <dir>` — Generate compact context, audit anti-drift script, plan telemetry zoom + speed-ramps.
- `sample <dir>` / `publish-pack <dir>` — Export interactive 20s HTML player or publish sidecars.

## Progressive References
- `references/archetype-repo-launch.md`
- `references/archetype-saas-demo.md`
- `references/archetype-tech-explainer.md`
- `references/archetype-raw-take-polish.md`
- `references/critique-rubric.md`
- `references/cold-read-protocol.md`
- `references/storyboard-template.md`
- `references/voice-first-sop.md`
