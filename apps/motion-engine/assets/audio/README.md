# ClickMotion sample bank

All nine WAV files are CC0 1.0, mono PCM16 at 48 kHz. Playback is offline. The three ambient beds, air and sub are original ClickMotion samples dedicated to the public domain under CC0 1.0. Run `node apps/motion-engine/scripts/build-audio.mjs` from the repository root to regenerate those five sounds.

Four cues come from [UI SFX](https://github.com/romainsimon/uisfx/tree/9950fe66f993a6660dab9c2651dcbcd899ffd83b/packages/uisfx/sounds) by Yuki Capital. They are procedurally designed sounds. See the upstream [audio dedication](LICENSE-UISFX) and [pinned source paths and SHA-256 hashes](uisfx.json). Only the listed Ogg files under `packages/uisfx/sounds` are used.

| Transition | Cue | Source | Purpose |
|---|---|---|---|
| Hard cut | snap.wav | studio/snap | Short edit point |
| Trace continuation | key.wav | mechanical/press | Lower switch attack for terminal actions |
| Token morph | glass.wav | glass/snap | Short pitched decay during the token change |
| Camera pan | swipe.wav | studio/swipe | Soft lateral motion, distinct from the zoom swell |

To rebuild all nine, pass the local directory of the pinned UI SFX checkout as the first argument to the same command. The importer verifies the source digests before replacing any imported cues, decodes with FFmpeg, sets a 0.8 peak before endpoint ramps and writes PCM. Decoder versions can produce slight rounding differences. No external code or remote downloads are needed during export.

For future changes, verify the license of each asset, pin its original revision, compare against the existing mix under narration and check for clipped attacks, intrusive tails and redundant cues. Run `node --test tests/v3-audio.test.mjs` for format, size, 100 ms levels, mastering and cache checks. The sample bank must stay below 5 MB.
