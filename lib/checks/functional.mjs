import { context, visit, inventory, isRisky } from '../browser.mjs';
import { mapLimit, pathOf, request, isLocal } from '../util.mjs';

const MAX_INTERNAL = 150;
const MAX_EXTERNAL = 50;

export async function functional({ browser, pages, origin, storageState }) {
  const findings = [];
  const add = (f) => findings.push({ area: 'functional', ...f });
  const facts = { pages: [], linksChecked: 0, linksSkipped: 0 };
  const links = new Map();
  const errors = [];
  const ctx = await context(browser, { storageState });

  for (const url of pages) {
    const at = pathOf(url);
    const page = await ctx.newPage();
    const consoleErrors = [];
    page.on('pageerror', (e) => consoleErrors.push({ kind: 'crash', text: `${e.name}: ${e.message}`.slice(0, 300) }));
    page.on('console', (m) => {
      if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) consoleErrors.push({ kind: 'console', text: m.text().slice(0, 300) });
    });
    page.on('response', (r) => {
      const u = new URL(r.url());
      if (r.status() < 400 || u.origin !== origin || r.request().isNavigationRequest()) return;
      const server = r.status() >= 500;
      add({
        rule: `request-${r.status()}-${u.pathname}`, severity: server ? 'major' : 'minor', page: at,
        title: server ? `The server fails when the page asks for ${u.pathname}` : `The page asks for ${u.pathname}, which does not load`,
        actual: `${r.request().method()} ${u.pathname} answered ${r.status()}`, expected: 'Every request the page makes succeeds',
        steps: [`Open ${url}`, 'Open the browser developer tools, Network tab', `Look for ${u.pathname}`],
        fix: server ? 'Check the server logs for this address.' : 'Restore the missing file, or remove the reference to it.',
      });
    });
    try {
      const res = await visit(page, url);
      const status = res?.status() ?? 0;
      if (status >= 400) {
        add({ rule: `page-${status}-${at}`, severity: status >= 500 ? 'critical' : 'major', page: at, title: `The page ${at} answers with error ${status}`,
          expected: 'The page opens', actual: `HTTP ${status}`, steps: [`Open ${url}`], fix: 'Restore the page or redirect it to its replacement.' });
      }
      const inv = await inventory(page);
      const missingAnchors = await page.evaluate(() => [...document.querySelectorAll('a[href^="#"]')]
        .map((a) => ({ raw: a.getAttribute('href'), selector: window.__greenlight.selector(a), visible: window.__greenlight.visible(a) }))
        .filter((a) => /^#[A-Za-z][\w-]*$/.test(a.raw) && a.raw !== '#top' && a.visible)
        .filter((a) => { const id = decodeURIComponent(a.raw.slice(1)); return !document.getElementById(id) && !document.getElementsByName(id).length; }));
      for (const a of missingAnchors) {
        add({ rule: `anchor-${a.raw}`, severity: 'minor', page: at, title: `A link jumps to "${a.raw}", which is not on the page`, selector: a.selector,
          expected: 'The page scrolls to the section', actual: 'Nothing with that name exists on the page', fix: `Add id="${a.raw.slice(1)}" to the target section, or correct the link.` });
      }
      for (const l of inv.links) {
        if (l.raw.trim() === '' && l.visible) {
          add({ rule: 'empty-href', severity: 'minor', page: at, title: 'Some links have no destination', selector: l.selector,
            expected: 'The link opens something', actual: `"${l.text || 'unnamed link'}" only reloads the page`, fix: 'Give each link a real address, or make it a button.' });
        }
        if (!/^https?:/.test(l.href)) continue;
        const key = l.href.split('#')[0];
        const have = links.get(key) ?? { ...l, href: key, pages: new Set(), nav: false };
        have.pages.add(at); have.nav ||= l.nav; links.set(key, have);
      }
      for (const f of inv.forms) {
        if (url.startsWith('https:') && f.action.startsWith('http:')) {
          findings.push({ area: 'security', rule: `insecure-form-${f.action}`, severity: 'major', page: at, title: 'A form sends what people type without encryption',
            selector: f.selector, actual: `The form posts to ${f.action}`, expected: 'Forms post to an https address', fix: 'Change the form action to https.' });
        }
      }
      if (inv.passwordFields && url.startsWith('http:') && !isLocal(new URL(url).hostname)) {
        findings.push({ area: 'security', rule: 'password-over-http', severity: 'critical', page: at, title: 'A password field is on an unencrypted page', selector: 'input[type=password]',
          expected: 'Sign-in pages use https', actual: 'The page loads over http, so passwords can be read in transit', fix: 'Serve the whole site over https and redirect http to it.' });
      }
      facts.pages.push({ page: at, status, title: inv.title, forms: inv.forms, headings: inv.headings, buttons: inv.buttons, builtWith: inv.builtWith });
    } catch (e) {
      errors.push(`${at}: ${e.message.split('\n')[0]}`);
    }
    for (const e of consoleErrors) {
      add({ rule: `js-${e.text.replace(/\d+/g, 'N').replace(/https?:\S+/g, 'URL').slice(0, 120)}`, severity: 'minor', page: at,
        title: e.kind === 'crash' ? 'A script crashes when the page loads' : 'The page logs an error when it loads',
        actual: e.text, expected: 'The page loads without script errors', steps: [`Open ${url}`, 'Open the browser developer tools, Console tab'],
        fix: 'Trace the error in the console. Check whether anything on the page stopped working because of it.' });
    }
    await page.close();
  }

  // Links. Never open one that could sign out, delete or buy something.
  const all = [...links.values()];
  const safe = all.filter((l) => !isRisky(l.href));
  const inside = safe.filter((l) => new URL(l.href).origin === origin).slice(0, MAX_INTERNAL);
  const outside = safe.filter((l) => new URL(l.href).origin !== origin).slice(0, MAX_EXTERNAL);
  facts.linksChecked = inside.length + outside.length;
  facts.linksSkipped = all.length - facts.linksChecked;
  await mapLimit([...inside, ...outside], 5, async (l) => {
    const internal = new URL(l.href).origin === origin;
    const get = async (method) => {
      if (internal) return (await ctx.request.fetch(l.href, { method, timeout: 15000, failOnStatusCode: false })).status();
      const res = await request(l.href, { method, redirect: 'follow' });
      await res.body?.cancel();
      return res.status;
    };
    let status;
    try {
      status = await get('HEAD');
      if (status >= 400) status = await get('GET'); // many servers answer HEAD wrongly
    } catch (e) {
      if (internal || e.cause?.code !== 'ENOTFOUND') return; // slow or blocking a bot is not proof of a broken link
      status = 'no such site';
    }
    // Other people's sites often refuse bots with 403 or 429, so only "gone" counts there.
    const broken = internal ? status === 404 || status === 410 || status >= 500 : [404, 410, 'no such site'].includes(status);
    if (!broken) return;
    const name = l.text ? `"${l.text}"` : 'An unnamed link';
    add({ rule: `broken-link-${l.href}`, severity: internal && l.nav ? 'major' : 'minor', pages: [...l.pages], selector: l.selector,
      title: `${name} leads to a page that does not exist`, actual: `${l.href} answered: ${status}`, expected: 'The link opens a working page',
      steps: [`Open ${[...l.pages][0]}`, `Click ${name}`], fix: 'Correct the address, restore the page, or remove the link.' });
  });

  try {
    const res = await request(`${origin}/greenlight-check-${Date.now().toString(36)}`);
    await res.body?.cancel();
    if (res.status === 200) {
      add({ rule: 'soft-404', severity: 'minor', page: '/', title: 'Missing pages pretend to exist', actual: 'A made-up address answered 200 (found) instead of 404 (not found)',
        expected: 'Addresses that do not exist answer 404', fix: 'Return a 404 status for unknown addresses, so search engines and link checkers can tell.' });
    }
  } catch { /* the page visits above already report an unreachable site */ }

  await ctx.close();
  return { findings, facts, errors, done: facts.pages.length };
}
