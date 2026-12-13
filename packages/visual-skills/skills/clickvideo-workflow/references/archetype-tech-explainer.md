# Archetype Playbook: Technical Explainer (`tech-explainer`)

Use this playbook for deep engineering walkthroughs, protocol/architecture breakdowns, benchmarks, algorithms, and system diagrams where clarity, analogy, and progressive causal reveal matter most.

## 1. Recommended Defaults & Dials
- **Genre & Mode**: `genreId: "tech-explainer"`, `mode: "streamlined"`
- **Dials (`project_configure.dials`)**:
  - `clock: "voice"`
  - `continuity: "morph-chain"` or `"one-shape"` (`transition: { type: "shape-morph", durationMs: 520 }` across state stages so nodes stay visually anchored)
  - `register: "editorial"` (measured cadence, deliberate `designedHolds` on labels & curves, restrained musical SFX)
  - `textPolicy: "in-world"` or `"hero"` (concise architectural callouts where pure diagrams cannot disambiguate)

## 2. Anti-Drift & Jargon Governance
- Before writing scenes, lock `brief` anchors (`project_configure` / `production_plan({ projectPath, brief })`):
  - `thesis`: Single falsifiable architectural insight.
  - `endingTakeaway`: Concrete rule or mental model viewers apply afterward.
  - `coreMetaphor` & `analogyMap`: Ground abstract protocol terms before introducing symbols.
  - `mustInclude` / `spokenTerms`: Concrete benchmarks, filenames, or protocol names from ground-truth sources.
  - `mustAvoid` / `outOfScope`: Banned opening cliches and unverified superlatives.
- Give EVERY script block `role` (`'hook' | 'pain' | 'tour' | 'mechanism' | 'contrast' | 'turn' | 'action' | 'callback' | 'outro' | 'bridge'`), `question`, `visualAnchor`, and `breathAfterMs`.
- Run `production_plan({ projectPath, auditScript: true })` (or `clickvideo script-audit <dir>`) to catch unexplained acronyms, missing `visualAnchor`, or vague filler before voice synthesis.

## 3. Visual Construction Rules
- Never ship "PPT header walls" (centered title + 3 static bullets). Build causal mechanisms in `scenes/*.html` with `cv/kit` (`springSum`, `anticipationCurve`, `shapeMorphProgress`) or 2.5D/3D assemblies (`cv/stage`, `three`, `d3-shape`), colored from `context.style.activeGround`.
- Use **Energy Contrast**: mark core explanation scenes `energyLevel: "deep-dive"` so the Score Engine drops backing energy by 3–6 dB compared to `"lead"` hooks and `"climax"` / `"outro"` payoffs.
- Test subtle edits with `clipRange: [startMs, endMs]` during iteration rather than re-rendering the entire timeline.

## 4. Verification
- Check `inspect_visuals({ projectPath, kind: "motion_audit" })` + `inspect_visuals({ projectPath, kind: "audio_audit", spectrogram: true })` (verify 100ms dynamics SNR >= 7 dB and LUFS in `[-16, -12]`).
- Run `production_gate({ projectPath, checkpoint: "release", deliveredQa: true, ... })` + Clean-Context Blind Critic on `hook_sheet.png`, `phone_360_sheet.png`, and `script-review.md`.
