---
name: clickvideo-sound
description: ClickVideo V11 Score Engine, musical in-key transition SFX, 100ms RMS audio dynamics auditing, pre-payoff breathing silence, stream-copy remux_audio iteration, and one-take human voice split-take.
---

# ClickVideo Music, Voice & Sound Design (V11)

## Core Sound Principles

1. **Shared-Timeline Procedural Score & Chapter Arc**: Prefer Score Engine (`enabled: true, preset: 'auto', chapterArc: true`) over static background loops. Assign every scene an `energyLevel` (`intro`, `lead`, `deep-dive`, `climax`, `outro`) so technical explanations in `deep-dive` naturally sit **3–6 dB RMS quieter** beneath narration.
2. **In-Key Musical Transition SFX (Restrained)**: Default to `transitionSfxMode: 'musical-restrained'`. Keep ~40–50% of normal cuts silent, cap hard hits (`maxImpacts: 4`), and let pitched cues transpose smoothly to the bar's chord instead of stacking harsh white-noise whooshes.
3. **Pacing With Breath (`breathAfterMs` & Pre-Hero Silence)**: Leave intentional silence (`breathAfterMs: 400..700ms`) right before major revelations or callbacks so viewers process the turn and contrast feels earned.
4. **One-Take Human Voice Retiming (`split_take`)**: Speakers can record all blocks in one continuous take and immediately re-read any stumbled sentence. Call `voice_produce({ projectPath, action: 'split_take', audioPath, transcriptWords })` — ClickVideo selects the **final clean read** of every block, trims WAV segments, updates captions/cues, and realigns scenes. For TTS, prefer `qwen-audio-3.1-tts-flash` with `script.cast`.
5. **100ms Audio Dynamics Audit + Instant `remux_audio`**:
   - Run `inspect_visuals({ projectPath, kind: 'audio_audit', spectrogram: true })` to verify LUFS (`[-16, -12]`), True Peak (`<= -0.5 dBTP`), Voice-to-BGM SNR (`>= 7 dB`), plus V11 **100ms dynamics telemetry** (`metrics.dynamics`: `loudest100msMs`, `loudest100msDb`, `nonVoicePeakMs`, `silenceSpans >= 400ms`, `hasPreHeroBreath`, `dynamicSpreadDb`).
   - Whenever you fix volume, ducking, BGM, or retakes after a video render, swap the mix instantaneously via `render_deliverable({ projectPath, target: 'remux_audio', videoPath })` (`-c:v copy`, zero frame re-render).

## Progressive References
- `references/score-arrangement.md` — All 9 style musical presets & section energy guide.
- `references/transition-sfx-rules.md` — Visual transition -> musical SFX mapping & restraint rules.
- `references/audio-audit-guide.md` — Reading `showspectrumpic` spectrograms and fixing mix warnings.
