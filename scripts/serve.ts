/**
 * Small static server for local testing: npm run serve
 * Also prints the local-network address so you can open it from a phone on the same Wi-Fi.
 */
import http from 'node:http';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

const root = path.resolve(import.meta.dirname, '..', 'site');
const port = Number(process.env.PORT ?? 8787);
const types: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.png': 'image/png',
};

http.createServer(async (req, res) => {
  const p = decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname);
  const file = path.normalize(path.join(root, p.endsWith('/') ? p + 'index.html' : p));
  // Check with a separator, so a neighboring folder like "site-old" doesn't count as inside site/
  if (file !== root && !file.startsWith(root + path.sep)) return void res.writeHead(403).end();
  try {
    const body = await fsp.readFile(file);
    res.writeHead(200, { 'content-type': types[path.extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-cache' }).end(body);
  } catch {
    res.writeHead(404).end('not found');
  }
}).listen(port, '0.0.0.0', () => {
  const lan = Object.values(os.networkInterfaces()).flat().filter((i) => i && i.family === 'IPv4' && !i.internal).map((i) => `http://${i!.address}:${port}`);
  console.log(`http://localhost:${port}${lan.length ? '  |  phone on the same Wi-Fi: ' + lan.join(', ') : ''}`);
});
