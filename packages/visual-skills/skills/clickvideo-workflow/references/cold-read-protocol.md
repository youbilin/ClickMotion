# Cold-Read & 5-Dimension Look-Dev Visual Audit Protocol

Never trust your own mental model of what the code *intended* to draw. Rendered 1080p pixels are the only evidence.

## The 5-Dimension Look-Dev Gate (Run via `render_scene_keyframes` / `review_production_shot` / `cold_read_audit`)
1. **Silhouette & 3-Tier Form (`silhouette`)**: Look at the 1080p still as a total stranger for 3 seconds. Is the main subject immediately recognizable as a proportioned, multi-part assembly (primary mass + secondary structure + tertiary chamfers/seams/fasteners/ticks), or does it read as raw single boxes/rects?
2. **Material & Surface Contrast (`materialContrast`)**: Do surfaces show genuine tactile variety (roughness/metalness spread, procedural brushed/ceramic/hatched/paper texture, specular catch-lights) rather than flat uniform plastic or plain solid `fillRect`?
3. **Lighting Depth & Atmosphere (`lightingDepth`)**: Are foreground, midground, and background clearly separated by key/fill/rim lighting, lens perspective (`10°–75°` FOV), and restrained 1-accent exposure (`bloomThreshold >= 1.05`, zero white glare blowout)?
4. **Contact Grounding (`contactGrounding`)**: Does every grounded object sit with real physical weight via cast shadows + soft AO contact shadows (`createContactShadow` / `drawContactShadow`), with zero floating props?
5. **Safe Zones, Clarity & Action Cadence (`safeZones`)**: Is every on-screen label readable in 1.5s, free of collisions and bottom-18% caption intrusion, with zero PPT slide-header walls, and does the contact sheet show real cause-and-effect state changes every 2–3 seconds?

**Hard Gate**: If ANY of the 5 dimensions fails, DO NOT render the full MP4. Diagnose the exact specification defect in `lookdev.json` / `shot.design` (geometry decomposition, PBR texture/roughness pair, lighting ratio, contact shadow, or camera framing), refine the scene via `rework_production_shot` (or bring in an on-demand `.glb` / Blender / AI sprite ONLY if the subject genuinely requires organic sculpting or photoreal raytracing), and re-verify the 1080p still.
