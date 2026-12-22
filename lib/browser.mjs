import { request } from './util.mjs';

/** Injected into every page we open. Gives checks a short, unique CSS selector for an element. */
export const HELPERS = () => {
  const unique = (s) => { try { return document.querySelectorAll(s).length === 1; } catch { return false; } };
  window.__greenlight = {
    selector(el) {
      const parts = [];
      for (let n = el; n && n.nodeType === 1 && parts.length < 6; n = n.parentElement) {
        if (n.id && unique(`#${CSS.escape(n.id)}`)) { parts.unshift(`#${CSS.escape(n.id)}`); break; }
        const tag = n.localName;
        const same = n.parentElement ? [...n.parentElement.children].filter((c) => c.localName === tag) : [];
        parts.unshift(same.length > 1 ? `${tag}:nth-of-type(${same.indexOf(n) + 1})` : tag);
        if (unique(parts.join(' > '))) break;
      }
      return parts.join(' > ');
    },
    visible(el) {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
    },
  };
};

export async function context(browser, options = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, ...options });
  await ctx.addInitScript(HELPERS);
  return ctx;
}

/** Load a page and let it settle. Pages that never go quiet (chat, analytics) are fine. */
export async function visit(page, url) {
  const res = await page.goto(url, { waitUntil: 'load', timeout: 45000 });
  await page.waitForLoadState('networkidle', { timeout: 4000 }).catch(() => {});
  return res;
}

/** Scroll through once so lazy images load and scroll-in sections appear. */
export async function scrollThrough(page) {
  await page.evaluate(async () => {
    const step = Math.max(300, innerHeight * 0.8);
    for (let y = 0, i = 0; y < document.documentElement.scrollHeight && i < 40; y += step, i++) {
      scrollTo({ top: y, behavior: 'instant' });
      await new Promise((r) => setTimeout(r, 70));
    }
    scrollTo({ top: 0, behavior: 'instant' });
    await new Promise((r) => setTimeout(r, 200));
  });
}

/** A bot wall is not the site. Grading one would produce a confident, useless report. */
export async function botWall(res, page) {
  const headers = res?.headers() ?? {};
  if (headers['cf-mitigated'] === 'challenge') return 'Cloudflare is showing a bot check';
  const title = await page.title();
  if (/^(just a moment|attention required|access denied|are you a robot|verify you are human|security check)/i.test(title)) {
    return `the site answered with "${title.slice(0, 60)}"`;
  }
  return null;
}

const RISKY = /(log-?out|sign-?out|delete|remove|unsubscribe|deactivate|cancel|add-to-cart|empty-cart)/i;
const ASSET = /\.(pdf|zip|jpe?g|png|gif|webp|avif|svg|mp4|mp3|docx?|xlsx?|pptx?|csv|xml|json|ics|dmg|exe)$/i;
export const isRisky = (url) => RISKY.test(new URL(url).pathname + new URL(url).search);

/** What is on this page: links, forms and hints about how it was built. */
export const inventory = (page) => page.evaluate(() => ({
  title: document.title.trim(),
  links: [...document.querySelectorAll('a[href]')].map((a) => ({
    raw: a.getAttribute('href'), href: a.href,
    text: (a.innerText || a.getAttribute('aria-label') || a.querySelector('img')?.alt || '').trim().slice(0, 60),
    nav: !!a.closest('nav, header, [role=navigation]'),
    visible: window.__greenlight.visible(a),
    selector: window.__greenlight.selector(a),
  })),
  forms: [...document.forms].map((f) => ({
    action: f.action || location.href, method: (f.getAttribute('method') || 'get').toLowerCase(), selector: window.__greenlight.selector(f),
    fields: [...f.elements].filter((e) => e.name || e.type === 'password').map((e) => ({ name: e.name, type: e.type, required: !!e.required })),
  })),
  passwordFields: document.querySelectorAll('input[type=password]').length,
  headings: [...document.querySelectorAll('h1,h2,h3')].slice(0, 40).map((h) => `${h.localName}: ${h.textContent.trim().replace(/\s+/g, ' ').slice(0, 80)}`),
  buttons: [...document.querySelectorAll('button,[role=button]')].slice(0, 40).map((b) => (b.innerText || b.getAttribute('aria-label') || '').trim().slice(0, 40)),
  builtWith: [
    ['Next.js', '#__next, script[src*="/_next/"]'], ['WordPress', 'link[href*="wp-content"], script[src*="wp-includes"]'],
    ['Shopify', 'script[src*="cdn.shopify.com"]'], ['Webflow', 'html[data-wf-site]'], ['Wix', 'meta[content*="Wix.com"]'],
    ['Squarespace', 'script[src*="squarespace"]'], ['React', '#root'], ['Astro', 'astro-island'],
  ].filter(([, s]) => document.querySelector(s)).map(([n]) => n),
}));

/** Navigation first, then variety: one page per section beats five blog posts. */
export function choosePages(start, links) {
  const home = new URL(start);
  const clean = (u) => { u.hash = ''; return u.href; };
  const seen = new Set([clean(new URL(start)).replace(/\/$/, '')]);
  const pool = [];
  for (const l of [...links].sort((a, b) => b.nav - a.nav)) {
    let u;
    try { u = new URL(l.href); } catch { continue; }
    if (u.origin !== home.origin || ASSET.test(u.pathname) || isRisky(u.href)) continue;
    const href = clean(u);
    if (seen.has(href.replace(/\/$/, ''))) continue;
    seen.add(href.replace(/\/$/, ''));
    pool.push({ href, section: u.pathname.split('/')[1] ?? '' });
  }
  const picked = [];
  const sections = new Set();
  for (const p of pool) if (!sections.has(p.section)) { sections.add(p.section); picked.push(p); }
  for (const p of pool) if (!picked.includes(p)) picked.push(p);
  return [start, ...picked.map((p) => p.href)];
}

export async function sitemapLinks(origin) {
  try {
    const res = await request(`${origin}/sitemap.xml`);
    if (!res.ok) return [];
    const xml = (await res.text()).slice(0, 2_000_000);
    return [...xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/g)].slice(0, 200).map((m) => ({ href: m[1].replaceAll('&amp;', '&'), nav: false }));
  } catch { return []; } // no reachable sitemap: page links are enough
}
