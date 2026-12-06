// Local server: the page (public/) and the API, with the same handlers that run on Vercel.
// Usage: node server.js   then open http://localhost:3000
// Also the owner page (owner/, local only): http://127.0.0.1:3000/owner
import http from 'node:http'
import fs from 'node:fs/promises'
import path from 'node:path'

// Load .env before the API modules read their settings (never printed).
try { process.loadEnvFile() } catch {}
const check = await import('./api/check.js')
const health = await import('./api/health.js')
const mcp = await import('./api/mcp.js')
const agent = await import('./api/agent.js')
const registration = await import('./api/registration.js')
const orgs = await import('./api/orgs.js')

const PORT = Number(process.env.PORT) || 3000
// Only this computer can connect, unless HOST says otherwise (e.g. HOST=0.0.0.0).
// Vercel doesn't use this file: online, api/ and public/ are served by Vercel itself.
const HOST = process.env.HOST || '127.0.0.1'
const PUBLIC = path.resolve('public')
const ROUTES = {
  '/api/check': check,
  '/api/health': health,
  '/api/mcp': mcp,
  '/api/agent': agent,
  '/api/registration': registration,
  '/api/orgs': orgs,
}
// Same rewrites as vercel.json.
const REWRITES = { '/.well-known/agent-registration.json': '/api/registration' }
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
}

// Node request -> standard Request (the client IP goes in x-forwarded-for, as on Vercel).
async function toRequest(req, url) {
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  const headers = new Headers(req.headers)
  headers.set('x-forwarded-for', req.socket.remoteAddress || 'unknown')
  const hasBody = !['GET', 'HEAD'].includes(req.method)
  return new Request(url, { method: req.method, headers, body: hasBody ? Buffer.concat(chunks) : undefined })
}

async function sendResponse(res, response) {
  res.writeHead(response.status, Object.fromEntries(response.headers))
  res.end(Buffer.from(await response.arrayBuffer()))
}

async function serveApi(req, res, url) {
  const route = ROUTES[url.pathname]
  const handler = route?.[req.method]
  if (!handler) {
    res.writeHead(route ? 405 : 404, { 'content-type': 'application/json' })
    return res.end(JSON.stringify({ error: route ? 'Method not allowed' : 'Not found' }))
  }
  await sendResponse(res, await handler(await toRequest(req, url)))
}

// Owner page (owner/): local only, never deployed. Only for connections from this computer,
// with a local Host header (also when HOST lets others connect to the rest of the server).
const OWNER = path.resolve('owner')
const OWNER_FILES = { '/owner': 'index.html', '/owner/': 'index.html', '/owner/page.js': 'page.js', '/owner/owner.css': 'owner.css' }
const OWNER_HEADERS = { 'cache-control': 'no-store', 'x-frame-options': 'DENY', 'content-security-policy': "frame-ancestors 'none'", 'referrer-policy': 'no-referrer' }
const isLocal = (req) =>
  ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress) &&
  ['127.0.0.1', 'localhost', '[::1]'].includes((req.headers.host || '').replace(/:\d+$/, ''))

async function serveOwner(req, res, url) {
  if (!isLocal(req)) {
    res.writeHead(403, { 'content-type': 'text/plain' })
    return res.end('The owner page is local only.')
  }
  const owner = await import('./owner/routes.js')
  const api = { '/owner/api/plan': owner.handlePlan, '/owner/api/receipt': owner.handleReceipt }[url.pathname]
  if (api) {
    if (req.method !== 'GET') {
      res.writeHead(405, { 'content-type': 'application/json' })
      return res.end(JSON.stringify({ error: 'Method not allowed' }))
    }
    return sendResponse(res, await api(await toRequest(req, url)))
  }
  const file = OWNER_FILES[url.pathname]
  if (!file) {
    res.writeHead(404, { 'content-type': 'text/plain' })
    return res.end('Not found')
  }
  const content = await fs.readFile(path.join(OWNER, file))
  res.writeHead(200, { 'content-type': TYPES[path.extname(file)], ...OWNER_HEADERS })
  res.end(content)
}

async function serveStatic(res, url) {
  const file = path.join(PUBLIC, url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname))
  if (!file.startsWith(PUBLIC + path.sep)) {
    res.writeHead(403)
    return res.end()
  }
  try {
    const content = await fs.readFile(file)
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream' })
    res.end(content)
  } catch {
    res.writeHead(404, { 'content-type': 'text/plain' })
    res.end('Not found')
  }
}

http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`)
  if (REWRITES[url.pathname]) url.pathname = REWRITES[url.pathname]
  try {
    if (url.pathname.startsWith('/api/')) await serveApi(req, res, url)
    else if (url.pathname === '/owner' || url.pathname.startsWith('/owner/')) await serveOwner(req, res, url)
    else await serveStatic(res, url)
  } catch (e) {
    console.error(e)
    if (!res.headersSent) res.writeHead(500)
    res.end()
  }
}).listen(PORT, HOST, () => console.log(`Vero running on http://${HOST}:${PORT}`))
