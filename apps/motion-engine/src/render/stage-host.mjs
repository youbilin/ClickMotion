import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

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

function sendFile(res, filePath) {
  if (!filePath || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    res.writeHead(404);
    res.end('Not Found');
    return;
  }
  const ext = path.extname(filePath).toLowerCase();
  res.writeHead(200, {
    'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
  });
  fs.createReadStream(filePath).pipe(res);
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

  const server = http.createServer((req, res) => {
    try {
      const urlObj = new URL(req.url || '/', 'http://127.0.0.1');
      const pathname = decodeURIComponent(urlObj.pathname);

      if (pathname === '/stage.html') {
        return sendFile(res, path.join(__dirname, 'stage-runtime.html'));
      }
      if (pathname.startsWith('/apps/motion-engine/') || pathname.startsWith('/packages/cvcap/')) {
        const target = safeResolveUnder(REPO_ROOT, pathname.slice(1));
        return sendFile(res, target);
      }
      if (pathname.startsWith('/fonts/')) {
        const fontRoot = path.join(MOTION_ENGINE_ROOT, 'node_modules', '@fontsource');
        const target = safeResolveUnder(fontRoot, pathname.slice('/fonts/'.length));
        return sendFile(res, target);
      }
      if (pathname.startsWith('/cvcap/')) {
        const rest = pathname.slice('/cvcap/'.length);
        const slash = rest.indexOf('/');
        if (slash > 0) {
          const id = rest.slice(0, slash);
          const rel = rest.slice(slash + 1);
          const dir = cvcapMap.get(id);
          if (dir) return sendFile(res, safeResolveUnder(dir, rel));
        }
      }
      if (pathname.startsWith('/assets/')) {
        const key = pathname.slice('/assets/'.length);
        const direct = assetMap.get(key);
        if (direct) return sendFile(res, direct);
      }

      res.writeHead(404);
      res.end('Not Found');
    } catch {
      res.writeHead(500);
      res.end('Internal Error');
    }
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  return {
    baseUrl,
    stageUrl: `${baseUrl}/stage.html`,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}
