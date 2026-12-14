# ClickMotion sample bank

The seven original WAV assets in this directory are dedicated to the public domain under CC0 1.0. This dedication covers the generated samples only. No third-party recordings are included.

Run `node apps/motion-engine/scripts/build-audio.mjs` from the repository root to regenerate the 48 kHz mono bank. A seeded noise source excites damped resonators for key, glass, sub and ambient layers. Air uses swept noise. The mixer overlaps loop boundaries and offsets the stereo channels.
