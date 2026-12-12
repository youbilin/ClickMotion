---
name: clickvideo-style
description: ClickVideo v4.5 Art Direction & Restraint Bible — 9 Style Skills, monochrome-plus-one-accent discipline, ground rotation, brandOverride, and Cold-Read anti-slop bans.
---

# ClickVideo v4.5 Art Direction & Visual Restraint

## The Single Rule That Separates Cinema from AI Slop: Restraint
1. **One Signature Accent**: Pick ONE hero accent color per story (e.g. WeChat green `#07C160`, Case File red `#FF2D2A`, Broadcast gold `#F5B841`). Everything else stays disciplined monochrome charcoal/slate/off-white or warm paper/ink. **Never** put green + cyan + yellow + purple + red all glowing together in the same frame!
2. **Combine 2D Sharpness with Selective 3D Depth**: Let crisp HTML/SVG typography, dark system maps, and real 2.5D UI mockups carry information clarity; use Three.js ONLY for atmospheric generative layers or clean matte architectural 3D dioramas.
3. **Cold-Read Every Still**: Look at your rendered 1080p frame like a viewer who has never seen your code. If any element looks like a plastic toy, crude box diagram, or over-bloomed white blob, reject and redesign immediately.
4. **Anti-Demo-UI Craft Law (No Programmer Wireframe Styling!)**:
   - **Never** draw containers as a flat single-color `roundRect` with a thick uniform `3px` stroke — always use `drawSurfacePanel` (layered contact/ambient shadow + subtle gradient sheen + 1px top specular highlight rim).
   - **Never** use colored squares as placeholder app icons or 3 flat bars as a "server" — render crisp vector icons with `drawLucideIcon` (250 offline Lucide icons) and layered hardware bevels/vents/specular highlights.
   - **Never** draw bare wireframe phones or flat 2-rect vehicles/props — give devices chamfered metallic bezels, authentic status bars (`19:02`, 5G, battery), avatars, tailed bubbles, and give 2D illustrated environments (like a train & tunnel) multi-layer depth (distant skyline, viaduct pillars, sculpted masonry arch, overhead light cones, metallic highlights, bogie wheels).
   - Always finish every scene with `drawFilmFinish(ctx, W, H, { dark })` (subtle deterministic micro-grain + directional studio light wash + vignette) so frames read like After Effects broadcast art rather than raw HTML5 Canvas.

## Progressive References
- `references/style-catalog.md` — All 9 built-in Style Skills.
- `references/anti-slop-rules.md` — Hard anti-AI-slop prohibitions.
