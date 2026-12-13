---
name: clickvideo-workflow
description: ClickVideo V11 production workflow for the 12-tool v3 MCP & 3-checkpoint delivery (plan -> preview -> release), per-film dials, anti-drift script governance, reference style cloning, semantic 16:9 web captures, 20s HTML sample player, clipRange/remuxAudio iteration, delivered-pixel QA, and publish packs.
---

# ClickVideo Production Workflow (V11 Studio Pipeline)

Use this workflow whenever creating a product demo, technical explainer, software walkthrough, or visual essay in ClickVideo. Keep all project workspaces (`<workspaceDir>`) outside the source repository (for example, `~/Documents/ClickVideo/<slug>`).

## 1. Core Principles

1. **High-Cohesion 12-Tool v3 Surface**: Use the 12 core v3 MCP tools (`project_inspect`, `project_configure`, `production_plan`, `production_gate`, `web_capture`, `desktop_capture`, `scene_upsert`, `media_assets`, `voice_produce`, `inspect_visuals`, `render_deliverable`, `cover_studio`). Never invent external scripts or commit demo workspaces inside `click-demo-ext`.
2. **Design From Project Identity, Never Rigid Templates**: Configure **Per-Film Dials** (`dials: { clock, continuity, register, textPolicy }`) and optionally clone an existing visual aesthetic from 1–4 reference frames (`referenceImages`) rather than forcing every topic into generic dark tech-blue cards.
3. **Real Web Capture as a Clean Visual Ingredient**: Capture high-resolution DOM regions & interactions (`web_capture` with `action: 'pack'`), then compose borderless or style-matched hybrid shots via `cv/web-stage` + `cv/kit` — never repetitive cookie-cutter browser bezels everywhere, and never static 5-second screenshots without purposeful motion or clear `designedHolds`.
4. **Anti-Drift Scripts & Fast Visual Iteration**: Audit spoken scripts early (`production_plan(auditScript=true)` / `production/script-review.md`), preview timing interactively with `render_deliverable(target='sample_html')` or `clipRange` slices, swap audio without re-rendering via `remux_audio`, and verify the delivered MP4 pixels before release.

## 2. End-to-End V11 Pipeline

### Step A — Create, Style & Dial In the Project (`project_configure`)
- Set `create: true`, `workspaceDir`, `title`, `genreId`, `mode: 'streamlined'`, `aspectRatio: '16:9'`, captions, and Score Engine BGM (`score` / `bgmTrackId`).
- Set V11 **Per-Film Dials** matching the film's medium:
  - `clock`: `'voice'` (default spoken explainer) | `'music'` (beat-driven showcase) | `'reads'` (quiet reading / silent essay)
  - `continuity`: `'chaptered'` | `'one-shape'` (single evolving core diagram/hero) | `'journey'` | `'morph-chain'` (`shape-morph` across beats) | `'cut-on-beat'`
  - `register`: `'editorial'` | `'clean'` | `'handmade'` | `'kinetic'`
  - `textPolicy`: `'in-world'` | `'hero'` | `'none'`
- Optional **Reference Style Clone**: pass `referenceImages: ['ref1.png', ...]` + `cloneStyleId` + `cloneStyleName` to extract authentic palette, ground polarity, and contrast rules into your user library (`~/.clickvideo/styles/`) without mutating the 9 built-in styles.

### Step B — Capture Real Webpage Packs When Needed (`web_capture`)
- Capture real DOM pages at Retina resolution (`action: 'pack'`, `privacyMode: 'public-site' | 'authenticated'`, `declutter: true`, `targets`, `interactions`).
- Inspect captured PNGs with `read_file` before writing scene code so camera boxes and annotations match real pixel geometry.

### Step C — Story Governance, Spoken Copy & Audio Sync (`production_plan`, `voice_produce`)
- Author the V11 brief anchor (`thesis`, `endingTakeaway`, `coreMetaphor`, `outOfScope`, `spokenTerms`, `mustInclude`, `mustAvoid`) and per-block metadata (`role`, `question`, `visualAnchor`, `breathAfterMs`, `designedHolds`) per `clickvideo-story`.
- Run `production_plan({ projectPath, auditScript: true })` to catch opening clichés, AI-slop phrasing, undefined acronyms, `mustAvoid` leakage, or long clauses (`> 22` CJK chars) before synthesizing voiceovers.
- Synthesize TTS (`voice_produce` with `blocks`, `cast`, `synthesize: true`, `alignTimeline: true`) **or** record in a single natural human take and split retakes automatically via `voice_produce({ projectPath, action: 'split_take', audioPath, transcriptWords })` (keeps the **last clean take** per block).

### Step D — Author Scenes & Transitions (`scene_upsert`)
- Compose `scenes/*.html` using `cv/kit` physics (`registerPhysics`, `springSum`, `onTwos`, `childLag`, `anticipationCurve`) and `cv/web-stage`, always deriving every background/stroke/accent color from `context.style.activeGround` tokens.
- Use `transition: { type: 'shape-morph', durationMs: 520 }` between continuous beats when `continuity` calls for morphing geometry, and declare intentional pauses via `designedHolds` instead of fake camera jitter.

### Step E — Fast Preview, Delivered Pixel QA, Release & Publish Pack
1. **Plan & Preview**:
   - `production_gate({ projectPath, checkpoint: 'plan', ..., confirmed: true })` -> reviews `production/script-review.md` and locks storyboard.
   - `render_deliverable({ projectPath, target: 'sample_html' })` -> produces a portable 20s HTML scrubber preview for quick human timing checks (`?t=` freeze-frame inspection).
   - `production_gate({ projectPath, checkpoint: 'preview', confirmed: true })` + `inspect_visuals({ projectPath, kind: 'keyframes' })` (and `kind: 'style_compare'` when cloning a reference look).
2. **Surgical Fixes Without Full Re-Renders**:
   - Re-render a single problem slice with `render_deliverable({ target: 'video', clipRange: [startMs, endMs], motionBlurSamples: 4 })`.
   - Swap fixed voice/score audio onto an existing MP4 in seconds via `render_deliverable({ target: 'remux_audio', videoPath })`.
3. **Final Release + True-Pixel Audit + Publish Sidecars**:
   - Run `production_gate({ projectPath, checkpoint: 'release', render: true, preset: 'master', motionBlurSamples: 4, deliveredQa: true, outputPath, withCover: true, confirmed: true })` — renders master MP4, runs true-pixel QA (`hook_sheet.png`, `phone_360_sheet.png`, zero blank frame 0 / unplanned freezes / black/flash artifacts, `critic_pack.json`), and builds the cover.
   - Run `inspect_visuals({ projectPath, kind: 'audio_audit' })` (inspect LUFS + 100ms dynamics envelope) and export sidecars via `render_deliverable({ projectPath, target: 'publish_pack', videoPath })` (`captions.srt`, `chapters.txt`, `publish.md`).
