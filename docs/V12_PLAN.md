# ClickVideo V12 Architecture & Execution Plan (Release v1.0.0)

**Project:** ClickVideo (`youbilin/click-video`)  
**Release:** `v1.0.0` (V12 Architecture)  
**Benchmark Basis:** Distilled from V11 production architecture and open-source benchmarks including `heygen-com/hyperframes`, `remotion-dev/skills`, `Remocn/remocn`, `EveryInc/product-launch-video`, `yusixian/ai-tutorial-workflow`, `browser-use/video-use`, `getopenscreen/openscreen`, `DougNix/recordly`, `CapSoftware/Cap`, and `OpenCut-app/OpenCut`.

---

## 1. Strategic Diagnosis (V11 -> V12)

V11 established deep engine quality (`dials`, anti-drift `script-review.md`, `designedHolds`, true-pixel `hook_sheet.png` / `phone_360_sheet.png`, 100ms audio dynamics, `choreo.js` physics, subframe motion blur, `clipRange`, `remux_audio`, `sample_html`, `shape-morph`, `style-clone`, `split_take`, and `publish_pack`). However, comparative auditing exposed five structural gaps:

1. **Workbench–Engine Generational Gap**: `packages/studio-app` lacked UI exposure for V11 features (`dials`, `shape-morph`, `designedHolds`, `style-clone`, `script-review.md`, `split_take`, `sample_html`, `clipRange`, `remux_audio`, `publish_pack`, and visual QA sheets).
2. **Full-Iframe Preview Rebuild Overhead**: `Preview.tsx` tore down and rebuilt the stage iframe and audio preview blob on every single `project.revision` change instead of hot-patching properties in place.
3. **One-Way Human/Agent Collaboration**: Studio could view MCP activity logs passively but lacked direct canvas pin/rect annotation (`reviewNotes`), Edit-by-Transcript word deletion (`toggleTimeCut`), and compact low-token project snapshots (`project-snapshot.md`).
4. **Telemetry-Driven Continuous Capture Gaps**: Native Tauri `video-clip` captures saved raw `events.json` telemetry without an automated planner turning clicks/idle stretches into smooth auto-zoom keyframes and idle speed-ramps (`speedRamps`).
5. **Documentation, Naming & Onboarding Fragmentation**: 17 overlapping docs accumulated across V1–V11, `package.json` still carried `click-demo-ext@1.1.0`, and Skills lacked archetype playbooks and a clean-context blind critic protocol.

---

## 2. Non-Negotiable Invariants

| Invariant | Contract |
|---|---|
| Repository & Package | Name `click-video`, display name `ClickVideo`, version `1.0.0` aligned across `package.json`, `apps/extension/manifest.json`, `apps/desktop/src-tauri/Cargo.toml`, `Cargo.lock`, `tauri.conf.json`, `packages/engine/package.json`, `packages/studio-app/package.json` |
| Root Dependencies | Root `package.json` maintains `"dependencies": {}` and `"devDependencies": {}` |
| MCP v3 Surface | Exactly **12** core tools in `mcp/v3-tools.mjs` (`V3_TOOLS`), 1:1 synchronized with `docs/MCP.md` |
| Built-in Style & Skill Roster | Exactly **9** built-in Style Skills in `packages/visual-skills/styles/` and **5** canonical Agent Skills (`clickvideo-workflow`, `clickvideo-story`, `clickvideo-style`, `clickvideo-motion`, `clickvideo-sound`) |
| MV3 Extension Security | Permissions strictly limited to `activeTab`, `storage`, `scripting`, `unlimitedStorage` — zero `host_permissions` or `<all_urls>` |
| Pure Core Modules | `packages/core/` and `packages/studio/` (except `adapter.js`) contain zero `chrome.*` calls |

---

## 3. Milestone Architecture & Live Status

| Milestone | Scope & Key Deliverables | Status | Commit |
|---|---|---|---|
| **M0** | Delete legacy docs & obsolete `scene-authoring` skill; rebuild clean v1.0.0 documentation (`README.md`, `ROADMAP.md`, `CONTRIBUTING.md`, `llms.txt`, `docs/{V12_PLAN,ARCHITECTURE,MCP,USAGE,PRIVACY}.md`); unify `click-video` slug & `1.0.0` version across manifests, CI, and release scripts | Complete | `ab78d81` |
| **M1** | Core schema & engine V12 upgrades: `normalizeReviewNotes`, `normalizeSpeedRamps`, `toggleTimeCut`/`isRangeCut`, `project-snapshot.mjs`, `review-notes.mjs`, `telemetry-planner.mjs`, and unified `clickvideo` CLI commands (`setup`, `init`, `snapshot`, `script-audit`, `sample`, `publish-pack`, `telemetry`, `mcp-config`) | Complete | `226a23c` |
| **M2** | Zero-flicker stage hot-patch (`stage.js` `patch()`, `stage-embed.js` `clickvideo.stage.patch`, `asset-host.mjs` `update()`) + Bridge V12 parity (`POST /v1/stage-sessions/:id/sync`, V11/V12 `ACTIONS`, `/script-audit`, `/snapshot`, `/delivered-qa`, `/review-prompt`, and `sample_html`/`remux_audio`/`publish_pack`/`delivered_qa` render jobs) | Complete | `f033115` |
| **M3** | Studio 2.0 React Workbench V12 overhaul: zero-flicker preview + direct canvas redaction & review-note overlay, `PropsPanel` V12 (`shape-morph`, `dials`, brief anchors, reference `style-clone`, `designedHolds`, telemetry auto-zoom/ramp), `ScriptPanel` (anti-drift audit, Edit-by-Transcript, Review Notes tab), Dubbing `split_take`, `ExportPanel` V12 targets + `QaReview.tsx` workspace | Complete | `05e7503` |
| **M4** | MCP v3 V12 sync (`project_inspect` `snapshot` & `review_notes`; `project_configure` `reviewNote`, `resolveReviewNoteId`, `deleteReviewNoteId`, `telemetryPlan`, `transcriptCuts`), 4 Archetype Playbooks (`repo-launch`, `saas-demo`, `tech-explainer`, `raw-take-polish`), Clean-Context Blind Critic Protocol, and cross-agent v1.0.0 Skills sync | Complete | `f2e8698` |
| **M5** | Full end-to-end build & regression (`studio-app` tsc+Vite build, extension zip `clickvideo-extension-1.0.0.zip`, desktop-web bundle, `scripts/check.mjs`, full `scripts/test.mjs`, `cargo test --locked`) and final status publication | Complete | Release |

---

## 4. Phase Contracts

### M1 — Core Engine V12 Contracts
- **Review Notes (`packages/core/model.js` + `packages/engine/review-notes.mjs`)**: Project-level `reviewNotes[]` normalized with `{ id, sceneId, timeMs, rect, author, text, status, createdAt, resolvedAt }`; PII-redacted via `redactMetadata()` on creation; exports human-to-agent prompt builder `formatReviewNotesPrompt()`.
- **Transcript Cuts & Speed Ramps (`packages/core/time-edits.js` + `packages/core/model.js`)**: `toggleTimeCut()` and `isRangeCut()` manage reversible non-destructive cuts in `director.timelineCuts`; `video-clip` scenes store `speedRamps[]` (`rate` in `0.25..8`).
- **Compact Context Snapshot (`packages/engine/project-snapshot.mjs`)**: Produces `production/project-snapshot.md` (~1.5–3 KB) summarizing `dials`, thesis/takeaway, open `reviewNotes`, scene table, captures/telemetry stats, and script/pixel QA status so agents avoid re-reading massive raw JSON.
- **Telemetry Planner (`packages/engine/telemetry-planner.mjs`)**: Clusters mouse/keyboard events in `eventsSrc` (`clips/*.events.json`) into smooth `tracks.camera` zoom blocks and long dead-air gaps (`>= idleThresholdMs`) into `speedRamps` or optional `idleCuts`.

### M2 — Zero-Flicker Hot-Patch & Bridge Parity Contracts
- **`window.__CV_STAGE__.patch(input)`**: Selectively destroys only code-scene iframes whose `entry`, `virtualSkill`, `theme`, `props`, or `captureRefs` changed, reloads delta frames, rebuilds timeline timing, and responds to `clickvideo.stage.patch` without unmounting the parent iframe.
- **Bridge Endpoints**: Exposes `POST /v1/stage-sessions/:id/sync`, `GET /v1/projects/:id/{script-audit,snapshot,delivered-qa,review-prompt}`, all V11/V12 `ACTIONS`, and async render jobs for `sample_html`, `remux_audio`, `publish_pack`, and `delivered_qa`.

### M3 — Studio 2.0 React Workbench Contracts
- **Preview.tsx**: Separates `structuralKey` (creates stage session) from `project.revision` (calls `syncStageSession` + `clickvideo.stage.patch`) and `audioKey` (refetches `/audio-preview`). Adds interactive SVG/box overlay for moving/resizing/drawing `capture-step` redactions and pinning `reviewNotes`, plus a `0.82H` subtitle safe-zone overlay toggle.
- **Panels & QA View**: Exposes V11/V12 authoring in `PropsPanel`, `ScriptPanel`, `Dubbing`, `ExportPanel`, and the dedicated `QaReview` workspace tab.

### M4 — MCP v3, Archetypes & Blind Critic Contracts
- Preserves the exact 12-tool `V3_TOOLS` surface while routing `snapshot`, `review_notes`, `reviewNote`, `resolveReviewNoteId`, `deleteReviewNoteId`, `telemetryPlan`, and `transcriptCuts`.
- Ships 4 end-to-end Archetype Playbooks and enforces Clean-Context Blind Critic visual QA before release.

---

## 5. Verification Record (`v1.0.0`)

- **Static & Version Checks**: `npm run check` (`node scripts/check.mjs` — 212 JS files, MV3 manifest, zero `chrome.*` leaks, zero root npm deps, 381 secret-scan files, complete doc set) and `node scripts/prepare-release.mjs --check-versions` (`{"ok":true,"version":"1.0.0"}`) passed.
- **Studio 2.0 & Web Bundles**: `npm --prefix packages/studio-app run check` (`tsc --noEmit`), `npm --prefix packages/studio-app run build` (500 modules transformed via Vite), `node scripts/build-ext.mjs`, `node scripts/package.mjs` (`dist/clickvideo-extension-1.0.0.zip`, 59 files), and `node scripts/build-desktop-web.mjs` exited cleanly.
- **Full JS Test Suite**: `node scripts/test.mjs --test-concurrency=1` across 55 test files — **297 passed, 0 failed, 2 skipped** (optional local SenseVoice & MODNet weights not installed).
- **Desktop Rust Tauri Suite**: `node scripts/desktop.mjs test --locked` (`clickvideo-desktop v1.0.0`, `stable-x86_64-pc-windows-gnu`) — **38 passed, 0 failed, 0 ignored**.
