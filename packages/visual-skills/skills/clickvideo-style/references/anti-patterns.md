# Visual Anti-Patterns (Real Craft Failures & Quantitative Fixes)

1. **The PPT Slide Skeleton**: Top kicker (`01 · STEP`) + big headline + 3-line explanatory paragraph + 2 bordered cards sitting static for 12 seconds.
   - *Fix*: Full-bleed animated stage acting out a live mechanism every 2–3s. Move prose into voiceover + calm subtitles; keep only concise anchor callouts on screen.
2. **Under-Specified Primitive Geometry (Vague Prompt → Toy 3D / Flat 2D)**: Jumping straight from a 1-sentence idea to a raw unbeveled `BoxGeometry` / `TubeGeometry` with uniform `roughness: 0.5`, or a flat single-color `roundRect` with `3px` stroke.
   - *Fix*: Write `shot.design` + `lookdev.json` (`clickvideo.lookdev/1`) BEFORE coding. Decompose every hero into 3 tiers (chamfered primary silhouette + recessed secondary sub-assemblies + instanced tertiary fasteners/seams/ticks), apply procedural PBR roughness/bump contrast (`createCraftMaterial`), ground every prop with `createContactShadow` / `drawContactShadow`, and frame with a disciplined `27°–38°` studio lens (`LENS_FOV`). Only reach for `.glb` / Blender / AI sprites when organic sculpting or photoreal raytracing is genuinely needed.
3. **Carnival Multi-Color Glow**: Green base + cyan tube + gold ring + purple halo all competing in one frame.
   - *Fix*: Monochrome ground + disciplined surface contrast + **1 signature accent** (`palette.maxAccents: 1`).
4. **Over-Bloomed White Light Bulbs**: Setting `UnrealBloomPass` threshold `< 1.0` with bright emissive screens, turning displays and surfaces into blinding white glare.
   - *Fix*: Keep `bloomThreshold >= 1.08` and display textures `toneMapped: false` with calibrated diffuse `#E2E6EC`.
5. **Floating Props & Wide-Angle Distortion**: Objects lacking cast/contact shadows viewed through a distorted `65°–90°` camera.
   - *Fix*: Lock `lensFovDeg` within `16°–50°` (`stage.frame`), enable `PCFSoftShadowMap`, and place `createContactShadow` / `drawContactShadow` under every grounded subject.
6. **Naked Jargon Walls for General Audiences**: Dumping unexplained technical acronyms onto non-technical viewers.
   - *Fix*: Run `plan_story_brief(audience: 'general-public')` and dramatize concrete physical analogies first.
