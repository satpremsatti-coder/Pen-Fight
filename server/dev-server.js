/* ==========================================================================
   INK CLASH — local dev server
   ==========================================================================
   Serves the static game AND the /api/rooms routes, so multiplayer can be
   played and tested locally without Vercel. The route handlers are the very
   same files Vercel runs in production.

     node server/dev-server.js            # http://localhost:4173
     PORT=8080 node server/dev-server.js
   ========================================================================== */

const http = require('http');
const fs = require('fs');
const path = require('path');
const { URL } = require('url');

const ROOT = path.resolve(__dirname, '..');
const PORT = Number(process.env.PORT || 4173);

const roomsIndex = require('../api/rooms/index.js');
const roomsByCode = require('../api/rooms/[code].js');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.glb': 'model/gltf-binary',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8'
};

/* Give the Vercel-style handlers a minimal (req, res) they understand. */
function attachQuery(req, url) {
  const query = {};
  url.searchParams.forEach((value, key) => { query[key] = value; });
  req.query = query;
}

function serveStatic(req, res, pathname) {
  let rel = decodeURIComponent(pathname);
  if (rel === '/' || rel === '') rel = '/index.html';
  const filePath = path.join(ROOT, path.normalize(rel).replace(/^(\.\.[/\\])+/, ''));
  if (!filePath.startsWith(ROOT)) {
    res.statusCode = 403;
    return res.end('Forbidden');
  }
  fs.stat(filePath, (err, stat) => {
    if (err || !stat.isFile()) {
      res.statusCode = 404;
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      return res.end('Not found');
    }
    res.statusCode = 200;
    res.setHeader('Content-Type', MIME[path.extname(filePath)] || 'application/octet-stream');
    res.setHeader('Content-Length', stat.size);
    fs.createReadStream(filePath).pipe(res);
  });
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://' + (req.headers.host || 'localhost'));
  const pathname = url.pathname;

  if (pathname === '/api/rooms' || pathname === '/api/rooms/') {
    attachQuery(req, url);
    return roomsIndex(req, res).catch((err) => {
      res.statusCode = 500;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ error: 'server-error', message: String(err && err.message) }));
    });
  }

  const match = pathname.match(/^\/api\/rooms\/([A-Za-z0-9]+)$/);
  if (match) {
    attachQuery(req, url);
    req.query.code = match[1];
    return roomsByCode(req, res).catch((err) => {
      res.statusCode = 500;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ error: 'server-error', message: String(err && err.message) }));
    });
  }

  if (pathname.indexOf('/api/') === 0) {
    res.statusCode = 404;
    res.setHeader('Content-Type', 'application/json');
    return res.end(JSON.stringify({ error: 'not-found' }));
  }

  serveStatic(req, res, pathname);
});

server.listen(PORT, '0.0.0.0', () => {
  // eslint-disable-next-line no-console
  console.log('INK CLASH dev server on http://0.0.0.0:' + PORT);
});
