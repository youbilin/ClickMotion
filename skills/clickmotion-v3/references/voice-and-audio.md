# Voice, timing and mix

## Choose the input before generating audio

Use `voice_and_captions` with the same `workspaceDir` as the script. It writes the timed script, `voice-manifest.json`, voice WAV files and `captions.srt`. A spoken shot can grow to fit the voice. Use the resulting durations and `resolvedCues` to adjust the visuals. `**word**` marks emphasis and `[cue:id]` marks an anchor. For captions choose `editorial-serif`, `cinema-subtitle`, `apple-glass` or `minimal-outline`.

For an offline pipeline check, pass these arguments. The synthetic tone tests the pipeline only. For intelligible speech, select an intended provider or use a recording.

~~~json
{"mode":"tts","provider":"synthetic","aligner":"estimated","captionStyle":"editorial-serif"}
~~~

### Provider selection

Configure endpoints and credentials in the CLI or MCP server process environment. Keep them out of scripts, tool arguments and logs. Append `_BASE_URL`, `_API_KEY`, `_MODEL`, `_VOICE` or `_TIMEOUT_MS` to the prefix. Use cloud synthesis only when the user intends to send narration to that service. Local servers must already serve the selected protocol. Pick by HTTP contract, since two Qwen deployments may expect different payloads.

| Provider | Environment prefix | Selection notes |
|---|---|---|
| `bailian` or `dashscope` | `CLICKMOTION_DASHSCOPE` | Native DashScope. Also accepts `DASHSCOPE_API_KEY`. Match region, workspace, model and voice. Defaults to `qwen-audio-3.0-tts-flash` and `longanfengyue`. |
| `qwen-audio-local` | `CLICKMOTION_QWEN_AUDIO` | Native SpeechSynthesizer JSON. Default base `http://127.0.0.1:8000/api/v1`. |
| `qwen3-tts-local` or `qwen3-tts` | `CLICKMOTION_QWEN` | Speech endpoint at `http://127.0.0.1:8091/v1/audio/speech`. Pass the served model name and voice. |
| `openai-compatible` | `CLICKMOTION_TTS` | Generic `/audio/speech` contract. Set the base URL for your own gateway. Only the OpenAI origin gets the `OPENAI_API_KEY` fallback. |
| `kokoro-local` | `CLICKMOTION_KOKORO` | Local compatible speech server on port 8880. Default voice `zf_094`. |
| `fish-audio` | `CLICKMOTION_FISH` | Requires a reference ID in `voice`. Treat the returned cost as an estimate. |
| `minimax` | `CLICKMOTION_MINIMAX` | Uses the non-streaming `t2a_v2` endpoint. |
| `edge-tts` | `PYTHON_BIN` | Python Edge TTS client and network access. |

Set `model`, `voice`, `speed` and provider-supported `language` or `instructions` per request. Native Qwen Audio accepts speeds 0.5–2. Qwen3 Flash uses the multimodal endpoint and rejects instructions. Compatible endpoints accept `responseFormat` of `wav`, `mp3`, `flac`, `opus`, `aac` or `pcm` (24 kHz mono signed 16-bit little endian). Inspect `provider`, `usage`, `alignments` and `alignmentFallbacks`. A synthesis error requires fixing the selected service.

For Bailian, the workspace base may end in `/api/v1` or `/compatible-mode/v1`. Both use native speech APIs on the configured host. The returned `usage.characters` counts reported characters. If the service reports `Arrearage`, check billing before sending another request.

For Qwen Audio TTS on Bailian or a native local SpeechSynthesizer with SSE word timestamps, set `aligner: "provider"`. This uses one request per spoken shot. It rejects incomplete streams and words that disagree with the script. Check numeric expansions and abbreviations if matching fails. Qwen3-TTS Flash and generic speech endpoints should use the local or estimated options below.

### Recorded takes and alignment

Use `mode: "split-take"` with `audioPath` for a continuous recording. Supply `transcriptWords` when available. Each entry contains `word`, `startMs` and `endMs` in chronological order, without overlap, within the recording. Audition retakes after slicing. Provided word timing takes precedence.

- `aligner: "auto"` attempts configured local Paraformer, then WhisperX, then energy-based estimates. Check reported fallback reasons before promising word accuracy.
- `paraformer` needs `CLICKMOTION_PARAFORMER_MODEL` pointing to a local ONNX model with adjacent `tokens.txt` and a Python environment containing sherpa-onnx.
- `whisperx` needs `CLICKMOTION_WHISPERX_MODEL` pointing to a local CTC model directory, a suitable `CLICKMOTION_ALIGN_LANGUAGE` and Python with WhisperX. Set `PYTHON_BIN` to select the environment. Both explicit engines surface failures.
- `estimated` skips local inference. Compare the first and last cues and any mixed-language identifiers with the actual audio.

### Delivery

In `render_master` set `scorePreset` to `editorial-minimal`, `warm-documentary`, `precision-pulse` or `silent`. Silent disables the bed and transition sounds and retains speech. Use `targetLufs` of -14 (default) or -16. Check the returned `loudness` and audition the stereo master for intelligibility and clipped endings.

Choose each required `carryOver` for visual continuity. Listen for the switch press on `trace-continuation`, the short glass tone on `token-morph`, the soft swipe on `camera-pan` and the edit snap on `hard-contrast-cut`. Check `audioCacheHit` after a visual edit to see whether the existing master was reused.

When sourcing new material, start with well-maintained, widely used open-source collections. Verify the license for each audio file, keep the exact source revision and check the cue under speech. Exclude unclear rights, redundant variants, clipped transients and distracting tails. Keep the bundled bank CC0 and under 5 MB.
