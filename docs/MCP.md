# ClickMotion MCP Reference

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
| `research_and_script` | Evidence mining, five argument beats and seven visual primitives with `carryOver` transitions | `research.md`, `script.json` |
| `export_shotlist` | Extracts desktop capture segments into a validated `clickvideo.shotlist/1` contract | `shotlist.json`, `cvcap://shoot?list=...` deep link |
| `capture_web` | Captures hi-res web snapshots (`1440x810@2x`) with banner declutter, PII/password redaction, DOM `bbox`, and `.cvcap` package | `<shotId>.png`, `<shotId>.cvcap` |
| `voice_and_captions` | Generates speech or slices a recorded take with word timing and `[cue:id]` anchors | Updated `script.json`, voice WAVs, `captions.srt`, `voice-manifest.json` |
| `compose_scenes` | Binds captures and timed narration, lays out graphs and code, checks geometry and prepares shared elements and optional `filmGrain` | `timeline.json`, `geometryAudit` and optional `contact-sheet.png` |
| `render_master` | Captures cached segments or a single stream using CDP or seek, mixes audio and exports H.264/AAC | `master.mp4` (or `preview.mp4`), `captions.srt`, `review.html` |

For `render_master`, optional `maxWorkers` (integer 1–8, default 8) caps simultaneous shots. The result includes the actual `concurrency` and a `workerPlan` with the physical core count, available bytes at scheduling time, estimated bytes per worker and the memory-based limit. At least one worker is used when rendering is needed. A fully cached job starts none.

## Agent Skills & DeepSeek Harness Configuration

1. **Print ready-to-paste MCP client JSON** (outputs exact absolute path to `mcp/server.mjs`):

```bash
npm run mcp:config
# Or override the server key:
node scripts/install-skills.mjs --mcp-config --server-name clickmotion
```

2. **Install Agent Skills** including [ClickMotion V3](../skills/clickmotion-v3/SKILL.md), `clickmotion-v2` and `clickcapture-shotlist`. Add `--prune-legacy` only to remove legacy V1/V12 skills.

```bash
# Install for DeepSeek & generic Agent skill dirs
npm run install:skills -- --targets deepseek,agents

# Install into a custom harness skill directory
node scripts/install-skills.mjs --dir /path/to/your-harness/skills

# Preview without modifying files
node scripts/install-skills.mjs --dry-run --targets deepseek,agents
```

3. **Configure speech** in the MCP server environment. See the [provider and alignment reference](../skills/clickmotion-v3/references/voice-and-audio.md) for Bailian, local Qwen Audio and Qwen3-TTS, compatible gateways and other services. An example configuration for `openai-compatible` follows.

```bash
CLICKMOTION_TTS_BASE_URL=https://api.openai.com/v1
CLICKMOTION_TTS_API_KEY=<your-api-key>
```
