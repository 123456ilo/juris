'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const ROOT = __dirname;
loadEnvFile();

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || (process.env.NODE_ENV === 'production' ? '0.0.0.0' : '127.0.0.1');
const MAX_BODY = 256 * 1024;
const APP_PASSWORD = process.env.APP_PASSWORD || '';

if (process.env.NODE_ENV === 'production' && !APP_PASSWORD) {
  throw new Error('APP_PASSWORD must be set before running Juris in production.');
}

function loadEnvFile() {
  const envPath = path.join(ROOT, '.env');
  if (!fs.existsSync(envPath)) return;
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const entry = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (!entry || entry[1] in process.env) continue;
    process.env[entry[1]] = entry[2].replace(/^(['"])(.*)\1$/, '$2');
  }
}

function sendJson(response, status, body) {
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  });
  response.end(JSON.stringify(body));
}

function authorized(request) {
  if (!APP_PASSWORD) return process.env.NODE_ENV !== 'production';
  const expected = `Basic ${Buffer.from(`juris:${APP_PASSWORD}`).toString('base64')}`;
  const actual = request.headers.authorization || '';
  const expectedHash = crypto.createHash('sha256').update(expected).digest();
  const actualHash = crypto.createHash('sha256').update(actual).digest();
  return crypto.timingSafeEqual(expectedHash, actualHash);
}

async function readJson(request) {
  let size = 0;
  const chunks = [];
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_BODY) throw Object.assign(new Error('Request is too large.'), { status: 413 });
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw Object.assign(new Error('Request body must be valid JSON.'), { status: 400 });
  }
}

async function handleGemini(request, response) {
  if (request.method !== 'POST') return sendJson(response, 405, { error: 'Method not allowed.' });
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) return sendJson(response, 503, { error: 'Gemini is not configured. Add GEMINI_API_KEY to .env and restart the server.' });

  try {
    const body = await readJson(request);
    if (typeof body.prompt !== 'string' || !body.prompt.trim()) {
      return sendJson(response, 400, { error: 'A prompt is required.' });
    }
    if (body.prompt.length > 120_000) {
      return sendJson(response, 413, { error: 'Prompt exceeds the 120,000-character limit.' });
    }
    const requestedTokens = Number(body.maxOutputTokens || 1600);
    const maxOutputTokens = Number.isFinite(requestedTokens)
      ? Math.max(128, Math.min(4096, Math.floor(requestedTokens)))
      : 1600;

    const upstream = await fetch('https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ text: body.prompt }] }],
        generationConfig: { temperature: 0.2, maxOutputTokens }
      }),
      signal: AbortSignal.timeout(60_000)
    });
    const result = await upstream.json().catch(() => ({}));
    if (!upstream.ok) {
      const message = result.error?.message || `Gemini request failed (${upstream.status}).`;
      return sendJson(response, upstream.status === 429 ? 429 : 502, { error: message });
    }
    const text = result.candidates?.[0]?.content?.parts?.map(part => part.text || '').join('').trim();
    if (!text) return sendJson(response, 502, { error: 'Gemini returned no text. Try again.' });
    return sendJson(response, 200, { text });
  } catch (error) {
    return sendJson(response, error.status || 502, { error: error.name === 'TimeoutError' ? 'Gemini request timed out.' : error.message || 'AI request failed.' });
  }
}

const contentTypes = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon'
};

function serveStatic(request, response) {
  if (!['GET', 'HEAD'].includes(request.method)) {
    response.writeHead(405).end();
    return;
  }
  let pathname;
  try {
    pathname = decodeURIComponent(new URL(request.url, `http://${HOST}:${PORT}`).pathname);
  } catch {
    response.writeHead(400).end('Invalid URL');
    return;
  }
  if (pathname === '/') pathname = '/index.html';
  const filePath = path.resolve(ROOT, `.${pathname}`);
  if (!filePath.startsWith(`${ROOT}${path.sep}`)) {
    response.writeHead(403).end('Forbidden');
    return;
  }
  fs.stat(filePath, (error, stat) => {
    if (error || !stat.isFile()) {
      response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Not found');
      return;
    }
    response.writeHead(200, {
      'Content-Type': contentTypes[path.extname(filePath).toLowerCase()] || 'application/octet-stream',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'strict-origin-when-cross-origin'
    });
    if (request.method === 'HEAD') return response.end();
    fs.createReadStream(filePath).pipe(response);
  });
}

const server = http.createServer((request, response) => {
  const pathname = new URL(request.url, `http://${HOST}:${PORT}`).pathname;
  if (pathname === '/api/health' && request.method === 'GET') {
    return sendJson(response, 200, { ok: true, aiAvailable: Boolean(process.env.GEMINI_API_KEY) });
  }
  if (!authorized(request)) {
    response.setHeader('WWW-Authenticate', 'Basic realm="Juris private workspace", charset="UTF-8"');
    response.setHeader('Cache-Control', 'no-store');
    return sendJson(response, 401, { error: 'Sign in to access this private Juris workspace.' });
  }
  if (pathname === '/api/gemini') return void handleGemini(request, response);
  if (pathname.startsWith('/api/')) return sendJson(response, 404, { error: 'API endpoint not found.' });
  serveStatic(request, response);
});

server.listen(PORT, HOST, () => {
  console.log(`Juris is available at http://${HOST}:${PORT}`);
  console.log(`Gemini AI ${process.env.GEMINI_API_KEY ? 'is configured' : 'is not configured (local screening remains available)'}.`);
});
