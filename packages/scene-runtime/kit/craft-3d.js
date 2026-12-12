/**
 * ClickVideo Domain-Agnostic 3D Craft Primitives (`cv/craft-3d`).
 *
 * Pure-code, zero external binary assets, 100% deterministic.
 * Replaces flat uniform-roughness "plastic toy" WebGL with studio PBR micro-surface maps,
 * chamfered hard-surface solids, precision lathe profiles, structural hairline seams,
 * instanced tertiary detail arrays, grounded AO contact shadows, and calibrated lens framing.
 */

import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons';
import { clamp01, seededRandom } from './choreo.js';

/** 35mm-equivalent vertical FOV presets (degrees) for disciplined studio framing. */
export const LENS_FOV = Object.freeze({
  wide24: 53,
  editorial35: 38,
  normal50: 27,
  portrait85: 16,
  macro105: 13,
});

/** Calibrated monochrome & architectural PBR material recipes (pair high/low roughness for realism). */
export const CRAFT_MATERIAL_PRESETS = Object.freeze({
  'anodized-dark': { color: '#1E242E', metalness: 0.72, roughness: 0.34, texture: 'brushed-metal', bumpScale: 0.008, clearcoat: 0.12 },
  'brushed-aluminum': { color: '#B9C2CE', metalness: 0.88, roughness: 0.26, texture: 'brushed-metal', bumpScale: 0.012, clearcoat: 0.08 },
  'matte-ceramic': { color: '#E8E4DC', metalness: 0.04, roughness: 0.74, texture: 'matte-ceramic', bumpScale: 0.01, clearcoat: 0.04 },
  'warm-stone': { color: '#CFC6B8', metalness: 0.02, roughness: 0.86, texture: 'matte-ceramic', bumpScale: 0.022 },
  'architectural-panel': { color: '#27303D', metalness: 0.32, roughness: 0.62, texture: 'panel-grid', bumpScale: 0.018 },
  'precision-knurl': { color: '#394353', metalness: 0.82, roughness: 0.32, texture: 'knurled', bumpScale: 0.028 },
  'warm-wood': { color: '#8A6B4F', metalness: 0.02, roughness: 0.72, texture: 'wood-grain', bumpScale: 0.016 },
  'optical-glass': { color: '#D8ECFF', metalness: 0.05, roughness: 0.08, transmission: 0.72, transparent: true, opacity: 0.42, clearcoat: 1.0, ior: 1.48 },
  'accent-emissive': { color: '#38BDF8', emissive: '#38BDF8', emissiveIntensity: 1.35, metalness: 0.1, roughness: 0.22 },
});

/** Recursively enables shadow casting and receiving across all Mesh descendants. */
export function enableShadows(object3D, { cast = true, receive = true } = {}) {
  if (!object3D) return object3D;
  object3D.traverse((node) => {
    if (node.isMesh) {
      node.castShadow = cast;
      node.receiveShadow = receive;
    }
  });
  return object3D;
}

function makeCanvasTexture(canvas, { repeat = [1, 1], srgb = false, anisotropy = 8 } = {}) {
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeat[0] ?? 1, repeat[1] ?? 1);
  tex.anisotropy = anisotropy;
  tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Generates deterministic procedural PBR roughnessMap + bumpMap (and optional subtle albedo map)
 * on offscreen canvases. Eliminates the flat uniform-shader "plastic Three.js" look.
 */
export function createProceduralPbrMaps(kind = 'matte-ceramic', {
  size = 256,
  seed = 101,
  repeat = [1, 1],
  contrast = 1.0,
  gridDivisions = 4,
} = {}) {
  const s = Math.max(64, Math.min(512, Math.round(size)));
  const roughCanvas = document.createElement('canvas');
  roughCanvas.width = s;
  roughCanvas.height = s;
  const rctx = roughCanvas.getContext('2d');

  const bumpCanvas = document.createElement('canvas');
  bumpCanvas.width = s;
  bumpCanvas.height = s;
  const bctx = bumpCanvas.getContext('2d');

  const rImg = rctx.createImageData(s, s);
  const bImg = bctx.createImageData(s, s);
  const rd = rImg.data;
  const bd = bImg.data;
  const c = Math.max(0.2, Math.min(2.0, Number(contrast) || 1));

  if (kind === 'brushed-metal') {
    // Directional horizontal streaks with subtle cross-grain roughness modulation
    const rowBase = new Float32Array(s);
    for (let y = 0; y < s; y += 1) {
      rowBase[y] = (seededRandom(seed, y * 3) - 0.5) * 0.7
        + Math.sin((y / s) * Math.PI * 22 + seededRandom(seed + 5, y) * 1.4) * 0.3;
    }
    for (let y = 0; y < s; y += 1) {
      for (let x = 0; x < s; x += 1) {
        const idx = (y * s + x) * 4;
        const micro = (seededRandom(seed + 17, y * s + x) - 0.5) * 0.28;
        const streak = rowBase[y] * 0.65 + Math.sin((x / s) * Math.PI * 4 + y * 0.15) * 0.12 + micro;
        const bVal = Math.round(clamp01(0.5 + streak * 0.38 * c) * 255);
        const rVal = Math.round(clamp01(0.68 - streak * 0.24 * c) * 255);
        rd[idx] = rd[idx + 1] = rd[idx + 2] = rVal; rd[idx + 3] = 255;
        bd[idx] = bd[idx + 1] = bd[idx + 2] = bVal; bd[idx + 3] = 255;
      }
    }
    rctx.putImageData(rImg, 0, 0);
    bctx.putImageData(bImg, 0, 0);
  } else if (kind === 'panel-grid') {
    // Architectural recessed seams + micro-textured satin panel interior
    for (let y = 0; y < s; y += 1) {
      for (let x = 0; x < s; x += 1) {
        const idx = (y * s + x) * 4;
        const grain = (seededRandom(seed + 29, y * s + x) - 0.5) * 0.16 * c;
        const bVal = Math.round(clamp01(0.72 + grain) * 255);
        const rVal = Math.round(clamp01(0.76 + grain * 0.8) * 255);
        rd[idx] = rd[idx + 1] = rd[idx + 2] = rVal; rd[idx + 3] = 255;
        bd[idx] = bd[idx + 1] = bd[idx + 2] = bVal; bd[idx + 3] = 255;
      }
    }
    rctx.putImageData(rImg, 0, 0);
    bctx.putImageData(bImg, 0, 0);

    const step = s / Math.max(1, Math.round(gridDivisions));
    const drawSeams = (ctx, grooveColor, bevelColor) => {
      ctx.strokeStyle = grooveColor;
      ctx.lineWidth = Math.max(2, s * 0.012);
      ctx.beginPath();
      for (let i = 0; i <= gridDivisions; i += 1) {
        const p = Math.round(i * step) + 0.5;
        ctx.moveTo(p, 0); ctx.lineTo(p, s);
        ctx.moveTo(0, p); ctx.lineTo(s, p);
      }
      ctx.stroke();
      ctx.strokeStyle = bevelColor;
      ctx.lineWidth = Math.max(1, s * 0.006);
      ctx.beginPath();
      for (let i = 0; i < gridDivisions; i += 1) {
        const p = Math.round(i * step) + Math.max(2, s * 0.012);
        ctx.moveTo(p, 0); ctx.lineTo(p, s);
        ctx.moveTo(0, p); ctx.lineTo(s, p);
      }
      ctx.stroke();
    };
    drawSeams(bctx, '#181818', '#EAEAEA');
    drawSeams(rctx, '#F0F0F0', '#A8A8A8');
  } else if (kind === 'knurled') {
    const freq = Math.max(6, Math.round(gridDivisions * 3));
    for (let y = 0; y < s; y += 1) {
      for (let x = 0; x < s; x += 1) {
        const idx = (y * s + x) * 4;
        const u = (x / s) * freq;
        const v = (y / s) * freq;
        const d1 = Math.abs(((u + v) % 1) - 0.5) * 2;
        const d2 = Math.abs((((u - v) % 1) + 1) % 1 - 0.5) * 2;
        const pyramid = Math.min(d1, d2);
        const bVal = Math.round(clamp01(0.15 + pyramid * 0.85 * c) * 255);
        const rVal = Math.round(clamp01(0.85 - pyramid * 0.35 * c) * 255);
        rd[idx] = rd[idx + 1] = rd[idx + 2] = rVal; rd[idx + 3] = 255;
        bd[idx] = bd[idx + 1] = bd[idx + 2] = bVal; bd[idx + 3] = 255;
      }
    }
    rctx.putImageData(rImg, 0, 0);
    bctx.putImageData(bImg, 0, 0);
  } else if (kind === 'wood-grain' || kind === 'paper-grain') {
    const isWood = kind === 'wood-grain';
    for (let y = 0; y < s; y += 1) {
      for (let x = 0; x < s; x += 1) {
        const idx = (y * s + x) * 4;
        const u = x / s;
        const v = y / s;
        const wave = isWood
          ? Math.sin((v * 18 + Math.sin(u * Math.PI * 2) * 0.8) * Math.PI) * 0.5 + 0.5
          : (seededRandom(seed + 41, y * s + x) * 0.7 + seededRandom(seed + 43, Math.floor(y / 2) * s + x) * 0.3);
        const fine = (seededRandom(seed + 53, y * s + x) - 0.5) * 0.22;
        const bVal = Math.round(clamp01(0.5 + (wave - 0.5) * 0.55 * c + fine) * 255);
        const rVal = Math.round(clamp01(0.78 - (wave - 0.5) * 0.22 * c) * 255);
        rd[idx] = rd[idx + 1] = rd[idx + 2] = rVal; rd[idx + 3] = 255;
        bd[idx] = bd[idx + 1] = bd[idx + 2] = bVal; bd[idx + 3] = 255;
      }
    }
    rctx.putImageData(rImg, 0, 0);
    bctx.putImageData(bImg, 0, 0);
  } else {
    // 'matte-ceramic' fine mineral micro-grain (2-octave deterministic noise)
    const coarseN = Math.max(16, s >> 2);
    const coarse = new Float32Array(coarseN * coarseN);
    for (let i = 0; i < coarse.length; i += 1) coarse[i] = seededRandom(seed + 3, i) - 0.5;
    for (let y = 0; y < s; y += 1) {
      const cy = Math.floor((y / s) * coarseN) % coarseN;
      for (let x = 0; x < s; x += 1) {
        const cx = Math.floor((x / s) * coarseN) % coarseN;
        const idx = (y * s + x) * 4;
        const fine = seededRandom(seed + 11, y * s + x) - 0.5;
        const val = coarse[cy * coarseN + cx] * 0.45 + fine * 0.55;
        const bVal = Math.round(clamp01(0.5 + val * 0.42 * c) * 255);
        const rVal = Math.round(clamp01(0.76 + val * 0.26 * c) * 255);
        rd[idx] = rd[idx + 1] = rd[idx + 2] = rVal; rd[idx + 3] = 255;
        bd[idx] = bd[idx + 1] = bd[idx + 2] = bVal; bd[idx + 3] = 255;
      }
    }
    rctx.putImageData(rImg, 0, 0);
    bctx.putImageData(bImg, 0, 0);
  }

  const roughnessMap = makeCanvasTexture(roughCanvas, { repeat, srgb: false });
  const bumpMap = makeCanvasTexture(bumpCanvas, { repeat, srgb: false });
  return {
    roughnessMap,
    bumpMap,
    dispose() {
      roughnessMap.dispose();
      bumpMap.dispose();
    },
  };
}

/**
 * Creates a calibrated PBR material (`MeshPhysicalMaterial` when clearcoat/transmission is used,
 * otherwise `MeshStandardMaterial`) with optional procedural roughness & bump maps.
 */
export function createCraftMaterial(presetOrOpts = 'anodized-dark', overrides = {}) {
  const base = typeof presetOrOpts === 'string'
    ? { ...(CRAFT_MATERIAL_PRESETS[presetOrOpts] || CRAFT_MATERIAL_PRESETS['matte-ceramic']), ...overrides }
    : { ...presetOrOpts, ...overrides };

  let maps = null;
  if (base.texture && base.texture !== 'none') {
    maps = createProceduralPbrMaps(base.texture, {
      size: base.textureSize || 256,
      seed: base.seed ?? 101,
      repeat: base.repeat || [1, 1],
      contrast: base.textureContrast ?? 1.0,
      gridDivisions: base.gridDivisions ?? 4,
    });
  }

  const params = {
    color: base.color ?? '#CBD5E1',
    metalness: base.metalness ?? 0.2,
    roughness: base.roughness ?? 0.6,
    ...(base.emissive ? { emissive: base.emissive, emissiveIntensity: base.emissiveIntensity ?? 1.2 } : {}),
    ...(base.transparent ? { transparent: true, opacity: base.opacity ?? 0.85 } : {}),
    ...(base.side !== undefined ? { side: base.side } : {}),
    ...(maps ? { roughnessMap: maps.roughnessMap, bumpMap: maps.bumpMap, bumpScale: base.bumpScale ?? 0.014 } : {}),
  };

  const needsPhysical = base.clearcoat || base.transmission || base.ior;
  const mat = needsPhysical
    ? new THREE.MeshPhysicalMaterial({
        ...params,
        ...(base.clearcoat ? { clearcoat: base.clearcoat, clearcoatRoughness: base.clearcoatRoughness ?? 0.14 } : {}),
        ...(base.transmission ? { transmission: base.transmission, ior: base.ior ?? 1.48, thickness: base.thickness ?? 0.25 } : {}),
      })
    : new THREE.MeshStandardMaterial(params);

  mat.userData.proceduralMaps = maps;
  return mat;
}

/** Builds a chamfered 3D solid from a `THREE.Shape` or array of 2D `[x, y]` contour points. */
export function createChamferedExtrude(shapeOrPoints, {
  depth = 0.4,
  bevelThickness = 0.035,
  bevelSize = 0.03,
  bevelSegments = 3,
  curveSegments = 24,
  centerZ = true,
} = {}) {
  let shape;
  if (shapeOrPoints instanceof THREE.Shape) {
    shape = shapeOrPoints;
  } else if (Array.isArray(shapeOrPoints) && shapeOrPoints.length >= 3) {
    shape = new THREE.Shape();
    shape.moveTo(shapeOrPoints[0][0], shapeOrPoints[0][1]);
    for (let i = 1; i < shapeOrPoints.length; i += 1) {
      shape.lineTo(shapeOrPoints[i][0], shapeOrPoints[i][1]);
    }
    shape.closePath();
  } else {
    throw new Error('createChamferedExtrude requires a THREE.Shape or at least 3 [x, y] points.');
  }

  const geom = new THREE.ExtrudeGeometry(shape, {
    depth,
    bevelEnabled: bevelThickness > 0 && bevelSize > 0,
    bevelThickness,
    bevelSize,
    bevelSegments,
    curveSegments,
  });
  if (centerZ) geom.translate(0, 0, -depth / 2);
  geom.computeVertexNormals();
  return geom;
}

/** Builds a precision chamfered rounded-box geometry (convenience re-export with sensible studio defaults). */
export function createBeveledBlock(w = 1, h = 1, d = 1, { segments = 4, radius = 0.06 } = {}) {
  const maxR = Math.min(w, h, d) * 0.45;
  return new RoundedBoxGeometry(w, h, d, segments, Math.min(radius, maxR));
}

/** Builds a revolved 3D lathe solid from `[radius, y]` profile control points. */
export function createLatheSolid(profile = [], {
  segments = 48,
  phiStart = 0,
  phiLength = Math.PI * 2,
} = {}) {
  if (!Array.isArray(profile) || profile.length < 2) {
    throw new Error('createLatheSolid requires at least 2 [radius, y] profile points.');
  }
  const pts = profile.map((p) => (p instanceof THREE.Vector2 ? p : new THREE.Vector2(Math.max(0, Number(p[0]) || 0), Number(p[1]) || 0)));
  const geom = new THREE.LatheGeometry(pts, Math.max(12, Math.round(segments)), phiStart, phiLength);
  geom.computeVertexNormals();
  return geom;
}

/** Adds crisp architectural/industrial hairline edge lines onto a BufferGeometry. */
export function createStructuralSeams(geometry, {
  thresholdAngle = 26,
  color = '#94A3B8',
  opacity = 0.28,
} = {}) {
  const edges = new THREE.EdgesGeometry(geometry, thresholdAngle);
  const mat = new THREE.LineBasicMaterial({ color, transparent: true, opacity });
  return new THREE.LineSegments(edges, mat);
}

/**
 * Builds a single-draw-call `InstancedMesh` for tertiary micro-detail arrays
 * (fasteners, louvers, ribs, architectural columns, pins).
 * Each entry in `transforms`: `{ pos?: [x,y,z], rot?: [rx,ry,rz], scale?: number|[sx,sy,sz], color?: string }`.
 */
export function createInstancedGrid(geometry, material, transforms = [], { castShadow = true, receiveShadow = true } = {}) {
  const count = Math.max(1, transforms.length);
  const inst = new THREE.InstancedMesh(geometry, material, count);
  const dummy = new THREE.Object3D();
  const color = new THREE.Color();
  let hasColor = false;

  for (let i = 0; i < transforms.length; i += 1) {
    const t = transforms[i] || {};
    const p = t.pos || [0, 0, 0];
    const r = t.rot || [0, 0, 0];
    dummy.position.set(p[0] || 0, p[1] || 0, p[2] || 0);
    dummy.rotation.set(r[0] || 0, r[1] || 0, r[2] || 0);
    if (Array.isArray(t.scale)) dummy.scale.set(t.scale[0] ?? 1, t.scale[1] ?? 1, t.scale[2] ?? 1);
    else dummy.scale.setScalar(t.scale ?? 1);
    dummy.updateMatrix();
    inst.setMatrixAt(i, dummy.matrix);
    if (t.color) {
      color.set(t.color);
      inst.setColorAt(i, color);
      hasColor = true;
    }
  }
  inst.instanceMatrix.needsUpdate = true;
  if (hasColor && inst.instanceColor) inst.instanceColor.needsUpdate = true;
  inst.castShadow = castShadow;
  inst.receiveShadow = receiveShadow;
  return inst;
}

/**
 * Creates a grounded soft AO contact shadow plane to eliminate the "floating 3D prop" look.
 */
export function createContactShadow({
  width = 4,
  depth = 4,
  opacity = 0.48,
  color = '#050811',
  y = 0.004,
} = {}) {
  const size = 256;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d');
  const rgb = new THREE.Color(color);
  const r = Math.round(rgb.r * 255);
  const g = Math.round(rgb.g * 255);
  const b = Math.round(rgb.b * 255);
  const cx = size / 2;

  // Dual-pass: tight contact AO core + soft ambient penumbra
  const penumbra = ctx.createRadialGradient(cx, cx, size * 0.04, cx, cx, size * 0.49);
  penumbra.addColorStop(0, `rgba(${r},${g},${b},${clamp01(opacity * 0.72).toFixed(3)})`);
  penumbra.addColorStop(0.52, `rgba(${r},${g},${b},${clamp01(opacity * 0.28).toFixed(3)})`);
  penumbra.addColorStop(1, `rgba(${r},${g},${b},0)`);
  ctx.fillStyle = penumbra;
  ctx.fillRect(0, 0, size, size);

  const core = ctx.createRadialGradient(cx, cx, 0, cx, cx, size * 0.24);
  core.addColorStop(0, `rgba(${r},${g},${b},${clamp01(opacity).toFixed(3)})`);
  core.addColorStop(1, `rgba(${r},${g},${b},0)`);
  ctx.fillStyle = core;
  ctx.fillRect(0, 0, size, size);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const geom = new THREE.PlaneGeometry(width, depth);
  const mat = new THREE.MeshBasicMaterial({
    map: tex,
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
  });
  const mesh = new THREE.Mesh(geom, mat);
  mesh.rotation.x = -Math.PI / 2;
  mesh.position.y = y;
  mesh.renderOrder = 1;
  return mesh;
}

/**
 * Deterministically computes camera position & lookAt to frame any Object3D or Box3 cleanly
 * without awkward cropping or wide-angle distortion.
 */
export function frameObjectBounds(camera, objectOrBox, {
  fill = 0.62,
  azimuthDeg = 28,
  elevationDeg = 18,
  screenOffset = [0, 0],
  apply = true,
} = {}) {
  const box = objectOrBox instanceof THREE.Box3
    ? objectOrBox.clone()
    : new THREE.Box3().setFromObject(objectOrBox);
  const center = new THREE.Vector3();
  const size = new THREE.Vector3();
  box.getCenter(center);
  box.getSize(size);
  const radius = Math.max(0.25, size.length() * 0.5);

  const vFovRad = (camera.fov * Math.PI) / 180;
  const hFovRad = 2 * Math.atan(Math.tan(vFovRad / 2) * (camera.aspect || 16 / 9));
  const limitingHalfFov = Math.min(vFovRad, hFovRad) * 0.5;
  const dist = radius / Math.max(0.15, Math.sin(limitingHalfFov) * clamp01(fill));

  const az = (azimuthDeg * Math.PI) / 180;
  const el = (elevationDeg * Math.PI) / 180;
  const offset = new THREE.Vector3(
    Math.sin(az) * Math.cos(el) * dist,
    Math.sin(el) * dist,
    Math.cos(az) * Math.cos(el) * dist,
  );
  const pos = center.clone().add(offset);

  // Apply subtle rule-of-thirds screen shift along camera right/up vectors
  const lookAt = center.clone();
  const [sx, sy] = screenOffset;
  if (sx || sy) {
    const viewDir = center.clone().sub(pos).normalize();
    const right = new THREE.Vector3().crossVectors(viewDir, new THREE.Vector3(0, 1, 0)).normalize();
    const up = new THREE.Vector3().crossVectors(right, viewDir).normalize();
    const span = 2 * dist * Math.tan(vFovRad / 2);
    lookAt.addScaledVector(right, -sx * span * (camera.aspect || 16 / 9) * 0.5);
    lookAt.addScaledVector(up, -sy * span * 0.5);
  }

  if (apply) {
    camera.position.copy(pos);
    camera.lookAt(lookAt);
    camera.updateMatrixWorld(true);
  }
  return { pos: [pos.x, pos.y, pos.z], lookAt: [lookAt.x, lookAt.y, lookAt.z], distance: dist, center: [center.x, center.y, center.z] };
}
