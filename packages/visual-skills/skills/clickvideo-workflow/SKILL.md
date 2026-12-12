---
name: clickvideo-workflow
description: ClickVideo production workflow for desktop/browser recordings, story research, narration, storyboard with visual engineering blueprints (G3/G4 lookdev/1), precision 2D/3D scene authoring, on-demand geo/3D modeling, shot review, measured QA and reviewed MP4 delivery.
---

# ClickVideo Production Director

## Start with the read-only director

For a new request call `plan_production` with `request` verbatim (omit secrets) and `requirements` only for explicit constraints. Interpret negation and context. Put hypotheses in `interpretation` with `audience`, `outcome`, `scope` and ordered `workflow` entries `{action,kind,result,access}` for real tasks. Mark access `available`, `unknown` or `blocked`. Use `purposes` for explicit source choices. Inspect `materials` and resolve `nextQuestion` first. Replan as needed. Carry confirmed `outcome`, `purposes`, `workflow` (omit access) and ordered `captureGoals` from `proposal` into G0. Suggestions never imply approval. If tools are missing, reconnect the workspace MCP.

Compare `directions`, supply known `research` entries `{claim,source}` and resolve `unverified` separately from recording permission and observed results. New workspaces can opt in with `creative: "creative/1"` at creation. Read `gate_status.creative` and `next.pending`. Use `update_creative_decision` with the latest `expectedRevision` and a note to propose, select or withdraw each choice separately. Select or withdraw only with explicit user confirmation. Match duration, direction and any selected style at G0. Before G2 bind content beats to `blockIds`, `factRefs`, `minMs` and `maxMs`. Check every shot's `beatId` and duration at G3. After changes review `rewriteBlockIds` and stale decisions. Keep gate approvals separate.

### Capture, review and preview

- Once a native take starts, call `desktop_flow` with the live `sessionId`, confirmed `scope` and the available steps of that mode. On `perform`, execute `current` using the authorized app tool or operator. Report `flowId`, `index`, `visible` and a short `observation` without private data. On `await-capture`, poll with `sessionId` alone. The stored observation advances when a new step arrives. If the wait persists, check the recorder. On `inspect-before-retry`, verify the application state before deciding whether to retry. Never repeat an external action just to obtain a frame. On `request-help` stop and ask the operator. After `stop-and-review` save the recording and inspect it. Flow progress lasts for the current MCP process.
- After G0 machine checks, use `render_capture_preview` with the current revision and `privacyReviewed: true` only after local inspection. This is for capture-only timelines without webcam. Keep the DRAFT mark. Document screenshots show guidance, not proof that an operation succeeded.
- After reviewing a G3 shot, use `rework_production_shot` with its revision, shot ID and specific issue. For a code scene include all three reviewed `hashes`, a complete revised `source` and all required assets. Inspect the returned frames across all 5 Look-Dev craft dimensions for the original issue. Keep `checkpointId` for rollback. On `recapture` return to recording. Do not treat any visual change as a pass.
- For reuse, pass selected `projectPaths` to `search_project_assets`. Review the individual source and license in `copies`. Only after checking privacy and usage rights call `reuse_project_asset` with `rightsConfirmed: true`, both project revisions, source path and digest. Place the resulting local file deliberately. Never relabel it as a new recording.
- Use `desktop_recording` on updated ClickVideo Desktop. Check `status` first. When idle open `selector` for `window`, `display` or `region`. The user confirms mode, scope and audio. The user or an authorized application-control tool operates the target apps. Read `status` again and bind `pause`, `resume`, `result` or `stop` to the returned active `sessionId`. `result` queues a step only. Check status after timeouts before taking further action. Verify the saved `projectPath` after stop.
- Inspect `list_project_assets` using `nextOffset` as the next offset (supports `image`, `video`, `audio`, `model`, `geo`, `events`). Resolve `missing` or `changed` files. Only call `document_project_asset` with a verified `source` and `license` plus the listed `src`, `digest` and current `expectedRevision`. Refresh after edits. Recorded notes cannot establish usage rights on their own.
- After G3 and scene construction, use `review_production_shot` with `projectPath` and `shotId`. Raw recording samples require local privacy review and permission to share with this client before `privacyReviewed: true`. Inspect each frame against narration, cues, intended result, and 5-dimension visual craft. Cite the frame or time for each issue. Check the full clip when samples are inconclusive.
- When all scenes are ready, show the `render_rough_cut` DRAFT preview and check `timingDeltaMs` with the user. Keep the preview separate from G5 and continue the normal review sequence. A rough cut grants no approval.

For an existing production pass only `projectPath` and `expectedRevision` to `plan_production` first. Follow `next`. After G2 supply `bindings` with one `{blockId,captureId,captureGoal,purpose}` per visually verified step; select `{blockId,kind,purpose}` when multiple illustration sources exist. Never guess a mapping. With no bindings an approved board is reviewed instead of regenerated. Edit the draft and pass it as `storyboard` without bindings. Resolve `review.issues`, inspect `warnings`, and verify each `manual` item against actual material. Submit only the reviewed storyboard as G3 artifact, never the whole plan. This review cannot replace G7, G8 or gate approval.

## Choose evidence before style (overrides all animation recipes)

1. Identify the audience, viewer outcome and observable final frame. When ambiguous, propose one direction and ask only questions that change the result, access or scope. Do not invent a use case and silently treat it as approved.
2. Verify the connected MCP offers `gate_status` and `plan_story_brief.previewOnly`. If missing, report the mismatch and request a refresh. Do not bypass production with a standalone renderer. For new work use `init_production`, then preview without saving. Resolve `issues` and `questions`, then submit complete G0 without `previewOnly`.
3. For product/tech set `keyQuestion` and `visualMode`: `capture` for real tasks, `mixed` for tasks with explanations, `illustration` for conceptual or explicitly simulated work. List distinct visible results in `captureGoals`. Real screens take priority over mockups, animation ratios and visual novelty. Never change modes silently on capture failure.
4. Choose the recording surface before narration. Native or cross-app tasks use ClickVideo Desktop: select display for app switching, window for one app or region for a bounded area. Ask the user to confirm scope, notifications and system audio, then record in steps (`desktop`) or video (`continuous`) mode. Use the resulting workspace with `init_production`; keep the MP4 and events file together. Review clips in Studio, one script block per segment with multiple cues as needed. Only for web steps (`browser`) use `record_browser_step` and `auto_record_web_flow`. Check step pixels using `get_step_screenshot`. Show a representative frame early. Never substitute another source without confirmation.
5. At G3 set `captureGoal` to the exact G0 goal, `captureId` to a unique ready `gate_status.captures[].sceneId`, and `durationMs` to its reported duration including hold. Omit both capture fields for illustrations. Retain capture slots and insert checked animations in storyboard order. Verify goals against actual pixels. Only illustrations use the craft recipes below.

## Required sequence for strict workspaces

Start with `gate_status` on existing workspaces. Use `init_production` with a project directory and `genreId` for new work or an explicitly requested upgrade. `legacy` is nonblocking. Use `strict` by default. `draft` skips only G4/G5 and renders with a DRAFT mark; it cannot release. Never automatically retry with `force`: it logs an exception and marks output UNREVIEWED.

Follow `gate_status.next`, not the cached project summary. Submit with `submit_gate_artifact` and the current revision. On `machine-failed` or `stale`, fix the first affected input and resubmit. On `machine-passed` present the artifact and wait for explicit user review. Only then call `approve_gate` with `confirmed: true`, `expectedRevision` and the review note; set `reject: true` for rejection. Do not infer approval from a request to make a video.

1. **G0 Brief**: lock genre, substyle, audience, aspect, duration, required facts and sensitivity. Genre rules override the product/tech craft notes below.
2. **G1 Research**: submit sourced facts and gazetteer. Verify names, coordinates and source independence yourself; low confidence facts cannot appear on screen.
3. **G2 Narration**: `set_script_blocks` with stable IDs, `factRefs` and `[cue:id]`. Submit `{}`. Unbound blocks are allowed before scene construction.
4. **G3 Storyboard (+ optional `shot.design`)**: submit ordered shots with `id`, `blockId`, `shotSize`, `durationMs`, camera, actions and cue coverage. For authored animation/3D shots, include structured `design` (`medium`, `composition: { focalPoint, depthLayers }`, `heroParts` ≥ 3 tiers, `materials`, `lighting`). After approval, use `props.shotId` in checked code/preset scenes.
5. **G4 Styleframes & Look-Dev Blueprint**: render and inspect actual 1080p `establishing.png`, `medium.png`, and `close.png` under `production/styleframes/`. For any storyboard containing authored visuals (non-pure-capture), submit the quantitative `clickvideo.lookdev/1` blueprint (`production/lookdev.json`) with `submit_gate_artifact` — locking palette, lens FOV (`10°–75°`), depth planes, 3-point lighting & shadow model, ≥ 2 contrasting PBR/2D materials, 3-tier `detailHierarchy`, and 5-dimension `styleframeChecks`. Pure-capture storyboards submit `{}`.
6. **G5 Animatic**: prepare `production/animatic.mp4` with audio and timing matched to the storyboard. Submit `{}`. Review when prompted.
7. **G6 Build**: finish scenes, voice, score and transitions, then submit `{}`. Ensure one checked scene per shot, in order. Changed inputs can reopen earlier gates.
8. **G7 QA**: run `audit_production` after G6. Inspect contact sheets, errors and all `next.requiredMetrics`. Fix measured failures. For missing metrics only, repeat with real external evidence `{file,sha256}` covering the current build. Submit the returned `report` (`clickvideo.qa.report/2`) as the G7 artifact after review. Keep evidence files intact and explain unresolved warnings. Never invent measurements.
9. **G8 Cold read and release**: submit an independent review bound to G7 `artifactHash`. When `canRender`, render a versioned MP4 directly under `exports/`. Show that exact file to the user. After approval pass `renderHash` from `render_video.production.renderHash` to `approve_gate`. Only `released` identifies an approved deliverable.

For payloads and implementation limits see `docs/PRODUCTION.md` in the source repository.

## Visual Craft & On-Demand Modeling Laws (For Authored Visual Shots)

1. **Design Precision Over Fuzzy Prompts**:
   - **Never** build static PPT text walls or jump from a vague 1-line idea straight into raw single-primitive Three.js boxes / flat `fillRect` diagrams.
   - **Three.js, Canvas2D, and SVG are first-class mediums**: achieve studio craft through quantitative blueprints (`shot.design` + `lookdev.json`), 3-tier structural decomposition (`primary` / `secondary` / `tertiary`), procedural PBR surface contrast (`cv/craft-3d`), 6-pass Canvas2D shading (`surface.js`), disciplined studio lenses (`LENS_FOV`), and grounded contact shadows.
   - **Every 2–3 seconds = a visible causal state change**: break 60–80s explainers into 5–7 distinct 8–16s mechanism scenes with alternating grounds and focus-anchored transitions (`getFocusAnchor()`).
2. **Lightweight Core — Model & Map Per Video On Demand**:
   - ClickVideo ships zero bundled regional geo packs or hardcoded domain 3D models.
   - When a video needs real geography, clip verified GeoJSON into `<projectDir>/assets/geo/<id>/` via `scripts/geo/build-geo-pack.mjs` (or supply inline GeoJSON), load via `cv/carto`, and record attribution with `document_project_asset`.
   - When a video needs a sculpted `.glb` or photoreal raytracing, import into `<projectDir>/assets/models/` (`import_3d_asset`) or render via optional `render_blender_shot`.
3. **Restrained Palette & Calm Subtitles**:
   - Ground + disciplined monochrome surfaces + **1 primary signature accent** (`maxAccents <= 2`).
   - Synthesize voice first (`synthesize_voiceover`) so `[cue:id]` resolves via exact character offsets; keep subtitles calm and readable above a clear bottom-18% safe zone.
4. **5-Dimension Look-Dev Visual QA (Mandatory)**:
   - Inspect 1080p stills BEFORE full video render as a stranger who doesn't know the code: Silhouette, Material Contrast, Lighting Depth, Contact Grounding, and Safe Zones. Fix defects via `rework_production_shot` until studio-grade.
