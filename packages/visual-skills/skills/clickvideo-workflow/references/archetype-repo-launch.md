# Archetype Playbook: Repo Launch (`repo-launch`)

Use this playbook when launching an open-source repository, developer CLI, SDK, or local-first tool where credibility depends on real terminal/browser proof, zero hype, and fast onboarding inside 45–75 seconds.

## 1. Recommended Defaults & Dials
- **Genre & Mode**: `genreId: "product-demo"` or `"tech-explainer"`, `mode: "streamlined"`
- **Dials (`project_configure.dials`)**:
  - `clock: "music"` (or `"voice"` when narrated)
  - `continuity: "cut-on-beat"` (or `"morph-chain"` between closely coupled architecture stages)
  - `register: "kinetic"` (punchy micro-snaps, crisp `springSum` physics, zero mushy ease)
  - `textPolicy: "in-world"` (high-signal CLI flags, repo path, 1-line outcome rendered in-scene; never paragraph cards)
- **Style & Ground Rotation**: Clone the repo README/website palette via `project_configure({ referenceImages: [...], cloneStyleId })`, or pair `editorial-paper`, `cyber-terminal`, or `obsidian-glass` with `groundVariant` (`'auto' | 'primary' | 'alt' | 'contrast' | 'accent'`) across adjacent scenes.

## 2. Beat Architecture (45–70s)
1. **0–5s Hook (`role: "hook"`)**: Show the broken pain OR live CLI result in Frame 0 (`>= 1.5%` silhouette separation, zero blank build-in). Ban `"In today's..."` / `"Meet X"` cliches. State the concrete command or before/after delta immediately.
2. **5–18s Mechanism Proof (`role: "mechanism"` / `role: "tour"`)**: Real DOM capture via `web_capture({ action: "pack", declutter: true })` or native terminal/app capture via `desktop_capture`, wrapped in borderless `cv/web-stage` + `script.blocks[].designedHolds` (`[{ startMs, endMs, reason }]`) at click/output beats. If continuous screen video (`video-clip`) is captured, run `project_configure({ telemetryPlan: { mode: "zoom-and-ramp", defaultScale: 1.6 } })` so dead air speeds up (`video-clip.speedRamps`) and dense typing/clicks get smooth Z1 zooms.
3. **18–35s Architecture / Differentiation (`role: "mechanism"` / `role: "contrast"`)**: 1–2 concise `cv/kit` system/pipeline diagrams synced to `[cue:id]` tags, keeping `< 20` visual tokens on screen and zero bottom-18% (`y >= 0.82H`) text.
4. **35–55s One-Command Quickstart (`role: "action"` -> `role: "outro"`)**: Copyable install/run snippet + real repo URL + crisp `brief.endingTakeaway`.

## 3. Iteration & QA Loop
1. Run `production_plan({ projectPath, auditScript: true })` before synthesis.
2. Preview rapidly via `render_deliverable({ projectPath, target: "sample_html" })` (or `clickvideo sample <dir>`) and share in Studio 2.0 zero-flicker preview.
3. Have a human reviewer pin canvas fixes directly in Studio 2.0 (`reviewNotes`), inspect them via `project_inspect({ projectPath, action: "review_notes" })`, apply fixes, and close via `resolveReviewNoteId`.
4. Run `production_gate({ projectPath, checkpoint: "release", deliveredQa: true, ... })` and execute the **Clean-Context Blind Critic Protocol** on `hook_sheet.png` and `phone_360_sheet.png` before running `render_deliverable({ projectPath, target: "publish_pack" })`.
