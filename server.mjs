import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import coingeckoHandler from './api/coingecko.js';
import solanaRpcHandler from './api/solana-rpc.js';
import actionsPayHandler from './api/actions/pay.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');
const PORT = Number(process.env.PORT || 3000);

// Load optional .env file if present
try {
  const envRaw = await fs.readFile(path.join(__dirname, '.env'), 'utf8');
  for (const line of envRaw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq > 0) {
      const k = trimmed.slice(0, eq).trim();
      const v = trimmed.slice(eq + 1).trim();
      if (!(k in process.env)) process.env[k] = v;
    }
  }
} catch {
  // .env is optional
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon'
};

function enhanceResponse(res) {
  res.status = (code) => {
    res.statusCode = code;
    return res;
  };
  res.json = (obj) => {
    if (!res.getHeader('Content-Type')) {
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
    }
    res.end(JSON.stringify(obj));
    return res;
  };
  return res;
}

async function readBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const pathname = url.pathname;
  req.query = Object.fromEntries(url.searchParams.entries());
  enhanceResponse(res);

  if (req.method === 'POST' || req.method === 'PUT') {
    req.body = await readBody(req);
  }

  if (pathname === '/api/coingecko') return coingeckoHandler(req, res);
  if (pathname === '/api/solana-rpc') return solanaRpcHandler(req, res);
  if (pathname === '/api/actions/pay' || pathname.startsWith('/pay')) return actionsPayHandler(req, res);

  // Serve static files from public/
  const relPath = pathname === '/' ? '/index.html' : pathname;
  const safePath = path.normalize(path.join(PUBLIC_DIR, relPath));
  if (!safePath.startsWith(PUBLIC_DIR)) {
    res.statusCode = 403;
    return res.end('Forbidden');
  }

  try {
    const data = await fs.readFile(safePath);
    const ext = path.extname(safePath);
    res.setHeader('Content-Type', MIME_TYPES[ext] || 'application/octet-stream');
    if (relPath === '/actions.json') {
      res.setHeader('Access-Control-Allow-Origin', '*');
    }
    res.statusCode = 200;
    return res.end(data);
  } catch {
    res.statusCode = 404;
    return res.end('Not found');
  }
});

server.listen(PORT, () => {
  console.log(`SolClear running at http://localhost:${PORT}`);
});
