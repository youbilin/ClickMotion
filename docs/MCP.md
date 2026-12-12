# ClickVideo MCP Server v2 (Codex / Claude / Gemini / Cursor)

`mcp/server.mjs` provides local **Model Context Protocol (MCP)** tools. Use `tools/list` on the running server for exact schemas. The catalog below covers the [server](../mcp/server.mjs) and its [production tools](../mcp/v2-tools.mjs). It reads Schema v4 workspaces, legacy `session.json` folders and portable bundles. v4 writes use optimistic revisions, atomic replacement and immutable history/media.

## Quick Setup

Requires **Node.js 20.3+**. Install the image renderer and isolated Engine once:

```bash
npm ci --prefix mcp
npm ci --prefix packages/engine
```

FFmpeg/FFprobe and local Chrome/Edge (or Engine's Playwright Chromium) are required for professional video rendering. Manual redactions are baked into exported images and agent screenshots. The root package and extension retain zero third-party dependencies.

### Claude Desktop (`claude_desktop_config.json`) / Cursor / Antigravity

```json
{
  "mcpServers": {
    "clickdemo": {
      "command": "node",
      "args": ["/ABSOLUTE/PATH/TO/click-demo-ext/mcp/server.mjs", "--dir", "/PATH/TO/YOUR/DEMOS"]
    }
  }
}
```

### Claude Code CLI

```bash
claude mcp add clickdemo -- node /ABSOLUTE/PATH/TO/click-demo-ext/mcp/server.mjs
```

### Gemini CLI (`~/.gemini/settings.json`)

```json
{
  "mcpServers": {
    "clickdemo": {
      "command": "node",
      "args": ["/ABSOLUTE/PATH/TO/click-demo-ext/mcp/server.mjs"]
    }
  }
}
```

## Recommended Workflow

1. Record your product flow with the **ClickVideo** browser extension or **ClickVideo Desktop** on Windows.
2. In Studio, choose **More → Transfer project (.clickdemo.json)** to save `my-demo.clickdemo.json`.
3. Ask Claude / Gemini:
   > *"Inspect `my-demo.clickdemo.json`, look at the screenshots of each step so nothing overlaps, switch to `snappy-saas` motion at `1.2x` speed, use the `neon-cyan` cursor, place bold 18px captions at top-center, write punchy launch callouts + intro/outro title cards, and export `launch-demo.html` (plus unpack Remotion assets into `./remotion-assets`)."*
4. Open `launch-demo.html` immediately — or re-import the updated `my-demo.clickdemo.json` back into Studio to export GIF/MP4!

## Recording and editing tools

| Tool | What it does |
|------|--------------|
| `list_projects` | Discover `.clickdemo.json` bundles and workspace folders (`session.json + frames/`) |
| `inspect_project` | Read compact semantic timeline & full `director` styling config |
| `diagnose_demo` | Analyze a project for OCR pending frames, PII leaks, form-input streaks, pacing outliers, and oversized zoom, returning issues + `suggestedPatch` |
| `get_step_screenshot` | Return the actual step screenshot as a **multimodal image** for AI vision |
| `set_cursor_style` | Choose preset (`macos-dark`, `macos-light`, `neon-cyan`, `minimal-dot`, `ring-pointer`), size (`0.75–1.8×`), fill/stroke/click hex colors, ripple mode, and `springPhysics` / `motionBlur` / `hideIdle` toggles |
| `set_highlight_style` | Configure target highlight box `style` (`halo`, `brackets`, `lift`, `outline`, `none`), accent color, stroke width, padding, corner radius, pulse, and spotlight dimming |
| `set_aspect_ratio` | Set output canvas framing ratio (`auto`, `16:9`, `9:16`, `1:1`, `4:3`) for widescreen, square, or vertical social players |
| `set_motion_preset` | Switch choreography template (`apple-keynote`, `snappy-saas`, `cinematic`, `tutorial-calm`, `punchy-social`), global speed (`0.5–2.0×`), easing, pull-out duration |
| `set_caption_style` | Full subtitle layout & typography: `template` (`cinema-subtitle`, `editorial-serif`, `editorial-kai`, `broadcast-bold`, `apple-glass`, etc.), `fontPreset`, `syncMode` (`phrase-calm`, `smooth-sweep`, `off`), `colorScheme` (`auto`, `dark`, `light`), `lineBudget`, `showSpeakerLabel` (opt-in multi-character prefix), `position`, `fontSize`, `fontWeight`, colors & animation |
| `set_callout_style` | Floating callout `style`, `placement` (`auto`, `top`, `bottom`, `left`, `right`), `theme` (`dark-glass`, `light-frosted`, `accent`), `fontSize`, `maxWidth`, `accentColor` |
| `set_backdrop` | Wallpaper preset (`aurora`, `midnight`, `sunset`, `ocean`, `emerald`, `pearl`, `none`), padding, radius, shadow, macOS window chrome, spotlight dimming |
| `set_title_cards` | Enable/edit Intro & Outro promo title cards + CTA link |
| `update_step` | Edit any step's caption, note, callout title/body, step `kind`, highlight toggle, zoom scale, timing, spotlight, or coordinates |
| `reorder_steps` | Move or delete steps cleanly |
| `add_redaction` | Add manual `pixelate`, `blur`, or `solid` redaction boxes |
| `apply_director_patch` | Batch-apply a complete AI Director JSON patch in one call |
| `export_html` | Render a self-contained zero-backend interactive HTML file (including optional `guided: true` click-to-advance Guided Tour mode) |
| `export_remotion_assets` | Unpack `frames/step-XX.webp` + `timeline.json` for Remotion / FFmpeg custom video workflows |

## Workspace, media and production tools

| Tools | Purpose |
| --- | --- |
| `get_user_presets`, `create_project` | Read public defaults + curated Qwen-Audio-3.1 voice/role-play catalog (`ttsCatalog`); create an empty v4 workspace |
| `create_checkpoint`, `restore_checkpoint` | Keep a recoverable baseline and restore it as a new revision |
| `set_script_blocks`, `synthesize_voiceover`, `transcribe_audio_track`, `set_bgm_and_sfx` | Scene-bound narration with project `cast` & per-block multi-character role-play (`speaker`, `voice`, `model`, `rolePreset`, `instructions`, `languageHints`, `enableSsml`), incremental Qwen-Audio-3.1 TTS, microphone/SRT/ASR captions and audio settings |
| `plan_camera_clusters`, `update_input_step`, `set_webcam_layout` | Calm camera clusters, editable typing and independent camera layout |
| `list_visual_skills`, `add_preset_scene`, `add_code_scene`, `render_scene_keyframes` | Offline preset/custom scenes with real three-frame preflight, reverse-seek validation and multimodal images |
| `select_best_cover_frames`, `plan_cover_assets`, `compose_cover` | Redacted frame selection, native-agent image delegation/attachment and cover composition |
| `render_video` | Deterministic mixed-track MP4 with verified frame count and real audio |
| `open_auth_browser`, `auto_record_web_flow`, `record_browser_step` | Encrypted login-state reuse, batch recording and interactive browser exploration |
| `set_teleprompter_script`, `launch_teleprompter_dubbing`, `get_dubbing_status` | Scene-bound human narration and authenticated desktop recording-room events |
| `list_bgm_tracks`, `configure_score` | Browse music and configure the score and transition sounds |
| `list_style_skills`, `get_style_guide`, `apply_style_preset` | Discover, inspect and apply a project style |
| `audit_scene_motion`, `render_transition_strip`, `audit_project_audio`, `cold_read_audit` | Inspect motion, cuts, audio and stills; these are not G7 or G8 approval |
| `generate_scene_art`, `list_art_assets`, `list_3d_assets`, `import_3d_asset`, `render_blender_shot` | Prepare artwork, models and optional Blender shots |
| `plan_production`, `plan_story_brief` | Read-only request and storyboard planning; preview or submit a brief |
| `audit_production` | After G6, run scene and audio probes and return a build-bound report for separate G7 submission. Optionally supply `external` with `file` and `sha256` for missing readings. |
| `update_creative_decision` | For new projects initialized with `creative: "creative/1"`, propose, select or withdraw duration, direction, content or style. Read decisions through `gate_status`. |
| `init_production`, `gate_status`, `submit_gate_artifact`, `approve_gate` | Initialize policy, check dependencies, submit evidence and record explicit decisions |
| `desktop_recording`, `desktop_flow` | Coordinate a running desktop recorder and operator observations |
| `render_capture_preview`, `review_production_shot`, `render_rough_cut`, `rework_production_shot` | Review footage and drafts, compare revisions or request recapture |
| `list_project_assets`, `document_project_asset`, `search_project_assets`, `reuse_project_asset` | Inventory files, record credits and reuse verified assets across selected projects |

New workspaces default to strict production. Start with `plan_production`, create or initialize a workspace, then follow `gate_status.next` in the [production guide](PRODUCTION.md). A preview is not a release. Existing legacy projects keep their editing workflow. For delegated cover images use `plan_cover_assets` with the attach action.

Use `expectedRevision` for edits based on previously inspected data. A conflicting update fails without replacing the project. Scene validation failures leave `project.json` unchanged. Replacing scenes or deleting capture steps retains old media for checkpoints. Asset export v2 includes before/after/micro frames, all tracks, scene files, voice/BGM/webcam assets and source-time cuts.

The stdio transport supports legacy `initialize` negotiation (2024-11-05 through 2025-11-25), 2026-07-28 `server/discover`, version metadata, progress notifications and `notifications/cancelled`. Requests dispatch independently so cancellation is processed during long renders. Successful calls publish best-effort activity to a running Bridge; the server can also operate independently. Provider keys and `secretRef` never appear in public tool results.
