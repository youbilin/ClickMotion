# ClickMotion MCP Reference (V2)

ClickMotion exposes strictly **6 composable tools** over stdio JSON-RPC 2.0 (`2025-11-25`, `2025-03-26`, `2024-11-05`).

Entrypoint:
- Canonical: `node apps/motion-engine/mcp/server.mjs`
- Compatibility shim: `node mcp/server.mjs` (or `npm run mcp`)

## MCP Client Configuration

```json
{
  "mcpServers": {
    "clickmotion": {
      "command": "node",
      "args": ["mcp/server.mjs"]
    }
  }
}
```

## Tool Catalog (6 Tools)

| Tool | Role | Key Outputs |
|---|---|---|
| `research_and_script` | Stage 1 evidence mining + Stage 2 5-beat Argument Spine + Stage 3 5-primitive choreography with `carryOver` gates | `research.md`, `script.json` |
| `export_shotlist` | Extracts desktop capture segments into a validated `clickvideo.shotlist/1` contract | `shotlist.json`, `cvcap://shoot?list=...` deep link |
| `capture_web` | Captures hi-res web snapshots (`1440x810@2x`) with banner declutter, PII/password redaction, DOM `bbox`, and `.cvcap` package | `<shotId>.png`, `<shotId>.cvcap` |
| `voice_and_captions` | Generates TTS (`synthetic` / `edge-tts` / `openai-compatible`) or slices human recordings (`split-take`) with word alignment and `[cue:id]` timing | `audio/voice/*.wav`, `captions.srt`, `voice-manifest.json` |
| `compose_scenes` | Binds `script.json`, `.cvcap` packages, web captures, and aligned voice cues into one continuous timeline | `timeline.json` |
| `render_master` | Single-pass Chromium stage + FFmpeg H.264/AAC encoder plus Web Review Player | `master.mp4` (or `preview.mp4`), `captions.srt`, `review.html` |
