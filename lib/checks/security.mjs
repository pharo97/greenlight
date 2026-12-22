/** Looks at what the site already shows to every visitor. Sends no attacks. */
import tls from 'node:tls';
import { context, visit } from '../browser.mjs';
import { request, isLocal, pathOf } from '../util.mjs';

// A 200 proves nothing: many sites answer 200 for everything. The content has to match.
const EXPOSED = [
  { path: '/.env', looks: (t) => /^[A-Z][A-Z0-9_]*\s*=\s*\S/m.test(t) && !/<html|<!doctype/i.test(t), what: 'A settings file with secrets (.env)' },
  { path: '/.git/HEAD', looks: (t) => /^(ref: refs\/|[0-9a-f]{40}\s*$)/.test(t), what: 'The source code history (.git)' },
];

const certificate = (host, port) => new Promise((resolve, reject) => {
  const s = tls.connect({ host, port, servername: host, rejectUnauthorized: false, timeout: 10000 }, () => {
    const cert = s.getPeerCertificate();
    resolve({ trusted: s.authorized, problem: s.authorizationError ? String(s.authorizationError) : null, issuer: cert.issuer?.O ?? cert.issuer?.CN, validTo: cert.valid_to,
      daysLeft: Math.floor((new Date(cert.valid_to) - Date.now()) / 86400000), protocol: s.getProtocol() });
    s.end();
  });
  s.on('timeout', () => s.destroy(new Error('TLS connection timed out')));
  s.on('error', reject);
});

const SESSION = /sess|sid|auth|token|jwt|login/i;

export async function security({ browser, pages, origin, storageState, probe = true }) {
  const findings = [];
  const errors = [];
  const add = (f) => findings.push({ area: 'security', page: '/', ...f });
  const url = new URL(pages[0]);
  const local = isLocal(url.hostname);
  const facts = { tls: null, redirectsToHttps: null, headers: {}, cookies: [], thirdParties: [], probed: probe };

  if (url.protocol === 'https:') {
    try {
      facts.tls = await certificate(url.hostname, url.port || 443);
      if (!facts.tls.trusted && !local) {
        add({ rule: 'bad-certificate', severity: 'critical', title: 'Browsers warn visitors that the site is not safe', actual: `The security certificate is not trusted: ${facts.tls.problem}`,
          expected: 'A valid certificate', fix: 'Renew or reinstall the certificate. Most hosts do this free and automatically.' });
      } else if (facts.tls.daysLeft < 14 && !local) {
        add({ rule: 'certificate-expiring', severity: 'major', title: `The security certificate runs out in ${facts.tls.daysLeft} days`, actual: `Expires ${facts.tls.validTo}`,
          expected: 'More than two weeks left', fix: 'Check that automatic renewal is switched on.' });
      }
    } catch (e) { errors.push(`certificate: ${e.message}`); }
    if (!local && !url.port) {
      try {
        const res = await request(`http://${url.hostname}/`, { redirect: 'manual' });
        await res.body?.cancel();
        facts.redirectsToHttps = res.status >= 300 && res.status < 400 && /^https:/i.test(res.headers.get('location') ?? '');
        if (!facts.redirectsToHttps) {
          add({ rule: 'no-https-redirect', severity: 'major', title: 'The unencrypted address still works', actual: `http://${url.hostname}/ answered ${res.status} without moving visitors to https`,
            expected: 'http redirects to https', fix: 'Turn on "always use HTTPS" at your host or CDN.' });
        }
      } catch { facts.redirectsToHttps = null; } // port 80 closed: nothing unencrypted to reach
    }
  } else if (!local) {
    add({ rule: 'no-https', severity: 'major', title: 'The site is not encrypted', actual: 'It loads over http, so browsers mark it "Not secure"', expected: 'https', fix: 'Install a certificate and redirect http to https.' });
  }

  const ctx = await context(browser, { storageState, ignoreHTTPSErrors: local });
  const insecure = new Map();
  const third = new Set();
  let done = 0;
  for (const [i, target] of pages.entries()) {
    const page = await ctx.newPage();
    page.on('request', (r) => {
      if (!/^https?:/.test(r.url())) return;
      const u = new URL(r.url());
      if (r.resourceType() === 'script' && u.origin !== origin) third.add(u.host);
      if (url.protocol === 'https:' && u.protocol === 'http:' && !isLocal(u.hostname)) insecure.set(r.url(), pathOf(target));
    });
    try {
      const res = await visit(page, target);
      done++;
      if (i === 0) {
        const h = await res.allHeaders();
        const csp = h['content-security-policy'] ?? '';
        facts.headers = {
          'content-security-policy': !!csp,
          'strict-transport-security': url.protocol === 'https:' && !local ? !!h['strict-transport-security'] : null,
          'x-content-type-options': /nosniff/i.test(h['x-content-type-options'] ?? ''),
          'x-frame-options or frame-ancestors': !!h['x-frame-options'] || /frame-ancestors/i.test(csp),
          'referrer-policy': !!h['referrer-policy'],
          'permissions-policy': !!h['permissions-policy'],
        };
        const missing = Object.entries(facts.headers).filter(([, v]) => v === false).map(([k]) => k);
        if (missing.length) {
          add({ rule: 'missing-headers', severity: 'minor', title: `${missing.length} protective browser ${missing.length === 1 ? 'header is' : 'headers are'} missing`,
            actual: `Not sent: ${missing.join(', ')}`, expected: 'All of them are sent with every page', impact: 'These do not fix a hole by themselves. They limit the damage if one is found.',
            fix: 'Add the headers at your host or CDN. Start content-security-policy in report-only mode so it cannot break the site.', reference: 'https://owasp.org/www-project-secure-headers/' });
        }
      }
    } catch (e) { errors.push(`${pathOf(target)}: ${e.message.split('\n')[0]}`); }
    await page.close();
  }
  for (const [asset, at] of insecure) {
    add({ rule: 'mixed-content', severity: 'major', page: at, title: 'A secure page loads something without encryption', actual: asset.slice(0, 200), expected: 'Everything loads over https', fix: 'Change the address to https.' });
  }
  for (const c of await ctx.cookies()) {
    if (!url.hostname.endsWith(c.domain.replace(/^\./, ''))) continue;
    const missing = [!c.secure && url.protocol === 'https:' && 'Secure', !c.httpOnly && SESSION.test(c.name) && 'HttpOnly'].filter(Boolean);
    facts.cookies.push({ name: c.name, secure: c.secure, httpOnly: c.httpOnly, sameSite: c.sameSite }); // never the value
    if (missing.length) {
      add({ rule: `cookie-${c.name}`, severity: 'minor', title: `The cookie "${c.name}" is not fully protected`, actual: `Missing: ${missing.join(', ')}`, expected: 'Secure on every cookie, and HttpOnly on sign-in cookies', fix: `Set ${missing.join(' and ')} on this cookie.` });
    }
  }
  await ctx.close();
  facts.thirdParties = [...third].sort();

  if (probe) {
    for (const p of EXPOSED) {
      try {
        const res = await request(origin + p.path, { redirect: 'manual' });
        const text = res.status === 200 ? (await res.text()).slice(0, 5000) : '';
        if (text && p.looks(text)) {
          add({ rule: `exposed-${p.path}`, severity: 'critical', title: `${p.what} can be downloaded by anyone`, actual: `${origin}${p.path} is public. Its contents were not saved in this report.`,
            expected: 'The file is not reachable', fix: 'Block the file today, then replace every password and key it contained. Assume they have been copied.' });
        }
      } catch (e) { errors.push(`${p.path}: ${e.message}`); }
    }
  }
  return { findings, facts, errors, done };
}
