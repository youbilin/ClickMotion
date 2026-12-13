---
name: clickvideo-style
description: ClickVideo v1.0.0 (V12) Art Direction & Visual Precision Bible — 9 built-in styles plus Reference-to-Style Cloning, Studio live clone integration, zero hardcoded tech-blue fallback, monochrome-plus-one-accent discipline, ground rotation, 0.82H safe zones, and Blind Critic look-dev verification.
---

# ClickVideo Art Direction & Visual Precision (V12 / `v1.0.0`)

## Core Aesthetic Laws: Identity Over House Templates

1. **Exact 9 Built-In Styles + Ground Rotation**: Select from the 9 built-in Style Skills via `project_inspect({ action: 'catalog', catalog: 'styles' })`:
   - `apple-ceramic`, `blueprint-chalk`, `broadcast-data`, `cyber-terminal`, `editorial-paper`, `kinetic-punch`, `obsidian-glass`, `painted-ink`, `warm-studio`.
   Rotate scene `groundVariant` across `['auto', 'primary', 'alt', 'contrast', 'accent']` so adjacent scenes sustain clear contrast without visual fatigue.
2. **Zero Default Tech-Blue Fallback**: Never default unprompted scenes to generic dark navy (`#080C17` / `#0F172A`) + cyan glow (`#38BDF8` / `#7DD3FC`). Always read `context.style.activeGround` (`bg`, `surface`, `ink`, `muted`, `accent`, `line`, `mark`) or `--cv-*` tokens so light paper (`editorial-paper`), off-white ceramic (`apple-ceramic`), warm ink, or cloned palettes stay 100% cohesive through every shape, highlight, callout, and `iris`/`glow-veil` transition.
3. **Clone Any Aesthetic From Reference Stills (`style-clone`)**: Pass 1–4 reference images via `project_configure({ referenceImages: [...], cloneStyleId, cloneStyleName })` or directly inside **Studio PropsPanel -> Reference Style Clone** (`clone_style`). ClickVideo quantizes primary ground/surface/ink/accent polarity + WCAG `>= 4.5` contrast grounds into a reusable user style under `~/.clickvideo/styles/` (leaving all 9 built-in styles untouched). Verify fidelity side-by-side via `inspect_visuals({ kind: 'style_compare', referenceImagePath, generatedImagePath })`.
4. **Monochrome + One Signature Accent**: Pick ONE hero accent color per film (at most 2 where semantic danger/pass contrast requires it). Keep 85%+ of pixels in disciplined ground/surface/ink tones so viewer attention locks instantly onto the active subject.
5. **Anti-Slop Craft Across Every Medium**:
   - **Canvas2D (`cv/kit`)**: Avoid flat rounded cards with uniform borders (`rx = 16px` grid sameness). Layer textured/gradient grounds, grounded contact shadows (`drawContactShadow`), interior hairline relief (`drawBevelStroke`), scale rulers/technical callouts, and subtle film finish (`drawFilmFinish`).
   - **Three.js (`cv/stage-3d`, `cv/craft-3d`)**: Pair beveled/chamfered solids with procedural PBR roughness/metalness contrast (`spread >= 0.15`), seams/instanced detail, softbox IBL, and grounded shadows.
6. **Cinema-Calm Typography, `0.82H` Safe Zone & Mobile 360px Check**: Default to `cinema-subtitle` (`phrase-calm`) above the bottom-18% safe zone (`<= 0.82 * H`, inspectable live with Studio `Preview`'s `0.82H` overlay toggle), sized to remain crisp even in `production/phone_360_sheet.png` (360px mobile feed preview).
7. **Look-Dev & Clean-Context Blind Critic Audit**: Audit Frame 0 (`hook_sheet.png`), mobile scale (`phone_360_sheet.png`), silhouette separation, material contrast, lighting depth, contact grounding, and safe-zone cleanliness (`Studio QaReview` + `critique-rubric.md`). Pin spatial fixes as `reviewNotes` and resolve before release.

## Progressive References
- `references/style-catalog.md` — All 9 built-in Style Skills.
- `references/anti-patterns.md` — Real craft failures and their quantitative fixes.
- `references/anti-slop-rules.md` — Hard anti-AI-slop prohibitions.
