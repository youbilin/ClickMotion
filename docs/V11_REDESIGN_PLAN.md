# ClickVideo V11 Architecture Redesign Plan — Anti-Drift Scripts, Per-Film Dials & Craft Engine

**Status:** Completed M0 -> M5 on `main` (`1907a35`, `e56c3d2`, `9268124`, `5a59a4e`, `7f18d87`, plus M5 MCP/Skills sync)  
**Scope:** Structural redesign replacing rigid one-size-fits-all constraints and house-template sameness with principled script anti-drift governance, dial-coupled timelines, true delivered-pixel/audio QA, studio motion physics, cross-scene shape continuity, reference-to-style cloning, and one-take voice retiming — while keeping **zero root npm dependencies**, **12 MCP v3 tools**, **9 built-in styles**, and **5 modular ClickVideo Agent Skills**.

---

## 1. Root Causes Diagnosed (V10 + Open-Source Opus 5.5 Benchmark Study)

Distilled from our V10 real-world production runs and six open-source Claude Opus 5.5 video-agent repositories (`win4r/video-director`, `tuzhechen2005/opus-video-skills`, `cth9191/animate`, `HeyChengC/vibe-knowledge-film`, `RohanRatwani/explainer-video-opus-5.5`, `GODGOD126/opus-5-5-86-styles-in-motion`):

1. **Template Sameness Overriding Subject Identity**:
   - Repeating the same HUD header chrome, rounded cards, and presets makes distinct domains look structurally identical underneath.
   - Real-browser interactive capture is ClickVideo's strongest differentiator and must serve as a clean, borderless, style-faithful visual ingredient rather than forcing every explanation into fixed preset frames.
2. **Misplaced Engine Rigidity vs. Unchecked Visual Blind Spots**:
   - `M-MOT-02/03` previously banned intentional reading holds ("fast actions, slow meanings"), forcing artificial constant camera wobble just to pass QA.
   - `production-checks.mjs` fixed one rigid pacing/camera grammar across all genres, while `redactMetadata()` mutated IPv4 literals inside `scene.props` *after* `sceneFingerprint()`, causing spurious G6 preflight failures.
   - Meanwhile, Canvas2D scenes bypassed `M-TXT-*` and `M-PAL-01`, and no post-render check inspected the delivered MP4's actual frame-0 pixels, mobile 360px legibility, black/flash artifacts, or pre-payoff audio silence/peak envelope.
3. **Unguarded Spoken Narration Drift**:
   - `brief.mustAvoid` was validated for type but **never enforced** inside `checkScript()`.
   - `brief.mustInclude` was checked only on the hidden `facts` ledger rather than on the spoken narration viewers hear.
   - `jargon.mjs` relied on a static 19-term list instead of dynamic acronym/term detection, and `script.blocks` lacked structural anchors (`role`, `question`, `visualAnchor`, `breathAfterMs`, `thesis`, `endingTakeaway`, `coreMetaphor`, `outOfScope`, `spokenTerms`).
4. **Slow Render Iteration & Isolated Sandbox Scenes**:
   - Fixing one line required waiting through a full render; no lightweight portable 20s HTML sample player existed prior to MP4 export; scenes lacked a `shape-morph` continuity bridge; and human voice recordings lacked automatic multi-retake splitting (`split-take`).

---

## 2. Non-Negotiable Invariants

| Invariant | Constraint |
|---|---|
| Root `package.json` | `dependencies: {}`, `devDependencies: {}` (all libs in `packages/engine/package.json`) |
| MCP v3 surface | Exactly `12` tools in `V3_TOOLS` (`tests/v9-mcp-streamline.test.mjs`) |
| Built-in style count | Exactly `9` built-in styles in `packages/visual-skills/styles/` (cloned styles saved in `configDir/styles/`) |
| Canonical skill roster | `5` skills in `SKILL_NAMES`: `clickvideo-workflow`, `clickvideo-story`, `clickvideo-style`, `clickvideo-motion`, `clickvideo-sound` |
| Backwards compatibility | Existing V4–V10 production tests and `npm run check` stay green |

---

## 3. Milestones & Architecture Contracts

### M0 — V11 Redesign Blueprint
- Deliverable: [`docs/V11_REDESIGN_PLAN.md`](V11_REDESIGN_PLAN.md) (`1907a35`) committed and pushed to `origin/main`.

### M1 — Script Anti-Drift Governance, Per-Film Dials & `preflightHash` Root Fix
- **Brief V11 Schema** (`packages/core/model.js`, preserved in `normalizeBrief()` & `briefArtifact()`):
  - `thesis`, `endingTakeaway`, `coreMetaphor`, `outOfScope[]`, `spokenTerms[]`, `mustInclude[]`, `mustAvoid[]`, `strictScriptCoverage`, and `dials: { clock, continuity, register, textPolicy }`.
- **Script Block V11 Schema** (`normalizeScript()`):
  - `role` (`hook | pain | tour | mechanism | contrast | turn | action | callback | outro | bridge`), `question`, `visualAnchor`, `breathAfterMs`, `designedHolds: [{ startMs, endMs, reason }]`.
- **Dynamic Jargon & Governance Auditor** (`packages/engine/jargon.mjs`, `packages/engine/script-audit.mjs`):
  - Enforces `mustAvoid`/`outOfScope` bans in spoken narration, validates `spokenTerms` + `mustInclude` spoken coverage, flags opening cliché greetings & AI-slop filler phrases, flags oversized spoken clauses (`>22` CJK chars), scans domain acronyms dynamically beyond the static dictionary, and generates `production/script-review.md` at `G2`.
- **Dial-Aware Storyboard & Motion Checks** (`packages/engine/production-checks.mjs`, `packages/engine/render/stage-composer.mjs`):
  - Honors `dials.clock` (`voice | music | reads`), `dials.continuity` (`chaptered | one-shape | journey | morph-chain | cut-on-beat`), `dials.register` (`editorial | clean | handmade | kinetic`), and `dials.textPolicy` (`in-world | hero | none`).
  - Exempts explicitly declared `designedHold` / `designedHolds` intervals from artificial freeze penalties (`M-MOT-02` / `M-MOT-03`).
- **`preflightHash` Root Fix** (`packages/engine/production.mjs`):
  - Normalize `redactMetadata(scene.props)` before computing `sceneFingerprint()` so public IPv4/URL redaction never desynchronizes disk hashes.
- **Verification (`e56c3d2`)**: `tests/v11-script-dials.test.mjs` + V6/V8/V9/V10 regressions + `npm run check` passed.

### M2 — True-Pixel Delivered Video QA & Audio Dynamics Envelope
- **Delivered MP4 Pixel Auditor** (`packages/engine/render/pixel-qa.mjs`):
  - Generates `hook_sheet.png` (0–3s muted feed readability across `[0, 0.5, 1.0, 1.5, 2.2, 3.0]s`), `phone_360_sheet.png` (360px mobile-width legibility strip sampled strictly inside each scene, never on cut boundaries), scans for blank frame 0, unexpected black frames, single-frame luminance/MAE flashes, and unplanned freezes outside `designedHolds`, and emits clean `critic_pack.json`.
- **Audio Dynamics Envelope Analyzer** (`packages/engine/render/audio-audit.mjs`):
  - Adds sliding 100ms RMS envelope metrics: `loudest100msMs`, `nonVoicePeakMs`, detected `silenceSpans` (`>= 400ms`), `hasPreHeroBreath`, and `dynamicSpreadDb` exposed on `auditProjectAudio().metrics.dynamics`.
- **Verification (`9268124`)**: `tests/v11-pixel-audio-qa.test.mjs` + audio tests + `npm run check` passed.

### M3 — Motion Craft Physics, Subframe Motion Blur, Clip/Remux Fast Iteration & 20s HTML Sample Player
- **Studio Choreography Primitives** (`packages/scene-runtime/kit/choreo.js`):
  - `REGISTER_PHYSICS` / `registerPhysics()`, closed-form `springSum()`, `onTwos()`, `childLag()`, `anticipationCurve()`, and `shapeMorphProgress()`.
- **Subframe Motion Blur & Clip Slice / Stream-Copy Audio Remux** (`packages/engine/render/dom-workers.mjs`, `stage-composer.mjs`, `segment-cache.mjs`):
  - `motionBlurSamples` (`1..8`) + `shutterAngle` deterministic subframe averaging in DOM renders.
  - `clipRange: [startMs, endMs]` slice rendering and `remuxAudio()` (`-c:v copy` instant audio replacement).
- **Portable 20s HTML Sample Player** (`packages/engine/render/sample-player.mjs`):
  - Exports zero-absolute-path portable HTML directory with scrubber, `?t=` freeze-frame query param, playback speed toggle, keyboard shortcuts, and preloaded local assets.
- **Verification (`5a59a4e`)**: `tests/v11-motion-blur-sample.test.mjs` + cache/craft tests + `npm run check` passed.

### M4 — Cross-Scene `shape-morph`, Reference-to-Style Cloning, One-Take Voice `split-take` & Publish Pack
- **`shape-morph` Continuity Transition & Theme-Faithful `iris`** (`packages/core/model.js`, `packages/scene-runtime/stage.js`, `packages/visual-skills/genres/*/genre.json`):
  - Adds `'shape-morph'` anchored transition + fixes hardcoded cyan in `iris` to honor active style accent.
- **Reference-to-Style Cloning** (`packages/engine/style-clone.mjs`):
  - Extracts dominant ground/surface/ink/accent tokens + register heuristics from reference images (`measureReferenceStyle`, `cloneStyleFromReferences`) saved via `importUserStyleSkill()` plus `renderStyleCompareSheet()` 16:9 side-by-side Look Proof compositor.
- **One-Take Voice Retake Splitter** (`packages/engine/ai-router/split-take.mjs`):
  - Matches a single read-aloud recording against `script.blocks` keeping only the **final clean take** of each sentence (`splitVoiceTakeToBlocks`, `applySplitTakeToProject`) and re-aligns timeline scenes cleanly.
- **Publishing Package** (`packages/engine/render/deliverables.mjs`):
  - `exportPublishPack()` outputs `captions.srt`, `chapters.txt`, and `publish.md`.
- **Verification (`7f18d87`)**: `tests/v11-continuity-clone-publish.test.mjs` + style/bridge tests (12/12) + `npm run check` passed.

### M5 — MCP v3 Sync, Agent Skills Overhaul, Cross-Agent Sync & Full Regression
- Extend existing 12 MCP tools (`mcp/v3-tools.mjs`) with V11 actions/parameters (`dials`, `referenceImages`, `auditScript`, `motionBlurSamples`, `clipRange`, `deliveredQa`, `split_take`, `delivered_qa`, `style_compare`, `sample_html`, `remux_audio`, `publish_pack`).
- Rewrite all 5 canonical `packages/visual-skills/skills/clickvideo-*/SKILL.md` guides and sync across `.claude`, `.codex`, `.gemini`, and `.agents` via `node scripts/install-skills.mjs`.
- Update `docs/MCP.md`, `docs/UPGRADE_STATUS.md`, and `tests/v11-mcp-sync.test.mjs`, verify full `npm run test` + `npm run check`, and sync M5 to `origin/main`.
