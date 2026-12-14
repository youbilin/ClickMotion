---
name: clickcapture-shotlist
description: Coordinate Windows desktop screen recordings between ClickMotion (`export_shotlist`) and ClickCapture (`apps/capture-studio`) using `shotlist.json`, `cvcap://shoot?list=...` deep links, and lossless `.cvcap` packages. Use whenever a video requires real native Windows GUI operations alongside ClickMotion scenes.
---

# ClickCapture Shotlist & `.cvcap` Handoff Skill

ClickVideo V2 strictly separates **ClickMotion** (`apps/motion-engine`) from **ClickCapture** (`apps/capture-studio`) via the shared `packages/cvcap` contract.

## 1. Media Boundary Rule

- **Live Web UI** (`https://...` or local HTML) -> use ClickMotion's `capture_web` (Playwright `1440x810@2x` + auto-declutter + PII/password redaction + DOM `bbox` + `.cvcap`).
- **Native Desktop Software** (IDE, Windows Explorer, ClickCapture itself, native GUI apps) -> author `desktopShot` entries in `research_and_script`, export `shotlist.json` via `export_shotlist`, and hand off to **ClickCapture** so a human records clean 4–8s shots guided by the stealth teleprompter (`WDA_EXCLUDEFROMCAPTURE`). Never attempt brittle blind GUI automation against unknown Windows apps.

## 2. Authoring `desktopShot` Entries in `research_and_script`

On any `cvcap-stage` segment that needs desktop footage, set `sourceKind: "desktop-capture"` and attach `desktopShot`:

```json
{
  "id": "seg_02_record",
  "beat": "proofInAction",
  "primitive": "cvcap-stage",
  "sourceKind": "desktop-capture",
  "durationMs": 6000,
  "narration": "点击导出后，仅按钮所在瓦片被无损写入 [cue:export]。",
  "carryOver": { "fromSegmentId": "seg_01", "mechanism": "zoom-dive", "anchor": "Export button" },
  "desktopShot": {
    "shotId": "shot_01_export",
    "title": "Click Export and hold 1.5s on result",
    "appHint": "Visual Studio Code",
    "captureMode": "window",
    "durationTargetSec": 6,
    "steps": [
      "Open .vscode/settings.json",
      "Change tabSize from 2 to 4 and press Ctrl+S",
      "Pause 1.5s so the status bar shows Spaces: 4"
    ],
    "expectedEndState": "Bottom-right status bar clearly displays Spaces: 4 with no error toast",
    "teleprompter": "Watch the bottom-right status bar switch to Spaces: 4 the moment you save."
  },
  "props": {
    "zoomScale": 2.2
  }
}
```

Guidelines:
- Keep `durationTargetSec` short (`4–8` seconds per shot) and `steps` to `1–4` concrete UI actions.
- `captureMode` must be one of `window`, `region`, or `display`.

## 3. Handoff & Resume Workflow

1. Call `export_shotlist({ workspaceDir })`. It validates `clickvideo.shotlist/1` and returns:
   - `shotlistPath` (e.g. `<workspaceDir>/shotlist.json`)
   - `deepLink` (`cvcap://shoot?list=...`)
   - `shotCount`
2. Present `shotlistPath` and the `cvcap://shoot?list=...` link (or CLI `clickcapture.exe --shotlist "<shotlistPath>"`) to the user, then **pause for the user to finish recording in ClickCapture**.
3. Inside ClickCapture:
   - The floating teleprompter displays each shot's `steps`, `expectedEndState`, and `teleprompter` lines (excluded from capture pixels).
   - ClickCapture records cursor-free RGBA tiles (`SetIsCursorCaptureEnabled(false)`), 120Hz `cursor.jsonl`, UIA `events.jsonl` with control `bbox` and password auto-redaction, and WASAPI WAV audio.
   - When the user approves each shot, ClickCapture writes `status: "recorded"` and `cvcapPath` directly into `shotlist.json`.
4. Once the user confirms shots are recorded, resume in ClickMotion:
   - Call `voice_and_captions({ workspaceDir, mode: "tts" | "split-take" })`
   - Call `compose_scenes({ workspaceDir })` — `compose_scenes` automatically reads `shotlist.json` and binds every recorded `cvcapPath` to its matching `shotId` (you can also pass explicit `cvcapPaths: { [shotId]: path }`).
   - Call `render_master({ workspaceDir, mode: "master" })`.

## 4. `.cvcap` Package Layout & Verification

Each `.cvcap` folder contains:
- `manifest.json` — canvas dimensions, nominal FPS, encoding (`cvf-tile-qoi` or `cvf-tile-webp`), tile size
- `screen/screen.cvf` + `screen/frames.idx` — chunked lossless RGBA tile diffs with 0-byte `FRAME_SKIP`
- `cursor.jsonl` — 120Hz normalized vector pointer samples (`nx`, `ny`, `shape`, `down`, `visible`)
- `events.jsonl` — UIA click/focus events with normalized `bbox` (`{ x, y, w, h }`) and `isPassword` hints
- `edit.json` — optional zoom keyframes, trim cuts, and redactions
- `audio/mic.wav`, `audio/system.wav` — optional dual-track WASAPI audio

Verify a `.cvcap` package from Node or Rust at any time:
- Node: `import { validateCvcap } from './packages/cvcap/index.js'`
- Rust CLI: `node scripts/v2-rust.mjs run packages/cvcap/rust/Cargo.toml --bin cvcap_cli -- verify <path.cvcap>`
