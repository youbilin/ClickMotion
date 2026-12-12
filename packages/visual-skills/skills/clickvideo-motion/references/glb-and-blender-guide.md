# On-Demand `.glb` Models & Optional Headless Blender (`bpy`) Guide

Procedural Three.js (`cv/stage-3d` + `cv/craft-3d`) is the primary 3D medium for hard-surface, architectural, mechanical, and data scenes because every sub-assembly can animate deterministically with `[cue:id]` and keeps projects lightweight. Use external `.glb` assets or Blender **on demand** when a specific video genuinely requires sculpted organic meshes, CAD exports, or offline ray-traced shading.

## 1. Loading Project-Local or User `.glb` Models (`cv/models-3d`)
ClickVideo ships **zero** built-in domain `.glb` models to stay lean.
- Call `list_3d_assets` to discover user models (`~/.clickvideo/models-3d/`) and project-local models (`<projectDir>/assets/models/`).
- Call `import_3d_asset` (`scope: 'project'` preferred for self-contained videos) to validate and import local `.glb` files; record attribution via `document_project_asset`.
- Inside any `code-scene`, load and auto-normalize with:
  ```js
  import { loadModel3D } from 'cv/models-3d';
  const model = await loadModel3D('assets/models/custom-prop.glb', {
    context,
    targetHeight: 3.6,
    restOnFloor: true,
    screenMaterialName: 'Screen', // optional dynamic CanvasTexture binding
    screenCanvas,
  });
  ```

## 2. Optional Headless Blender (`render_blender_shot`)
- Always pass `previewFrames: [1, 30, 60]` first for fast Look-Dev approval before rendering full sequences.
- When `attachToTimeline: true`, the encoded H.264 MP4 attaches cleanly as a `video-clip` on ClickVideo's shared timeline (sharing voiceover, subtitles, and Score Engine music).
- If Blender is not installed on the machine, `render_blender_shot` reports `{ available: false }` so you seamlessly stay in procedural Three.js (`cv/craft-3d`), project `.glb`, or `createStage25D`.
