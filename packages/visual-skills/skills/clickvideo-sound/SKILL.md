---
name: clickvideo-sound
description: ClickVideo v1.0.0 (V12) Score Engine, musical in-key transition SFX, 100ms RMS audio dynamics auditing, pre-payoff breathing silence, stream-copy remux_audio iteration, Edit-by-Transcript PCM cut sync, and one-take human voice split-take.
---

# ClickVideo Music, Voice & Sound Design (V12 / `v1.0.0`)

## Core Sound Principles

1. **Shared-Timeline Procedural Score & Chapter Arc**: Prefer Score Engine (`enabled: true, preset: 'auto', chapterArc: true`) over static background loops. Assign every scene an `energyLevel` (`'intro'`, `'lead'`, `'deep-dive'`, `'climax'`, `'outro'`) so technical explanations in `deep-dive` naturally sit **3–6 dB RMS quieter** beneath narration.
2. **In-Key Musical Transition SFX (Restrained)**: Default to `transitionSfxMode: 'musical-restrained'`. Keep ~40–50% of normal cuts silent, cap hard hits (`maxImpacts: 4`), and let pitched cues transpose smoothly to the bar's chord instead of stacking harsh white-noise whooshes.
3. **Pacing With Breath (`breathAfterMs` & Pre-Hero Silence)**: Leave intentional silence (`breathAfterMs: 400..700ms`) right before major revelations or callbacks so viewers process the turn and contrast feels earned.
4. **One-Take Human Voice Retiming (`split_take`) & Edit-by-Transcript (`cutPcm`)**:
   - Speakers can record all blocks in one continuous take and immediately re-read any stumbled sentence. Call `voice_produce({ projectPath, action: 'split_take', audioPath, transcriptWords })` (or use Studio Dubbing **智能拆条 (保留最后一遍)**) — ClickVideo selects the **final clean read** of every block, trims WAV segments, updates captions/cues, and realigns scenes. For TTS, prefer `qwen-audio-3.1-tts-flash` with `script.cast`.
   - Clicking transcript words (`transcriptCuts` / `toggleTimeCut`) updates `director.timelineCuts` so `cutPcm` splices source audio identically with picture and subtitles without destructive source re-recording.
5. **100ms Audio Dynamics Audit + Instant `remux_audio`**:
   - Run `inspect_visuals({ projectPath, kind: 'audio_audit', spectrogram: true })` (also surfaced visually in Studio 2.0 `QaReview`) to verify LUFS (`[-16, -12]`), True Peak (`<= -0.5 dBTP`), Voice-to-BGM SNR (`>= 7 dB`), plus **100ms dynamics telemetry** (`metrics.dynamics`: `loudest100msMs`, `loudest100msDb`, `nonVoicePeakMs`, `silenceSpans >= 400ms`, `hasPreHeroBreath`, `dynamicSpreadDb`).
   - Whenever you fix volume, ducking, BGM, transcript cuts, or retakes after a video render, swap the mix instantaneously via `render_deliverable({ projectPath, target: 'remux_audio', videoPath })` (`-c:v copy`, zero frame re-render).

## Progressive References
- `references/score-arrangement.md` — All 9 style musical presets & section energy guide.
- `references/transition-sfx-rules.md` — Visual transition -> musical SFX mapping & restraint rules.
- `references/audio-audit-guide.md` — Reading `showspectrumpic` spectrograms and fixing mix warnings.
