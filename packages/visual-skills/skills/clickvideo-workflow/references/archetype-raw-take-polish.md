# Archetype Playbook: Raw Take Polish (`raw-take-polish`)

Use this playbook when the creator already recorded a live unscripted webcam/teleprompter take, continuous screen recording, or rough A-roll walkthrough with restarts, filler phrases ("um", "wait, let me redo that"), and idle pauses.

## 1. Recommended Defaults & Dials
- **Genre & Mode**: `genreId: "product-demo"`, `"tech-explainer"`, or `"history-documentary"`, `mode: "streamlined"`
- **Dials (`project_configure.dials`)**:
  - `clock: "voice"`
  - `continuity: "chaptered"` (clean section cuts driven by transcript edits)
  - `register: "editorial"` or `"clean"` (natural pacing; preserve human voice cadence)
  - `textPolicy: "in-world"` (light callout pills anchored to subjects; avoid cluttering talking-head / screen A-roll)

## 2. One-Take Cleanup Pipeline (V12 Fast Path)
1. **Transcribe & Slice Retakes (`split_take`)**:
   - Have the speaker record continuously without stopping on stumbles; when mistaking a sentence, simply pause ~500ms and repeat cleanly from the clause start.
   - Run `voice_produce({ projectPath, action: "split_take", audioPath, transcriptWords })` (or click **智能拆条 (保留最后一遍)** in Studio Dubbing) to detect false-start duplicates and automatically keep the last clean take of every clause.
2. **Edit-by-Transcript Word Cuts (`transcriptCuts`)**:
   - Inspect transcript word pills in Studio **ScriptPanel -> Edit by Transcript** (or pass `project_configure({ projectPath, transcriptCuts: { mode: "toggle", startMs, endMs } })`).
   - Clicking any word pill toggles non-destructive source-time cuts (`director.timelineCuts` via `toggleTimeCut`) that shift picture, captions, B-roll cues, and PCM audio (`cutPcm`) identically without destructively slicing the raw audio file.
3. **Telemetry Auto-Zoom & Idle Speed-Ramps (`telemetryPlan`)**:
   - For paired continuous screen recordings (`video-clip` with `eventsSrc`), run `project_configure({ projectPath, telemetryPlan: { mode: "zoom-and-ramp", defaultScale: 1.6, idleThresholdMs: 2400, idleRate: 3.0 } })` (or `clickvideo telemetry`) to convert click bursts into smooth Z1 zooms and long waits into crisp 3x speed-ramps (`video-clip.speedRamps`).
4. **Mix, Audio Swap & Deliver**:
   - Enable Score Engine ducking (`duckingDb`, `preset: "auto"`) and run `inspect_visuals({ projectPath, kind: "audio_audit", spectrogram: true })` to verify clarity over BGM.
   - Tune audio levels in seconds using `render_deliverable({ projectPath, target: "remux_audio", videoPath })`, inspect `phone_360_sheet.png` + subtitle `0.82H` clearance via the Clean-Context Blind Critic, and ship `publish_pack` (`captions.srt`, `chapters.txt`, `publish.md`).
