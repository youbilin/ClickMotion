# ClickVideo V2 Usage Guide

## Workflow A: Standalone Desktop Recording (ClickCapture)

1. Launch **ClickCapture** (`apps/capture-studio`).
2. Pick window/region/display, record crisp cursor-free `.cvcap` tiles + 120Hz cursor & audio tracks.
3. Adjust frame padding, background preset, cursor smoothing, auto-zoom keyframes, or redaction boxes in the lean Canvas2D editor.
4. Click **Export** -> choose `.mp4`, `.gif`, or `.cvcap` bundle.

## Workflow B: Dual-Project AI Narrative Video (ClickMotion + ClickCapture)

1. **Research & Script**: AI runs `research_and_script` against a local repo path to produce `research.md` and `script.json`.
2. **Guided Desktop Recording**: AI runs `export_shotlist` -> emits `shotlist.json` and launches ClickCapture via `cvcap://shoot?list=...` (or `--shotlist <path>`). The floating teleprompter guides each shot and fills `cvcapPath` when recorded.
3. **Web Captures (Optional)**: Run `capture_web` to snapshot live web UI states without cookie banners or leaked emails/tokens.
4. **Voice & Captions**: Run `voice_and_captions` (`mode: "tts"` or `mode: "split-take"` with a human recording) to produce `audio/voice/*.wav` and `captions.srt`.
5. **Compose & Render**: Run `compose_scenes` followed by `render_master` (`mode: "master"`, `resolution: "1080p"`, `fps: 60`) to encode `master.mp4` in a single pass and open `review.html`.
6. **Review & Revise**: Scrub `review.html`, drag boxes directly over the video frame to leave timestamped notes, and click **Copy Revision Brief** to feed structured JSON edits back to the AI agent.

## CLI Parity (`clickmotion`)

```bash
node apps/motion-engine/src/cli.mjs doctor
node apps/motion-engine/src/cli.mjs tools
node apps/motion-engine/src/cli.mjs research --input research-args.json
node apps/motion-engine/src/cli.mjs shotlist --workspaceDir ./proj
node apps/motion-engine/src/cli.mjs voice --workspaceDir ./proj --mode tts
node apps/motion-engine/src/cli.mjs compose --workspaceDir ./proj --resolution 1080p --fps 60
node apps/motion-engine/src/cli.mjs render --workspaceDir ./proj --mode master
```
