/**
 * On-demand project GeoJSON clipper & pack builder.
 *
 * Clips any GeoJSON layer (LineString, MultiLineString, Polygon, MultiPolygon, Point)
 * to a target bounding box and writes `<outDir>/<layer>.geojson` + `<outDir>/pack.json`
 * directly inside a video project's `assets/geo/<id>/` directory — keeping the repository
 * free of built-in regional geographic datasets.
 */

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inferProjection } from '../../packages/scene-runtime/kit/carto.js';

export function clipLine(line, box) {
  if (!Array.isArray(box) || box.length !== 4 || !box.every(Number.isFinite)) {
    throw new Error('Expected numeric bbox [west, south, east, north].');
  }
  const parts = [];
  let previous;
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1], b = line[i];
    let lo = 0, hi = 1;
    for (let j = 0; j < 2; j++) {
      const delta = b[j] - a[j];
      if (!delta) {
        if (a[j] < box[j] || a[j] > box[j + 2]) hi = -1;
        continue;
      }
      const t0 = (box[j] - a[j]) / delta, t1 = (box[j + 2] - a[j]) / delta;
      lo = Math.max(lo, Math.min(t0, t1));
      hi = Math.min(hi, Math.max(t0, t1));
    }
    if (hi <= lo) { previous = undefined; continue; }
    if (a[0] === b[0] && a[1] === b[1]) continue;
    const at = t => t === 0 ? a : t === 1 ? b : a.map((x, j) => x + (b[j] - x) * t);
    if (!previous || lo > 0) {
      previous = [at(lo)];
      parts.push(previous);
    }
    previous.push(at(hi));
    if (hi < 1) previous = undefined;
  }
  return parts;
}

// Sutherland-Hodgman polygon ring clipping against axis-aligned bbox.
function clipRing(ring, [west, south, east, north]) {
  const edges = [
    [p => p[0] >= west, (a, b) => [west, a[1] + (b[1] - a[1]) * (west - a[0]) / (b[0] - a[0])]],
    [p => p[0] <= east, (a, b) => [east, a[1] + (b[1] - a[1]) * (east - a[0]) / (b[0] - a[0])]],
    [p => p[1] >= south, (a, b) => [a[0] + (b[0] - a[0]) * (south - a[1]) / (b[1] - a[1]), south]],
    [p => p[1] <= north, (a, b) => [a[0] + (b[0] - a[0]) * (north - a[1]) / (b[1] - a[1]), north]],
  ];
  let out = ring;
  for (const [inside, intersect] of edges) {
    const input = out;
    out = [];
    if (!input.length) break;
    let prev = input.at(-1);
    for (const curr of input) {
      const cIn = inside(curr), pIn = inside(prev);
      if (cIn) {
        if (!pIn) out.push(intersect(prev, curr));
        out.push(curr);
      } else if (pIn) {
        out.push(intersect(prev, curr));
      }
      prev = curr;
    }
  }
  if (out.length >= 3) {
    const first = out[0], last = out.at(-1);
    if (first[0] !== last[0] || first[1] !== last[1]) out.push([...first]);
  }
  return out.length >= 4 ? out : [];
}

function clipGeometry(geometry, bbox) {
  if (!geometry) return null;
  const { type, coordinates } = geometry;
  if (type === 'Point') {
    const [x, y] = coordinates;
    return x >= bbox[0] && x <= bbox[2] && y >= bbox[1] && y <= bbox[3] ? geometry : null;
  }
  if (type === 'LineString' || type === 'MultiLineString') {
    const lines = type === 'LineString' ? [coordinates] : coordinates;
    const clipped = lines.flatMap(line => clipLine(line, bbox));
    return clipped.length ? { type: 'MultiLineString', coordinates: clipped } : null;
  }
  if (type === 'Polygon' || type === 'MultiPolygon') {
    const polys = type === 'Polygon' ? [coordinates] : coordinates;
    const clipped = polys
      .map(poly => poly.map(ring => clipRing(ring, bbox)).filter(r => r.length >= 4))
      .filter(poly => poly.length > 0);
    return clipped.length ? { type: 'MultiPolygon', coordinates: clipped } : null;
  }
  return null;
}

export function buildGeoPack(bytes, outDir, options = {}) {
  const {
    id,
    bbox,
    layerName = 'rivers',
    worldSize = [3840, 2880],
    projection = null,
    source = 'user-supplied',
    license = 'unspecified',
    attribution = [],
    limitations = [],
    expectedSha256 = null,
  } = options;
  if (!id || !/^[a-z0-9][a-z0-9_-]*$/i.test(id)) throw new Error('Provide a valid alphanumeric pack id.');
  if (!Array.isArray(bbox) || bbox.length !== 4 || !bbox.every(Number.isFinite)) throw new Error('Provide bbox [west, south, east, north].');
  if (!/^[a-z0-9][a-z0-9_-]*$/i.test(layerName)) throw new Error('Provide a valid alphanumeric layerName.');

  const inputSha = createHash('sha256').update(bytes).digest('hex');
  if (expectedSha256 && inputSha !== expectedSha256) {
    throw new Error(`Input GeoJSON SHA-256 mismatch (got ${inputSha}, expected ${expectedSha256}).`);
  }

  const parsed = JSON.parse(bytes);
  if (parsed?.type !== 'FeatureCollection' || !Array.isArray(parsed.features)) {
    throw new Error('Input must be a GeoJSON FeatureCollection.');
  }

  const features = [];
  for (const { geometry, properties = {} } of parsed.features) {
    const clipped = clipGeometry(geometry, bbox);
    if (!clipped) continue;
    const keep = {};
    if (properties.name != null) keep.name = properties.name;
    if (properties.scalerank != null) keep.rank = properties.scalerank;
    else if (properties.rank != null) keep.rank = properties.rank;
    if (properties.elevation != null) keep.elevation = properties.elevation;
    if (properties.kind != null) keep.kind = properties.kind;
    features.push({ type: 'Feature', properties: keep, geometry: clipped });
  }

  const layerFile = `${layerName}.geojson`;
  const payload = JSON.stringify({ type: 'FeatureCollection', features }) + '\n';
  const layerSha = createHash('sha256').update(payload).digest('hex');

  mkdirSync(outDir, { recursive: true });
  const packPath = join(outDir, 'pack.json');
  const existing = existsSync(packPath) ? JSON.parse(readFileSync(packPath, 'utf8')) : {};
  const pack = {
    id,
    bbox,
    worldSize,
    projection: projection || existing.projection || inferProjection(bbox),
    layers: {
      ...(existing.layers || {}),
      [layerName]: { file: layerFile, sha256: layerSha, inputSha256: inputSha, source },
    },
    attribution: [...new Set([...(existing.attribution || []), ...(Array.isArray(attribution) ? attribution : [attribution].filter(Boolean))])],
    license: license || existing.license || 'unspecified',
    limitations: [...new Set([...(existing.limitations || []), ...(Array.isArray(limitations) ? limitations : [limitations].filter(Boolean))])],
  };

  writeFileSync(join(outDir, layerFile), payload);
  writeFileSync(packPath, JSON.stringify(pack, null, 2) + '\n');
  return { count: features.length, pack, layerFile, sha256: layerSha };
}

function parseCliArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) out[a.slice(2)] = argv[++i];
  }
  return out;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const cli = parseCliArgs(process.argv.slice(2));
  if (!cli.input || !cli.out || !cli.id || !cli.bbox) {
    throw new Error('Usage: node scripts/geo/build-geo-pack.mjs --input <file.geojson> --out <projectDir>/assets/geo/<id> --id <id> --bbox <west,south,east,north> [--layer rivers] [--source <url>] [--license <spdx>]');
  }
  const bbox = cli.bbox.split(',').map(Number);
  const res = buildGeoPack(readFileSync(resolve(cli.input)), resolve(cli.out), {
    id: cli.id,
    bbox,
    layerName: cli.layer || 'rivers',
    source: cli.source || cli.input,
    license: cli.license || 'unspecified',
    attribution: cli.attribution ? [cli.attribution] : [],
  });
  console.log(`Built layer "${cli.layer || 'rivers'}" (${res.count} features) in ${resolve(cli.out)}`);
}
