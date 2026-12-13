# 10-Point Multimodal Critique Rubric

Score every inspected scene Contact Sheet, Transition Strip, and Audio Spectrogram from 1–10:

1. **Clarity & Hierarchy (0–2)**: Can a viewer read the main claim in 1.5s on a phone screen?
2. **Mechanism Vitality (0–2)**: Does the middle 30%–85% show live progression rather than frozen PPT text?
3. **Cue & Beat Sync (0–2)**: Do visual peaks land within `< 150ms` of `[cue:id]` and musical beats?
4. **Layout, Contrast & Safe Zone (0–2)**: Zero overflow, zero bottom-18% caption overlap, WCAG contrast >= 4.5:1, zero empty first frame (`t = 0ms`).
5. **Transitions & Soundscape (0–2)**: Smooth focus continuity on transition strips, `deep-dive` 3–6 dB calmer than `lead`, zero noise whoosh spam, SNR >= 7 dB, LUFS within `[-16, -12]`.

**Repair Rule**: Any scene scoring `< 8/10` or containing any audit `ERROR` must list its worst 3 defects, fix them, and re-run `inspect_visuals(kind="motion_audit")` / `inspect_visuals(kind="audio_audit")` before final render.

---

## Clean-Context Blind Critic Protocol (V12)

Authoring agents suffer from confirmation bias because they already know what a scene or line *intended* to say. Before clearing `production_gate(checkpoint="release")`, ALWAYS run a **clean-context Blind Critic** pass (fresh subagent/session that has NEVER seen the authoring reasoning or `scenes/*.html` comments):

1. **Allowed Critic Inputs ONLY** (delivered pixels & compact QA sheets):
   - `production/hook_sheet.png` (frames at `0s`, `1.5s`, `3.0s`, `5.0s`)
   - `production/phone_360_sheet.png` (360px-wide mobile legibility contact sheet)
   - `production/critic_pack.json` (delivered frame metrics + audio 100ms dynamics summary)
   - `production/script-review.md` & `production/project-snapshot.md`
2. **4 Mandatory Cold-Viewer Tests**:
   - **Test A (`t = 0ms` / 1.5s Hook)**: Without prior context, can the critic state the exact concrete claim in one sentence from `hook_sheet.png` alone? If "looks generic" or frame `0s` is blank/logo-only -> FAIL.
   - **Test B (`360px` Phone Readability)**: Inspecting `phone_360_sheet.png`, is every headline/metric legible with WCAG contrast >= 4.5:1? -> FAIL if tiny dashboard text or faded secondary labels vanish.
   - **Test C (`0.82H` Bottom Safe Zone)**: Does ANY UI element, diagram footer, or button collide with the bottom 18% (`y >= 0.82H`) caption zone? -> FAIL if collision exists.
   - **Test D (Cut / Audio Seam)**: Any dead-air trough, clipped transient, abrupt cut without transition/hold, or jargon leak in `script-review.md`? -> FAIL if present.
3. **Human-in-the-Loop Defect Loop**:
   - Record failing findings directly on canvas via `project_configure(reviewNote={ sceneId, timeMs, rect, text, author: "blind-critic" })` (or read Studio user pins via `project_inspect(action="review_notes")`).
   - Patch scene/script/dials -> test rapidly via `render_deliverable(target="sample_html")` or `clipRange` / `remux_audio` -> resolve fixed notes (`resolveReviewNoteId`) -> re-run `production_gate(checkpoint="release", deliveredQa=true)` until Critic scores >= 8/10 with zero `ERROR`s.
