---
name: clickvideo-motion
description: ClickVideo v4.5 Hybrid 2D+3D Motion Engineering — when to use 2.5D HTML/CSS UI, Dark System Maps, 2D SVG/Canvas mechanisms, and selective minimalist matte 3D dioramas (`cv/kit`, `cv/stage-3d`, `cv/prefabs-3d`).
---

# ClickVideo v4.5 Hybrid 2D + Selective 3D Motion Engineering

## Anti-Textbook Law: ACT OUT THE MECHANISM — NEVER Bob Static Stickers!
- **Multi-Scene Pacing (8–16s per scene)**: A 60–80s explainer MUST be cut into **5–7 distinct animated scenes** (with ground rotation `light ↔ dark` and shape-continuity transitions). NEVER stretch 1 single pan/stage across 60+ seconds!
- **Every 2 Seconds = A Visible Cause-and-Effect Change**: Static PNGs bobbing `±6px` while a sprite glides past is **FORBIDDEN** (it feels like reading a textbook). Every voiceover claim MUST visibly transform on screen:
  - *Encryption* → zoom inside the bubble, watch text flip character-by-character into gibberish, watch a cafe Wi-Fi eavesdropper copy it and fail to decode!
  - *Persistent Connection* → split-screen live race (stop-and-go red-light handshakes vs heartbeat-propped express lane blasting past at 4× speed)!
  - *Incremental Sync* → real subway train plunging into a dark tunnel (`0 格无服务`), messages piling into numbered cloud cubbies `#103/#104/#105`, train exiting tunnel, bookmark `#102 vs #105` flashing and cascading all 3 missed messages in exact order!
  - *Offline Push* → OS cross-section where a hand swipes the app away (`ZZZ 进程休眠`), while the OS system push rail stays glowing and lights up the lockscreen banner!

## Medium Selection Matrix (Pick the Right Medium for Every Shot!)

| Visual Subject | Best Medium (DO THIS) | Anti-Pattern (NEVER DO THIS) |
| --- | --- | --- |
| **Phone / App UI / Chat / Notification** | **2.5D HTML/CSS Glass Mockup** (`createPhone25DElement` + CSS `perspective()` + 3D particle terrain behind it) | Blurry WebGL box texture with tubes sticking out |
| **Cross-City / Network Route / Data Travel** | **Dark Editorial System Street-Map** (`drawSystemMap` with glowing Bezier beam, radar rings, huge letter-spaced watermarks) | Thick 3D `TubeGeometry` plastic plumbing pipes with metal rings |
| **Encryption / Protocol / SyncKey / State Machine** | **2D Crisp Vector / Mono Matrix Mechanism** (animated UTF-8 → hex → ciphertext grid, sliding SyncKey cursor tape, Shiki code morph) | Toy 3D padlock geometry or crude `fillRect` boxes |
| **Server Room / Hardware / Memory Architecture** | **Minimalist Matte Architectural 3D Diorama** (`createCinemaStage3D` + `createMinimalistServerDiorama3D`: monochrome matte blocks in depth rows + **1** glowing accent blade + soft shadows + `projectLabel`) | Carnival rainbow LEDs, 5 clashing colors, uncalibrated bloom blowing out white |
| **Abstract Depth / Title Backdrops** | **Three.js Generative Layer** (`createTerrainLayer`, `createLiquidLayer`, `createParticleCloudLayer` with `.project()` 2D lines) | Empty flat background or repetitive purple blobs |

## Bloom & Lighting Discipline (Learned from Real Failures)
- Keep `UnrealBloomPass` `threshold >= 1.05` so normal white text/surfaces NEVER blow out into white light bulbs.
- Use **at most 1 signature accent color** in 3D dioramas; surround it with dark matte monochrome architecture (`roughness: 0.68–0.78`) and back depth rows (`z = -3.6, -5.8`) for genuine cinema depth.
- Never wire discontinuous beat spikes onto camera/text transforms; keep all motion C1-continuous and silky smooth.

## Progressive References
- `references/cinema-3d-guide.md` — `cv/stage-3d`, `cv/prefabs-3d`, and `cv/kit` hybrid 2D+3D primitives.
- `references/motion-kit-api.md` — Core choreography, typography, SVG, and Painted-Ink APIs.
- `references/mechanisms-cookbook.md` — 12 visual mechanism recipes.
- `references/deterministic-pitfalls.md` — Determinism & GPU WebGL checklist.
