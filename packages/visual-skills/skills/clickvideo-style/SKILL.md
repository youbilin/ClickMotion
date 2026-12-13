---
name: clickvideo-style
description: ClickVideo V11 Art Direction & Visual Precision Bible — 9 built-in styles plus Reference-to-Style Cloning, zero hardcoded tech-blue fallback, monochrome-plus-one-accent discipline, ground rotation, and 5-dimension Look-Dev critique.
---

# ClickVideo Art Direction & Visual Precision (V11)

## Core Aesthetic Laws: Identity Over House Templates

1. **Zero Default Tech-Blue Fallback**: Never default unprompted scenes to generic dark navy (`#080C17` / `#0F172A`) + cyan glow (`#38BDF8` / `#7DD3FC`). Always read `context.style.activeGround` (`bg`, `surface`, `ink`, `muted`, `accent`, `line`, `mark`) or `--cv-*` tokens so light paper (`editorial-paper`), off-white ceramic (`apple-ceramic`), warm ink, or cloned palettes stay 100% cohesive through every shape, highlight, callout, and `iris`/`glow-veil` transition.
2. **Clone Any Aesthetic From Reference Stills (`style-clone`)**: When a brief calls for a specific film, brand, or editorial look outside the 9 built-in styles, pass 1–4 reference images to `project_configure({ referenceImages: [...], cloneStyleId, cloneStyleName })`. ClickVideo quantizes primary ground/surface/ink/accent polarity + WCAG `>= 4.5` contrast grounds into a reusable user style under `~/.clickvideo/styles/` (leaving all 9 built-in styles untouched). Verify fidelity side-by-side via `inspect_visuals({ kind: 'style_compare', referenceImagePath, generatedImagePath })`.
3. **Monochrome + One Signature Accent**: Pick ONE hero accent color per film (at most 2 where semantic danger/pass contrast requires it). Keep 85%+ of pixels in disciplined ground/surface/ink tones so viewer attention locks instantly onto the active subject.
4. **Anti-Slop Craft Across Every Medium**:
   - **Canvas2D (`cv/kit`)**: Avoid flat rounded cards with uniform borders (`rx = 16px` grid sameness). Layer textured/gradient grounds, grounded contact shadows (`drawContactShadow`), interior hairline relief (`drawBevelStroke`), scale rulers/technical callouts, and subtle film finish (`drawFilmFinish`).
   - **Three.js (`cv/stage-3d`, `cv/craft-3d`)**: Pair beveled/chamfered solids with procedural PBR roughness/metalness contrast (`spread >= 0.15`), seams/instanced detail, softbox IBL, and grounded shadows.
5. **Cinema-Calm Typography & Mobile 360px Check**: Default to `cinema-subtitle` (`phrase-calm`) above clean safe bottom zone (`<= 0.82 * H`), sized to remain crisp even in `phone_360_sheet.png` (360px mobile feed preview).
6. **5-Dimension Look-Dev Critique**: Audit every 1080p keyframe & delivered `hook_sheet.png` for silhouette separation, material contrast, lighting depth, contact grounding, and safe-zone cleanliness. Reject and rework weak shots before release.

## Progressive References
- `references/style-catalog.md` — All 9 built-in Style Skills.
- `references/anti-patterns.md` — Real craft failures and their quantitative fixes.
- `references/anti-slop-rules.md` — Hard anti-AI-slop prohibitions.
