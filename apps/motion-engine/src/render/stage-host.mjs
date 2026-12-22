import { randomInt } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { pipeline } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { openCvcap } from '../../../../packages/cvcap/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const MOTION_ENGINE_ROOT = path.resolve(__dirname, '../..');
export const REPO_ROOT = path.resolve(__dirname, '../../../..');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.jsonl': 'application/x-ndjson; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.cvf': 'application/octet-stream',
  '.idx': 'application/octet-stream',
  '.mp4': 'video/mp4',
  '.wav': 'audio/wav',
};

function safeResolveUnder(rootDir, relPath) {
  const cleaned = String(relPath || '').replace(/^\/+/, '');
  const resolved = path.resolve(rootDir, cleaned);
  const rel = path.relative(rootDir, resolved);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    return null;
  }
  return resolved;
}

// Match the desktop asset server: ignore multipart and unknown units.
// Keep offsets as Numbers without 32-bit coercion for CVFs larger than 4 GiB.
function singleByteRange(value, size) {
  if (!value || !/^bytes=/i.test(value) || value.includes(',')) return null;
  const match = /^bytes=(\d*)-(\d*)$/i.exec(value);
  if (!match || !size || (!match[1] && !match[2])) return { unsatisfiable: true };
  const [, first, last] = match;
  const start = first ? Number(first) : Math.max(0, size - Number(last));
  const end = first && last ? Math.min(size - 1, Number(last)) : size - 1;
  return start <= end ? { start, end } : { unsatisfiable: true };
}

export function sendFile(req, res, filePath, allowCrossOrigin = true) {
  const stat = filePath && fs.statSync(filePath, { throwIfNoEntry: false });
  if (!stat?.isFile()) {
    res.writeHead(404);
    res.end('Not Found');
    return;
  }
  const ext = path.extname(filePath).toLowerCase();
  const { size } = stat;
  const headers = {
    'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
    'Cache-Control': 'no-store',
    ...(allowCrossOrigin && {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Expose-Headers': 'Accept-Ranges, Content-Range',
    }),
    'Accept-Ranges': 'bytes',
  };
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      ...headers,
      'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
      'Access-Control-Allow-Headers': 'Range',
    });
    return res.end();
  }

  // We don't publish validators, so an If-Range request needs the full representation.
  const range = req.method === 'GET' && !req.headers['if-range']
    ? singleByteRange(req.headers.range, size) : null;
  if (range?.unsatisfiable) {
    res.writeHead(416, { ...headers, 'Content-Range': `bytes */${size}`, 'Content-Length': 0 });
    return res.end();
  }
  if (range) headers['Content-Range'] = `bytes ${range.start}-${range.end}/${size}`;
  headers['Content-Length'] = range ? range.end - range.start + 1 : size;
  res.writeHead(range ? 206 : 200, headers);
  if (req.method === 'HEAD' || !size) return res.end();

  // Stop reading as soon as the stage closes or a seek is cancelled.
  const stream = fs.createReadStream(filePath, range ?? { start: 0, end: size - 1 });
  pipeline(stream, res, (error) => {
    if (error && !res.destroyed) res.destroy(error);
  });
}

/**
 * Starts a local loopback HTTP server for headless Chromium stage rendering.
 * Mounts repo-root `/apps/motion-engine/*`, `/packages/cvcap/*`, `/fonts/*`,
 * `/cvcap/<id>/*`, and `/assets/<id>` safely.
 */
export async function startStageHost({ cvcapMounts = {}, assetMounts = {} } = {}) {
  const cvcapMap = new Map(
    Object.entries(cvcapMounts).map(([id, dir]) => [String(id), path.resolve(String(dir))]),
  );
  const assetMap = new Map(
    Object.entries(assetMounts).map(([id, file]) => [String(id), path.resolve(String(file))]),
  );

  const readers = new Map();
  const server = http.createServer(async (req, res) => {
    try {
      const urlObj = new URL(req.url || '/', 'http://127.0.0.1');
      const pathname = decodeURIComponent(urlObj.pathname);

      if (pathname === '/stage.html') {
        return sendFile(req, res, path.join(__dirname, 'stage-runtime.html'));
      }
      if (pathname.startsWith('/apps/motion-engine/') || pathname.startsWith('/packages/cvcap/')) {
        const target = safeResolveUnder(REPO_ROOT, pathname.slice(1));
        return sendFile(req, res, target);
      }
      if (pathname.startsWith('/fonts/')) {
        const fontRoot = path.join(MOTION_ENGINE_ROOT, 'node_modules', '@fontsource');
        const target = safeResolveUnder(fontRoot, pathname.slice('/fonts/'.length));
        return sendFile(req, res, target);
      }
      if (pathname.startsWith('/cvcap/')) {
        const rest = pathname.slice('/cvcap/'.length);
        const slash = rest.indexOf('/');
        if (slash > 0) {
          const id = rest.slice(0, slash);
          const rel = rest.slice(slash + 1);
          const dir = cvcapMap.get(id);
          if (dir && rel === 'frame.rgba' && req.method === 'GET') {
            const ms = Number(urlObj.searchParams.get('ms'));
            if (!Number.isSafeInteger(ms) || ms < 0) return res.writeHead(400).end();
            if (!readers.has(id)) readers.set(id, openCvcap(dir, { cacheFrames: 4 }));
            const reader = await readers.get(id);
            const { data } = await reader.getFrameAt(ms);
            return res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store' }).end(data);
          }
          if (dir) return sendFile(req, res, safeResolveUnder(dir, rel));
        }
      }
      if (pathname.startsWith('/assets/')) {
        const key = pathname.slice('/assets/'.length);
        const direct = assetMap.get(key);
        if (direct) return sendFile(req, res, direct);
      }

      res.writeHead(404);
      res.end('Not Found');
    } catch {
      res.writeHead(500);
      res.end('Internal Error');
    }
  });

  // Some Windows dynamic ranges include browser-blocked ports (e.g. 1719/1720).
  // Bind directly in the private range, without a separate port availability check.
  for (let attempt = 0; ; attempt++) {
    try {
      server.listen(randomInt(49152, 65536), '127.0.0.1');
      await once(server, 'listening');
      break;
    } catch (error) {
      if (attempt >= 15 || !['EADDRINUSE', 'EACCES'].includes(error.code)) throw error;
    }
  }
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  return {
    baseUrl,
    stageUrl: `${baseUrl}/stage.html`,
    async close() {
      await new Promise((resolve) => server.close(() => resolve()));
      await Promise.allSettled([...readers.values()].map(async (reader) => (await reader).close()));
    },
  };
}
