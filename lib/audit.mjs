import fs from 'node:fs';
import path from 'node:path';
import { launch, VERSION } from './deps.mjs';
import { context, visit, inventory, choosePages, sitemapLinks, botWall } from './browser.mjs';
import { log, pathOf, readJson, slug, writeJson } from './util.mjs';
import { functional } from './checks/functional.mjs';
import { a11y } from './checks/a11y.mjs';
import { visual } from './checks/visual.mjs';
import { perf } from './checks/perf.mjs';
import { security } from './checks/security.mjs';

const CHECKS = { functional, accessibility: a11y, visual, security, performance: perf };
export class CannotAudit extends Error {}

export const siteDir = (out, url) => path.join(out, slug(new URL(url).host));
export const listRuns = (dir) => fs.existsSync(dir)
  ? fs.readdirSync(dir).filter((d) => fs.existsSync(path.join(dir, d, 'run.json'))).sort().map((d) => path.join(dir, d)) : [];

async function reach(browser, url, o) {
  const ctx = await context(browser, { storageState: o.storageState });
  try {
    const page = await ctx.newPage();
    let res;
    try { res = await visit(page, url); } catch (e) { throw new CannotAudit(`Could not open ${url}: ${e.message.split('\n')[0].replace(/^page\.goto: /, '')}`); }
    const wall = await botWall(res, page);
    if (wall) throw new CannotAudit(`Stopped: ${wall}, so the real site cannot be seen. Ask the site owner to allow this computer, or test a staging copy.`);
    if (res.status() >= 400) throw new CannotAudit(`Stopped: ${url} answered with error ${res.status()}.`);
    const finalUrl = page.url();
    const inv = await inventory(page);
    if (o.page?.length) return { finalUrl, inv, pages: [...new Set(o.page.map((p) => new URL(p, finalUrl).href))] };
    const { origin } = new URL(finalUrl);
    const links = [...inv.links].sort((a, b) => b.visible - a.visible);
    const candidates = choosePages(finalUrl.split('#')[0], [...links, ...await sitemapLinks(origin)]);
    // A dead page is reported as a broken link. Testing its layout and speed too would count it twice.
    const pages = [candidates[0]];
    for (const c of candidates.slice(1, o.pages * 3)) {
      if (pages.length >= o.pages) break;
      const r = await ctx.request.get(c, { timeout: 15000, failOnStatusCode: false }).catch(() => null);
      if (r?.ok() && /html/.test(r.headers()['content-type'] ?? '')) pages.push(c);
    }
    return { finalUrl, inv, pages };
  } finally { await ctx.close(); }
}

export async function audit(url, o) {
  const started = Date.now();
  const browser = await launch();
  try {
    const { finalUrl, inv, pages } = await reach(browser, url, o);
    const start = new URL(finalUrl);
    start.hash = '';
    const origin = start.origin;
    const outside = pages.find((p) => new URL(p).origin !== origin);
    if (outside) throw new CannotAudit(`${outside} is not on ${origin}. Audit one site at a time.`);

    const dir = siteDir(o.out, start.href);
    const previous = listRuns(dir).at(-1);
    const runDir = path.join(dir, new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-'));
    fs.mkdirSync(path.join(runDir, 'findings'), { recursive: true });
    // Reports describe someone's weak spots. Keep them out of git unless a person decides otherwise.
    const ignore = path.join(o.out, '.gitignore');
    if (!fs.existsSync(ignore)) fs.writeFileSync(ignore, '*\n');
    log(`Testing ${origin}: ${pages.map(pathOf).join(', ')}`);

    const run = {
      tool: `greenlight ${VERSION}`, url: start.href, requested: url, origin, at: new Date().toISOString(), pages: pages.map(pathOf), signedIn: !!o.storageState,
      builtWith: inv.builtWith, coverage: {}, facts: {}, brand: o.brand, logo: o.logo,
      ids: previous ? { ...readJson(path.join(previous, 'run.json')).ids } : {},
    };
    const areas = Object.keys(CHECKS).filter((a) => (!o.only || o.only.includes(a)) && !o.skip?.includes(a));
    const check = async (area) => {
      const t = Date.now();
      try {
        const r = await CHECKS[area]({ browser, pages, origin, runDir, storageState: o.storageState, probe: o.probe, runs: o.perfRuns, maxPages: o.perfPages });
        const expected = r.expected ?? pages.length;
        const status = r.done === 0 ? 'failed' : r.errors.length || r.done < expected ? 'partial' : 'ok';
        run.coverage[area] = { status, pages: r.done, expected, errors: r.errors, seconds: Math.round((Date.now() - t) / 1000) };
        run.facts[area] = r.facts;
        writeJson(path.join(runDir, 'findings', `scan-${area}.json`), { findings: r.findings });
        log(`  ${status === 'ok' ? 'done' : status}  ${area} (${r.done}/${expected} pages, ${run.coverage[area].seconds}s)`);
      } catch (e) {
        run.coverage[area] = { status: 'failed', pages: 0, errors: [e.message.split('\n')[0]] };
        log(`  failed  ${area}: ${e.message.split('\n')[0]}`);
      }
    };
    // Speed is measured alone, so the other checks cannot slow it down.
    if (areas.includes('performance')) await check('performance');
    await Promise.all(areas.filter((a) => a !== 'performance').map(check));
    for (const a of Object.keys(CHECKS)) run.coverage[a] ??= { status: 'skipped', pages: 0, errors: [] };
    run.seconds = Math.round((Date.now() - started) / 1000);
    writeJson(path.join(runDir, 'run.json'), run);
    return { runDir, previous };
  } finally { await browser.close(); }
}
