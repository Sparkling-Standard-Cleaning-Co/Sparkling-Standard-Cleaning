// Lightweight static preview server for browser tests. The tests exercise the
// built static site with mocked API routes; they do not need Astro's dev/preview
// runtime. Serving dist directly avoids per-test Astro CLI startup contention.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../dist');
const args = process.argv.slice(2);
let port = 4321;
for (let index = 0; index < args.length; index += 1) {
  if (args[index] === '--port' && args[index + 1]) port = Number(args[index + 1]);
  if (args[index].startsWith('--port=')) port = Number(args[index].slice(7));
}

const types = new Map([
  ['.html', 'text/html; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.mjs', 'text/javascript; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'],
  ['.json', 'application/json; charset=utf-8'],
  ['.webmanifest', 'application/manifest+json; charset=utf-8'],
  ['.svg', 'image/svg+xml'],
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.webp', 'image/webp'],
  ['.gif', 'image/gif'],
  ['.ico', 'image/x-icon'],
  ['.woff2', 'font/woff2'],
  ['.woff', 'font/woff'],
  ['.xml', 'application/xml; charset=utf-8'],
  ['.txt', 'text/plain; charset=utf-8'],
  ['.pdf', 'application/pdf'],
  ['.wasm', 'application/wasm'],
]);

function resolveFile(urlPath) {
  let relative;
  try {
    relative = decodeURIComponent(urlPath.split('?')[0] ?? '/');
  } catch {
    return null;
  }
  const clean = path.normalize(relative).replace(/^([/\\])+/, '');
  const candidate = path.resolve(dist, clean);
  if (candidate !== dist && !candidate.startsWith(dist + path.sep)) return null;
  const candidates = [candidate];
  if (relative.endsWith('/')) candidates.push(path.join(candidate, 'index.html'));
  else {
    candidates.push(path.join(candidate, 'index.html'));
    candidates.push(`${candidate}.html`);
  }
  for (const file of candidates) {
    try {
      if (fs.statSync(file).isFile()) return file;
    } catch {
      // try next candidate
    }
  }
  return null;
}

const server = http.createServer((request, response) => {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    response.writeHead(405, { Allow: 'GET, HEAD' });
    response.end();
    return;
  }
  const url = new URL(request.url ?? '/', 'http://localhost');
  const file = resolveFile(url.pathname);
  if (!file) {
    const notFound = path.join(dist, '404.html');
    if (fs.existsSync(notFound)) {
      const body = fs.readFileSync(notFound);
      response.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' });
      response.end(request.method === 'HEAD' ? undefined : body);
    } else {
      response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      response.end('Not found');
    }
    return;
  }
  const body = fs.readFileSync(file);
  response.writeHead(200, {
    'Content-Type': types.get(path.extname(file).toLowerCase()) ?? 'application/octet-stream',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
  });
  response.end(request.method === 'HEAD' ? undefined : body);
});

server.listen(port, '::', () => {
  process.stdout.write(`Static preview ready on http://localhost:${port}\n`);
});
const shutdown = () => server.close(() => process.exit(0));
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
