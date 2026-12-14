# ClickVideo Roadmap

## V2 Architecture Refactor (Completed)

- [x] **Phase 0 — CVCap Protocol (`packages/cvcap`)**: Versioned `.cvcap` container (`screen.cvf`, `frames.idx`, `cursor.jsonl`, `events.jsonl`, `edit.json`, `manifest.json`) & `clickvideo.shotlist/1` SDK across Node.js, Browser/WebView2, and Rust with zero-byte `FRAME_SKIP` and `<15ms` random-access seek.
- [x] **Phase 1 — ClickCapture (`apps/capture-studio`)**: Rust/Tauri v2 desktop recorder with cursor-free WGC frame capture, 120Hz cursor & UIA metadata logging, dual WASAPI audio, 3 minimalist HTML/CSS overlays (`>=12px` typography), guided Shotlist mode (`cvcap://shoot?list=...`), and lean React + Canvas2D quick-editor (`<=15` inspector controls, 2-track timeline, 3-exit Export Modal).
- [x] **Phase 2 — ClickMotion (`apps/motion-engine`)**: Depth-First 3-stage authoring with strict evidence gates & spoken-craft audits, 5 non-PPT cinematic primitives (`cvcap-stage`, `continuous-canvas`, `code-magic-move`, `terminal-trace`, `editorial-statement`), Playwright `web-capture`, voice (`tts` + `split-take`) & `0.82H` word-level captions, single-pass Chromium -> FFmpeg master renderer, Web Review Player (`review.html`), and 6-tool MCP server.
- [x] **Phase 3 — Dual-Project Closed Loop & V1 Cleanup**: Full MCP-driven closed-loop integration test, V1 archival to `archive/v1`, legacy V1 cleanup, CI/docs/check updates.

## Next Milestones (Post-V2.0)

- [ ] macOS ScreenCaptureKit & CoreAudio backend for `apps/capture-studio`
- [ ] Optional WebGPU / GLSL shader accent layer for dark-room `continuous-canvas` transitions
- [ ] Packaged signed Tauri installers (`.msi` / `.dmg`) via release workflow
