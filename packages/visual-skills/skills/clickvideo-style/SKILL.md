---
name: clickvideo-style
description: ClickVideo Art Direction & Visual Precision Bible — 9 Style Skills, monochrome-plus-one-accent discipline, material & lighting contrast, 3-tier structural craft, ground rotation, and 5-dimension Look-Dev bans.
---

# ClickVideo Art Direction & Visual Precision

## The Two Laws That Separate Studio Craft from AI Slop: Restraint + Precision
1. **One Signature Accent**: Pick ONE hero accent color per story (at most 2 if semantic red/green contrast is essential). Everything else stays disciplined monochrome charcoal/slate/off-white or warm paper/ink. **Never** put green + cyan + yellow + purple + red all glowing together in the same frame!
2. **Design Precision Before Code (Every Medium Can Be Studio-Grade)**:
   - Three.js, Canvas2D, and SVG are all capable of broadcast/cinema quality **when specified quantitatively** — never treat rough output as a reason to abandon a medium; fix the design spec!
   - Lock `lookdev.json` (`clickvideo.lookdev/1`) at G4: lens FOV (`10°–75°`), focal anchor above caption band (`y <= 0.82`), ≥ 2 depth planes, ≥ 2 contrasting surface materials (`roughness` spread `>= 0.15` or `metalness` spread `>= 0.25`), 3-point lighting + grounded contact shadows, and 3-tier structural detail (`primary` / `secondary` / `tertiary`).
3. **Anti-Demo-UI & Anti-Toy-3D Craft Law**:
   - **Canvas2D**: Never draw flat single-color `roundRect` boxes with thick uniform strokes. Use the 6-pass pipeline: `drawTexturedFill` ground → `drawContactShadow` → `drawSurfacePanel` → `drawTexturedFill` / `drawBevelStroke` interior relief → `drawTechnicalCallout` / `drawScaleRuler` / `drawLucideIcon` → `drawFilmFinish`.
   - **Three.js**: Never leave raw single `BoxGeometry` / `CylinderGeometry` meshes with flat uniform `roughness: 0.5` floating in space. Combine chamfered primary forms (`createBeveledBlock` / `createChamferedExtrude` / `createLatheSolid`), procedural PBR maps (`createCraftMaterial`), hairline seams & instanced fasteners (`createStructuralSeams` / `createInstancedGrid`), studio softbox IBL (`envStyle: 'softbox'`), and `createContactShadow`.
4. **Cinema-Grade Calm Subtitles (Zero 2-Char Stutter)**:
   - Default to `cinema-subtitle` (frameless optical double-stroke + soft depth shadow + automatic dark-ivory / light-ink adaptation) with `syncMode: 'phrase-calm'` so full phrases stay rock-steady and only intentional `**emphasis**` keywords highlight in the hero accent + fine underline. Never use choppy 2-character jumping karaoke; only opt into `syncMode: 'smooth-sweep'` (continuous single-line glide) for short-form social reels.
   - Match subtitle typography to the story via `fontPreset` (`editorial-zhongsong`, `editorial-kai`, `editorial-fangsong`, `magazine-serif`, `creator-bold`, `modern-sans`), or drop custom `.ttf/.otf/.woff2` fonts into `~/.clickvideo/fonts/` or `<projectDir>/assets/fonts/` for automatic Chromium + Skia loading.
5. **5-Dimension Look-Dev Visual Audit**: Inspect every 1080p keyframe as a stranger who has never seen the code (silhouette, material contrast, lighting depth, contact grounding, safe zones). If any dimension fails, reject and refine via `rework_production_shot`.

## Progressive References
- `references/style-catalog.md` — All 9 built-in Style Skills.
- `references/anti-patterns.md` — Real craft failures and their quantitative fixes.
- `references/anti-slop-rules.md` — Hard anti-AI-slop prohibitions.
