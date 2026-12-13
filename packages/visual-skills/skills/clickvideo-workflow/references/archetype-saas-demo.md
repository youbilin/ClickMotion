# Archetype Playbook: SaaS Product Demo (`saas-demo`)

Use this playbook for B2B/creator web apps, Chrome extensions, dashboards, and interactive workflows where viewers need to see authentic product UI working end-to-end without clutter, PII leaks, or zoomed-out unreadable chrome.

## 1. Recommended Defaults & Dials
- **Genre & Mode**: `genreId: "product-demo"`, `mode: "streamlined"`
- **Dials (`project_configure.dials`)**:
  - `clock: "voice"` (driven by narration timestamps and `[cue:id]` anchors)
  - `continuity: "morph-chain"` (use `transition: { type: "shape-morph", durationMs: 520 }` across multi-step UI state transitions when focus anchors carry across beats)
  - `register: "clean"` or `"kinetic"` (clean anticipation curve + crisp spotlight focus)
  - `textPolicy: "in-world"` (or `"none"` where UI speaks directly; let the product UI carry the meaning)
- **Privacy First**: Always capture authenticated dashboards with `web_capture({ privacyMode: "authenticated", declutter: true })` and verify PII redaction boxes directly on canvas in Studio 2.0 `Preview` (`Shift+Drag` redaction rectangles over emails, tokens, or account names).

## 2. Beat Architecture (60–90s)
1. **0–5s Value Claim (`role: "hook"`)**: Hero product frame already populated at `t = 0ms` showing the signature workflow result before backing up to step 1.
2. **5–40s Guided Workflow (`role: "tour"` -> `role: "mechanism"`)**:
   - Capture semantic 16:9 viewport (`1440x810@2x`) packs with normalized DOM `targets` ROIs and clean element `crop`s.
   - Use 1–2 focused camera clusters (`scale` 1.35–1.75) per step + subtle callouts, never micro-panning on every mouse move.
   - Declare `script.blocks[].designedHolds` (`[{ startMs, endMs, reason }]`) right on key button clicks and state changes so eyes lock onto cause -> effect.
3. **40–65s Result & Edge Advantage (`role: "contrast"`)**: Contrast the slow manual baseline against the 1-click workflow outcome; verify bottom-18% caption safe zone (`0.82H` toggle in Studio).
4. **65–80s CTA Payoff (`role: "outro"`)**: Leave 400–600ms breathing pause (`breathAfterMs`) before the final `brief.endingTakeaway`.

## 3. Fast Polish & Handoff
- Swap BGM or tweak ducking without re-encoding pixels using `render_deliverable({ projectPath, target: "remux_audio", videoPath })`.
- Pull compact context anytime via `project_inspect({ projectPath, action: "snapshot" })` (`production/project-snapshot.md`) instead of loading large raw timeline JSON.
- Finish with Clean-Context Blind Critic audit (`phone_360_sheet.png` legibility check is critical for SaaS UI text) and `publish_pack`.
