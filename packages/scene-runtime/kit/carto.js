/**
 * ClickVideo Generic Cartography, Projection & Multi-Layer Geo Stage (`cv/carto`).
 *
 * Pure-math, zero built-in regional datasets. Projects bring or generate their own
 * GeoJSON / geo-packs on demand under `<projectDir>/assets/geo/` or pass inline
 * FeatureCollections directly.
 */

const rad = Math.PI / 180;
const distance = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1]);
const mix = (a, b, t) => a.map((x, i) => x + (b[i] - x) * t);

function defaultContext(options = {}) {
  return options.context || (typeof globalThis !== 'undefined' ? globalThis.__CV_CONTEXT__ : null) || {};
}

function resolveGeoUrl(src, context = {}) {
  if (/^(?:data:|blob:|https?:)/.test(src)) return src;
  const assetsBase = String(context.assetsBaseUrl || '');
  const assetRoot = assetsBase ? assetsBase.replace(/\/asset\/.*$/, '/asset/') : '';
  const clean = String(src || '').replace(/^\/+/, '');
  if (!clean) throw new Error('Geo pack source is required.');
  if (clean.includes('..')) throw new Error('Invalid geo asset path: ' + src);
  if (/^(?:assets|scenes|covers|clips)\//.test(clean)) {
    if (assetRoot) return `${assetRoot}${clean}`;
    return clean;
  }
  if (/\.(?:json|geojson)$/i.test(clean)) {
    return assetsBase ? new URL(clean, assetsBase).href : clean;
  }
  // Treat bare pack id (e.g. 'silk-road') as project-local `assets/geo/<id>/pack.json`
  const rel = `assets/geo/${clean}/pack.json`;
  if (assetRoot) return `${assetRoot}${rel}`;
  throw new Error('Cannot resolve project geo pack without runtime context: ' + src);
}

function collectCoords(geom, visit) {
  if (!geom || !geom.coordinates) return;
  const walk = (node) => {
    if (!Array.isArray(node)) return;
    if (typeof node[0] === 'number' && typeof node[1] === 'number') {
      visit(node);
    } else {
      for (const child of node) walk(child);
    }
  };
  walk(geom.coordinates);
}

export function inferBboxFromGeoJson(collections = []) {
  let west = Infinity, south = Infinity, east = -Infinity, north = -Infinity;
  for (const fc of collections) {
    if (!fc || !Array.isArray(fc.features)) continue;
    for (const f of fc.features) {
      collectCoords(f?.geometry, ([lon, lat]) => {
        if (!Number.isFinite(lon) || !Number.isFinite(lat)) return;
        if (lon < west) west = lon;
        if (lon > east) east = lon;
        if (lat < south) south = lat;
        if (lat > north) north = lat;
      });
    }
  }
  if (![west, south, east, north].every(Number.isFinite)) {
    throw new Error('GeoJSON contains no valid coordinates to infer bbox.');
  }
  const padX = Math.max(0.05, (east - west) * 0.06);
  const padY = Math.max(0.05, (north - south) * 0.06);
  return [
    Math.max(-180, west - padX),
    Math.max(-85, south - padY),
    Math.min(180, east + padX),
    Math.min(85, north + padY),
  ];
}

export function inferProjection(bbox) {
  const [west, south, east, north] = bbox;
  const spanLon = east - west;
  const spanLat = north - south;
  if (south > 2 && north < 85 && spanLon < 80 && spanLat > 0.01) {
    return {
      kind: 'lcc',
      lat1: south + spanLat * 0.25,
      lat2: south + spanLat * 0.75,
      lon0: (west + east) / 2,
    };
  }
  return { kind: 'equirectangular' };
}

function normalizeInlinePack(raw, options = {}) {
  if (raw.type === 'FeatureCollection') {
    const layerName = options.layerName || 'features';
    const bbox = options.bbox || inferBboxFromGeoJson([raw]);
    const projection = options.projection || inferProjection(bbox);
    const worldSize = options.worldSize || [3840, 2880];
    const layerData = { [layerName]: raw };
    return {
      id: options.id || 'inline-geo',
      bbox,
      worldSize,
      projection,
      layerData,
      ...(layerName === 'rivers' ? { rivers: raw } : {}),
    };
  }
  const layerData = {};
  if (raw.layerData && typeof raw.layerData === 'object') {
    for (const [k, v] of Object.entries(raw.layerData)) {
      if (v?.type === 'FeatureCollection') layerData[k] = v;
    }
  }
  for (const key of ['land', 'coastlines', 'terrain', 'contours', 'borders', 'roads', 'rivers', 'places', 'features']) {
    if (raw[key]?.type === 'FeatureCollection' && !layerData[key]) layerData[key] = raw[key];
  }
  const collections = Object.values(layerData);
  const bbox = raw.bbox || options.bbox || (collections.length ? inferBboxFromGeoJson(collections) : null);
  if (!bbox) throw new Error('Geo pack requires bbox or at least one FeatureCollection layer.');
  const projection = raw.projection || options.projection || inferProjection(bbox);
  const worldSize = raw.worldSize || options.worldSize || [3840, 2880];
  return {
    ...raw,
    id: raw.id || options.id || 'custom-geo',
    bbox,
    worldSize,
    projection,
    layerData,
    ...(layerData.rivers ? { rivers: layerData.rivers } : {}),
  };
}

/**
 * Loads an on-demand geo pack from:
 * - An inline pack object or GeoJSON FeatureCollection
 * - A project-local pack ID (`'my-region'` -> `<projectDir>/assets/geo/my-region/pack.json`)
 * - An explicit project or scene asset path (`'assets/geo/my-region/pack.json'` or `'region.geojson'`)
 */
export async function loadGeoPack(source, options = {}) {
  if (!source) throw new Error('Geo pack source is required.');
  if (typeof source === 'object') return normalizeInlinePack(source, options);
  if (typeof source !== 'string') throw new Error('Geo pack source must be a path, pack ID, or inline object.');

  const ctx = defaultContext(options);
  const trimmed = source.trim();
  const packUrl = resolveGeoUrl(
    /\/$/.test(trimmed) ? `${trimmed}pack.json`
      : /^assets\/geo\/[^/]+$/.test(trimmed) ? `${trimmed}/pack.json`
        : trimmed,
    ctx,
  );

  const fetchJson = async (url) => {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`Unknown or unavailable geo asset (${response.status}): ${source}`);
    return response.json();
  };

  const data = await fetchJson(packUrl);
  if (data?.type === 'FeatureCollection') {
    return normalizeInlinePack(data, options);
  }
  if (!data || typeof data !== 'object' || !data.bbox || !data.layers || typeof data.layers !== 'object') {
    throw new Error('Invalid geo pack manifest: ' + source);
  }

  const layerData = {};
  const entries = Object.entries(data.layers);
  await Promise.all(entries.map(async ([layerName, meta]) => {
    const fileName = typeof meta === 'string' ? meta : meta?.file;
    if (!fileName) return;
    const layerUrl = new URL(fileName, packUrl).href;
    const fc = await fetchJson(layerUrl);
    if (fc?.type !== 'FeatureCollection') throw new Error(`Invalid GeoJSON layer "${layerName}" in ${source}`);
    layerData[layerName] = fc;
  }));

  return normalizeInlinePack({ ...data, layerData }, options);
}

/**
 * Projects `[lon, lat]` into 2D world pixels `[u, v]` with exact inverse `toLonLat`.
 * Supports spherical Lambert conformal conic (`lcc`) and equirectangular (`equirectangular`).
 */
export function createProjection({ bbox, projection = { kind: 'equirectangular' }, worldSize }) {
  const [west, south, east, north] = bbox, [w, h] = worldSize;
  if (![west, south, east, north, w, h].every(Number.isFinite) ||
      !(west < east && south < north && south > -90 && north < 90 && w > 0 && h > 0)) {
    throw new Error('Invalid projection bbox or worldSize');
  }

  if (projection.kind === 'equirectangular') {
    const midLat = ((south + north) / 2) * rad;
    const cosLat = Math.max(0.15, Math.cos(midLat));
    const spanX = (east - west) * cosLat;
    const spanY = north - south;
    const k = Math.min(w / spanX, h / spanY);
    const dx = (w - k * spanX) / 2;
    const dy = (h - k * spanY) / 2;
    return {
      toWorld([lon, lat]) {
        if (!Number.isFinite(lon) || !Number.isFinite(lat) || Math.abs(lat) >= 90 || Math.abs(lon) > 180) throw new Error('Invalid lonlat');
        return [dx + (lon - west) * cosLat * k, dy + (north - lat) * k];
      },
      toLonLat([u, v]) {
        return [west + (u - dx) / (k * cosLat), north - (v - dy) / k];
      },
    };
  }

  // Spherical Lambert conformal conic, regional northern-hemisphere packs.
  const { kind, lat1, lat2, lon0 } = projection;
  if (kind !== 'lcc' || ![lat1, lat2, lon0].every(Number.isFinite) ||
      !(0 < lat1 && lat1 < lat2 && lat2 < 90 && west <= lon0 && lon0 <= east && east - west < 90)) {
    throw new Error('Invalid regional LCC parameters');
  }
  const tangent = lat => Math.tan(Math.PI / 4 + rad * lat / 2);
  const n = Math.log(Math.cos(rad * lat1) / Math.cos(rad * lat2)) / Math.log(tangent(lat2) / tangent(lat1));
  function raw([lon, lat]) {
    if (!Number.isFinite(lon) || !Number.isFinite(lat) || Math.abs(lat) >= 90 || Math.abs(lon) > 180) throw new Error('Invalid lonlat');
    const rho = tangent(lat) ** -n, theta = n * (lon - lon0) * rad;
    return [rho * Math.sin(theta), rho * Math.cos(theta)];
  }
  const left = raw([west, south])[0], right = raw([east, south])[0];
  const top = Math.min(raw([west, north])[1], raw([east, north])[1]), bottom = raw([lon0, south])[1];
  const k = Math.min(w / (right - left), h / (bottom - top));
  const dx = (w - k * (right + left)) / 2, dy = (h - k * (bottom + top)) / 2;
  return {
    toWorld(point) {
      const [x, y] = raw(point);
      return [dx + x * k, dy + y * k];
    },
    toLonLat([u, v]) {
      const x = (u - dx) / k, y = (v - dy) / k;
      return [lon0 + Math.atan2(x, y) / (n * rad), (2 * Math.atan(Math.hypot(x, y) ** (-1 / n)) - Math.PI / 2) / rad];
    },
  };
}

// Non-uniform Catmull-Rom with centripetal knots and extrapolated endpoints.
function smooth(points) {
  const result = [points[0]];
  for (let i = 1; i < points.length; i++) {
    const b = points[i - 1], c = points[i];
    const a = points[i - 2] || mix(b, c, -1), d = points[i + 1] || mix(c, b, -1);
    const u = Math.sqrt(distance(a, b)), v = u + Math.sqrt(distance(b, c)), w = v + Math.sqrt(distance(c, d));
    for (let j = 1; j < 32; j++) {
      const t = u + (v - u) * j / 32;
      const ab = mix(a, b, t / u), bc = mix(b, c, j / 32), cd = mix(c, d, (t - v) / (w - v));
      result.push(mix(mix(ab, bc, t / v), mix(bc, cd, (t - u) / (w - u)), j / 32));
    }
    result.push(c);
  }
  return result;
}

export function createRoute({ waypoints, resolve, projection, color = '#a03629', width = 9, smoothing = true }) {
  const points = [];
  for (const waypoint of waypoints) {
    const p = typeof waypoint === 'string' ? resolve(waypoint) : projection.toWorld(waypoint.via);
    if (!Array.isArray(p) || p.length !== 2 || !p.every(Number.isFinite)) throw new Error('Invalid route point');
    if (!points.length || distance(points.at(-1), p) > 1e-8) points.push([...p]);
  }
  if (points.length < 2) throw new Error('Need two distinct route points');
  const path = smoothing ? smooth(points) : points, lengths = [0];
  for (let i = 1; i < path.length; i++) lengths.push(lengths[i - 1] + distance(path[i - 1], path[i]));
  function sample(progress) {
    if (!Number.isFinite(progress)) throw new Error('Invalid route progress');
    const target = Math.min(1, Math.max(0, progress)) * lengths.at(-1);
    let lo = 0, hi = path.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (lengths[mid] < target) lo = mid;
      else hi = mid;
    }
    return { hi, point: mix(path[lo], path[hi], (target - lengths[lo]) / (lengths[hi] - lengths[lo])) };
  }
  return {
    geometry: () => path.map(p => [...p]),
    pointAt: p => sample(p).point,
    draw(ctx, progress) {
      const { hi, point } = sample(progress);
      if (progress <= 0) return;
      ctx.save();
      ctx.lineWidth = width; ctx.lineJoin = ctx.lineCap = 'round'; ctx.strokeStyle = color;
      ctx.beginPath(); ctx.moveTo(...path[0]);
      for (let i = 1; i < hi; i++) ctx.lineTo(...path[i]);
      ctx.lineTo(...point); ctx.stroke(); ctx.restore();
    },
  };
}

const DEFAULT_LAYER_STYLES = {
  land: { fill: '#e8e0c9', stroke: '#9f9379', width: 1.2 },
  terrain: { fill: 'rgba(136, 120, 92, 0.14)', stroke: 'rgba(120, 104, 78, 0.35)', width: 1.0 },
  coastlines: { stroke: '#6c7c85', width: 1.6 },
  contours: { stroke: 'rgba(132, 114, 86, 0.35)', width: 0.9 },
  borders: { stroke: 'rgba(110, 92, 72, 0.55)', width: 1.4, dash: [6, 4] },
  roads: { stroke: 'rgba(140, 108, 72, 0.5)', width: 1.3 },
  rivers: { stroke: '#68919d', focusStroke: '#21536c', width: 2.0, focusWidth: 3.0 },
  places: { fill: '#4c3e32', radius: 4.5 },
  features: { fill: 'rgba(104, 145, 157, 0.15)', stroke: '#5a7882', width: 1.6 },
};

function projectFeature(feature, projection) {
  const { properties = {}, geometry } = feature || {};
  if (!geometry) return null;
  const { type, coordinates } = geometry;
  if (type === 'Point') {
    return { type, properties, point: projection.toWorld(coordinates) };
  }
  if (type === 'LineString') {
    return { type: 'Lines', properties, lines: [coordinates.map(projection.toWorld)] };
  }
  if (type === 'MultiLineString') {
    return { type: 'Lines', properties, lines: coordinates.map(line => line.map(projection.toWorld)) };
  }
  if (type === 'Polygon') {
    return { type: 'Polygons', properties, polygons: [coordinates.map(ring => ring.map(projection.toWorld))] };
  }
  if (type === 'MultiPolygon') {
    return { type: 'Polygons', properties, polygons: coordinates.map(poly => poly.map(ring => ring.map(projection.toWorld))) };
  }
  return null;
}

export function createCartoStage(canvas, { pack, gazetteer = { places: [] }, paper = '#f3edda', layerStyles = {} }) {
  const normalized = normalizeInlinePack(pack);
  const ctx = canvas.getContext('2d'), projection = createProjection(normalized);
  const [width, height] = normalized.worldSize;
  const places = new Map(), routes = new Map();
  for (const place of gazetteer.places) {
    if (!place.id || places.has(place.id) || place.verified === false) throw new Error('Invalid place: ' + place.id);
    places.set(place.id, projection.toWorld(place.lonlat));
  }
  function resolveTarget(id, timeMs = 0) {
    if (places.has(id)) return [...places.get(id)];
    const route = typeof id === 'string' && id.endsWith('.head') && routes.get(id.slice(0, -5));
    if (route) return route.line.pointAt(route.progress(timeMs));
    throw new Error('Unknown map target: ' + id);
  }

  const layers = new Map();
  const styles = new Map();
  const orderedNames = [
    ...['land', 'terrain', 'coastlines', 'contours', 'borders', 'roads', 'rivers', 'features', 'places']
      .filter(name => normalized.layerData[name]),
    ...Object.keys(normalized.layerData).filter(name => !DEFAULT_LAYER_STYLES[name]),
  ];
  for (const name of orderedNames) {
    const projected = normalized.layerData[name].features.map(f => projectFeature(f, projection)).filter(Boolean);
    layers.set(name, projected);
    styles.set(name, { ...(DEFAULT_LAYER_STYLES[name] || DEFAULT_LAYER_STYLES.features), ...(layerStyles[name] || {}) });
  }

  let emphasized = new Set();

  return {
    worldSize: normalized.worldSize,
    projection,
    resolveTarget,
    layers: [...layers.keys()],
    rivers({ emphasize = [] } = {}) { emphasized = new Set(emphasize); },
    setLayerStyle(name, style = {}) {
      styles.set(name, { ...(styles.get(name) || DEFAULT_LAYER_STYLES.features), ...style });
    },
    addRoute(options) {
      const { id, startMs = 0, durationMs } = options;
      if (!id || routes.has(id) || !Number.isFinite(startMs) || !Number.isFinite(durationMs) || durationMs <= 0) {
        throw new Error('Invalid route id or timing');
      }
      const line = createRoute({ ...options, projection, resolve: resolveTarget });
      routes.set(id, { line, progress: time => (time - startMs) / durationMs });
      return line;
    },
    render({ center = [width / 2, height / 2], zoom = Math.min(canvas.width / width, canvas.height / height) } = {}, timeMs = 0) {
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.fillStyle = paper; ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.translate(canvas.width / 2, canvas.height / 2); ctx.scale(zoom, zoom); ctx.translate(-center[0], -center[1]);
      ctx.beginPath(); ctx.rect(0, 0, width, height); ctx.clip();
      ctx.lineJoin = ctx.lineCap = 'round';

      for (const [name, items] of layers.entries()) {
        const st = styles.get(name) || DEFAULT_LAYER_STYLES.features;
        if (st.visible === false) continue;
        for (const item of items) {
          const focus = name === 'rivers' && emphasized.has(item.properties?.name);
          if (item.type === 'Polygons') {
            ctx.beginPath();
            for (const poly of item.polygons) {
              for (const ring of poly) {
                if (!ring.length) continue;
                ctx.moveTo(...ring[0]);
                for (let i = 1; i < ring.length; i++) ctx.lineTo(...ring[i]);
                ctx.closePath();
              }
            }
            if (st.fill) { ctx.fillStyle = st.fill; ctx.fill(); }
            if (st.stroke) {
              ctx.strokeStyle = st.stroke;
              ctx.lineWidth = (st.width || 1.2) / zoom;
              if (st.dash) ctx.setLineDash(st.dash.map(d => d / zoom));
              ctx.stroke();
              if (st.dash) ctx.setLineDash([]);
            }
          } else if (item.type === 'Lines') {
            const rank = Number(item.properties?.rank);
            const baseW = name === 'rivers' && Number.isFinite(rank)
              ? Math.max(0.8, 2.2 - rank * 0.16)
              : (st.width || 1.5);
            ctx.strokeStyle = focus ? (st.focusStroke || '#21536c') : (st.stroke || '#68919d');
            ctx.lineWidth = (focus ? (st.focusWidth || 3) : baseW) / zoom;
            if (st.dash) ctx.setLineDash(st.dash.map(d => d / zoom));
            ctx.beginPath();
            for (const line of item.lines) {
              if (!line.length) continue;
              ctx.moveTo(...line[0]);
              for (let i = 1; i < line.length; i++) ctx.lineTo(...line[i]);
            }
            ctx.stroke();
            if (st.dash) ctx.setLineDash([]);
          } else if (item.type === 'Point') {
            ctx.fillStyle = st.fill || '#4c3e32';
            ctx.beginPath();
            ctx.arc(item.point[0], item.point[1], (st.radius || 4) / zoom, 0, Math.PI * 2);
            ctx.fill();
          }
        }
      }

      for (const { line, progress } of routes.values()) line.draw(ctx, progress(timeMs));
      ctx.restore();
    },
  };
}
