/** Two small sites: "buggy" has known problems planted in it, "clean" has none. */
import http from 'node:http';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const HEADERS = {
  'content-security-policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'",
  'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'permissions-policy': 'camera=()',
};

const clean = (title, body) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title}</title><meta name="description" content="A small, well-behaved bakery site used for testing."><link rel="icon" href="/logo.png">
<style>body{font:18px/1.5 system-ui;margin:0;color:#111;background:#fff}header,main,footer{padding:16px}nav a{display:inline-block;padding:12px;color:#0b3d91}a:focus-visible,button:focus-visible{outline:3px solid #0b3d91}img{max-width:100%}</style></head>
<body><header><nav aria-label="Main"><a href="/">Home</a><a href="/bread">Bread</a><a href="/visit">Visit us</a></nav></header><main>${body}</main><footer>Hill Street Bakery</footer></body></html>`;
const CLEAN = {
  '/': clean('Hill Street Bakery', '<h1>Fresh bread every morning</h1><p>We open at seven.</p><img src="/logo.png" alt="Our shop front" width="64" height="64">'),
  '/bread': clean('Bread', '<h1>Our bread</h1><p>Rye, sourdough and seeded.</p>'),
  '/visit': clean('Visit us', '<h1>Visit us</h1><p>12 Hill Street.</p>'),
};

const BUGGY = {
  '/': `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>Corner Shop</title>
<style>body{font:16px system-ui;margin:0;background:#fff}nav a{padding:10px;color:#0b3d91}.pale{color:#bbb}.wide{width:900px;height:40px;background:#ddd}.nofocus:focus{outline:none}</style></head>
<body><nav><a href="/">Home</a><a href="/about">About</a><a href="/gone">Deals</a><a href="/logout">Log out</a></nav>
<h1>Corner Shop</h1><p class="pale">This text is far too pale to read.</p><div class="wide">Wide banner</div>
<img src="/missing.png" width="80" height="80"><a class="nofocus" href="/about">Invisible focus</a> <a href="">Nowhere</a> <a href="#nothing">Jump</a>
<form id="contact" method="post" action="/send"><input name="email" type="email"><button>Send</button></form>
<button id="total" onclick="document.querySelector('#out').textContent='Total: '+(0.1+0.2)">Add up</button><p id="out"></p>
<script>fetch('/api/stock');setTimeout(()=>{undefinedFunction()},50)</script></body></html>`,
  '/about': '<!doctype html><html lang="en"><head><title>About</title></head><body><main><h1>About</h1><p>{{RUN_ID}} <b>&lt;script&gt;</b></p></main></body></html>',
};

export function serve(kind) {
  const hits = [];
  const pages = { clean: CLEAN, buggy: BUGGY }[kind] ?? {};
  const server = http.createServer((req, res) => {
    const { pathname } = new URL(req.url, 'http://x');
    hits.push(`${req.method} ${pathname}`);
    const send = (status, type, body, extra = {}) => { res.writeHead(status, { 'content-type': type, ...(kind === 'clean' ? HEADERS : {}), ...extra }); res.end(req.method === 'HEAD' ? undefined : body); };
    if (pages[pathname]) return send(200, 'text/html; charset=utf-8', pages[pathname], kind === 'buggy' ? { 'set-cookie': 'session_id=abc; Path=/' } : {});
    if (kind === 'clean' && pathname === '/logo.png') return send(200, 'image/png', PNG);
    if (kind === 'clean' && pathname === '/robots.txt') return send(200, 'text/plain', 'User-agent: *\nAllow: /\n');
    if (kind === 'buggy' && pathname === '/.env') return send(200, 'text/plain', 'DB_PASSWORD=planted-for-tests\n');
    if (kind === 'buggy' && pathname === '/api/stock') return send(500, 'application/json', '{}');
    if (kind === 'wall') return send(403, 'text/html', '<title>Just a moment...</title>', { 'cf-mitigated': 'challenge' });
    if (kind === 'spa') return send(200, 'text/html', CLEAN['/']); // answers 200 to everything, .env included
    return send(404, 'text/html', '<!doctype html><title>Not found</title><h1>Not found</h1>');
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${server.address().port}`, hits, close: () => new Promise((r) => { server.closeAllConnections(); server.close(r); }) })));
}

if (process.argv[1] === new URL(import.meta.url).pathname) console.log((await serve(process.argv[2] ?? 'buggy')).url);
