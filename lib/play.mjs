/**
 * Run a short list of steps in a fresh browser and say exactly what happened.
 * Agents use this to explore, and anyone can run the same file again to see the same bug.
 *
 * Nothing is ever sent to the site by default: requests that could change something
 * (POST, PUT, PATCH, DELETE) are stopped in the browser and listed in the result.
 */
import fs from 'node:fs';
import path from 'node:path';
import { launch } from './deps.mjs';
import { context, visit } from './browser.mjs';
import { writeJson, slug } from './util.mjs';

const READ_ONLY = new Set(['GET', 'HEAD', 'OPTIONS']);
const SNAPSHOT_LIMIT = 7000;
export const ACTIONS = ['goto', 'click', 'dblclick', 'fill', 'press', 'select', 'check', 'hover', 'scroll', 'wait', 'back', 'reload', 'offline', 'online', 'resize', 'look', 'screenshot', 'expect'];

/** The browser's own form messages never show up in a screenshot, so read them from the page. */
const fieldsIn = (root) => [...root.querySelectorAll('input:not([type=hidden]),select,textarea')].slice(0, 30)
  .map((e) => ({ name: e.name || e.id, type: e.type, required: e.required, filled: !!e.value }));
const refused = () => [...document.querySelectorAll('form :invalid')].filter((e) => e.localName !== 'fieldset').slice(0, 10)
  .map((e) => ({ field: e.name || e.id || e.localName, browserSays: e.validationMessage }));

export async function play(script, { runDir, name, origin, storageState, allowSubmit = false }) {
  if (!Array.isArray(script.steps) || !script.steps.length) throw new Error('The steps file needs a "steps" list');
  const bad = script.steps.find((s) => !ACTIONS.includes(s.do));
  if (bad) throw new Error(`Unknown step "${bad.do}". Use: ${ACTIONS.join(', ')}`);
  const viewport = script.viewport ?? { width: 1280, height: 800 };
  const out = { name, ok: true, steps: [], console: [], failedRequests: [], stoppedWrites: [], stoppedLeaving: [], dialogs: [] };
  const browser = await launch();
  try {
    const ctx = await context(browser, { viewport, isMobile: viewport.width < 1000, hasTouch: viewport.width < 1000, colorScheme: script.colorScheme ?? 'light', storageState, serviceWorkers: 'block', acceptDownloads: false });
    const page = await ctx.newPage();
    await ctx.route('**/*', (route) => {
      const r = route.request();
      if (!allowSubmit && !READ_ONLY.has(r.method())) {
        out.stoppedWrites.push(`${r.method()} ${r.url().slice(0, 200)}`);
        // 204 means "nothing to show", so a blocked form leaves the page as it was instead of on an error page.
        return r.isNavigationRequest() ? route.fulfill({ status: 204 }) : route.abort('blockedbyclient');
      }
      if (r.isNavigationRequest() && r.frame() === page.mainFrame() && new URL(r.url()).origin !== origin) {
        out.stoppedLeaving.push(r.url().slice(0, 200));
        return route.abort('blockedbyclient');
      }
      return route.continue();
    });
    page.on('console', (m) => { if (m.type() === 'error') out.console.push(m.text().slice(0, 300)); });
    page.on('pageerror', (e) => out.console.push(`Uncaught ${e.name}: ${e.message}`.slice(0, 300)));
    page.on('response', (r) => { if (r.status() >= 400) out.failedRequests.push(`${r.status()} ${r.request().method()} ${r.url().slice(0, 200)}`); });
    page.on('dialog', (d) => { out.dialogs.push(`${d.type()}: ${d.message().slice(0, 200)}`); d.dismiss().catch(() => {}); });

    const shotDir = path.join(runDir, 'evidence/plays');
    fs.mkdirSync(shotDir, { recursive: true });
    const shot = async (label) => {
      const rel = `evidence/plays/${slug(name)}-${slug(label)}.jpg`;
      await page.screenshot({ path: path.join(runDir, rel), type: 'jpeg', quality: 80, animations: 'disabled' });
      return rel;
    };
    const quiet = () => page.waitForLoadState('networkidle', { timeout: 2500 }).catch(() => {});
    const on = (s) => { if (!s.on) throw new Error(`"${s.do}" needs "on", a selector`); return page.locator(s.on).first(); };
    const act = {
      goto: async (s) => {
        const to = new URL(s.url ?? '/', origin);
        if (to.origin !== origin) throw new Error(`${to.origin} is outside the site being tested`);
        return { status: (await visit(page, to.href))?.status() };
      },
      click: (s) => on(s).click({ timeout: 6000 }), dblclick: (s) => on(s).dblclick({ timeout: 6000 }),
      fill: (s) => on(s).fill(s.repeat ? String(s.text).repeat(s.repeat) : String(s.text ?? ''), { timeout: 6000 }),
      press: (s) => (s.on ? on(s).press(s.key, { timeout: 6000 }) : page.keyboard.press(s.key)),
      select: (s) => on(s).selectOption(s.value, { timeout: 6000 }), check: (s) => on(s).check({ timeout: 6000 }),
      hover: (s) => on(s).hover({ timeout: 6000 }), scroll: (s) => (s.on ? on(s).scrollIntoViewIfNeeded({ timeout: 6000 }) : page.mouse.wheel(0, s.by ?? 800)),
      wait: (s) => page.waitForTimeout(Math.min(s.ms ?? 1000, 10000)),
      back: () => page.goBack({ timeout: 15000 }).then(() => {}), reload: () => page.reload({ timeout: 30000 }).then(() => {}),
      offline: () => ctx.setOffline(true), online: () => ctx.setOffline(false),
      resize: (s) => page.setViewportSize({ width: s.width, height: s.height ?? 800 }),
      look: async (s) => {
        const target = s.on ? on(s) : page.locator('body');
        const t = await target.ariaSnapshot({ timeout: 8000 });
        const fields = await target.evaluate(fieldsIn);
        return { ...(fields.length && { fields }), view: t.length > SNAPSHOT_LIMIT ? `${t.slice(0, SNAPSHOT_LIMIT)}\n(cut short: use "on" to look at one part)` : t };
      },
      screenshot: async (s) => ({ path: await shot(s.name ?? `step-${out.steps.length + 1}`) }),
      expect: async (s) => {
        const wait = { timeout: s.ms ?? 4000 };
        if (s.url && !page.url().includes(s.url)) throw new Error(`Expected the address to contain "${s.url}", but it is ${page.url()}`);
        if (s.visible) await page.locator(s.visible).first().waitFor({ state: 'visible', ...wait }).catch(() => { throw new Error(`Expected to see ${s.visible}`); });
        if (s.hidden) await page.locator(s.hidden).first().waitFor({ state: 'hidden', ...wait }).catch(() => { throw new Error(`Expected ${s.hidden} to be gone`); });
        if (s.text) await page.getByText(s.text).first().waitFor({ state: 'visible', ...wait }).catch(() => { throw new Error(`Expected to see the text "${s.text}"`); });
        if (!s.url && !s.visible && !s.hidden && !s.text) throw new Error('"expect" needs url, visible, hidden or text');
      },
    };
    if (script.steps[0].do !== 'goto') await act.goto({ url: script.url ?? '/' });
    for (const [i, s] of script.steps.entries()) {
      const rec = { n: i + 1, do: s.do, ...(s.on && { on: s.on }) };
      const before = page.url();
      try {
        Object.assign(rec, { ok: true }, await act[s.do](s));
        if (['click', 'dblclick', 'press', 'select', 'check'].includes(s.do)) await quiet();
        if (page.url() !== before) rec.nowAt = page.url();
        if (['click', 'press'].includes(s.do)) {
          const bad = await page.evaluate(refused);
          if (bad.length) rec.invalidFields = bad;
        }
      } catch (e) {
        rec.ok = false;
        rec.error = e.message.split('\n').slice(0, 3).join(' ').slice(0, 400);
        out.ok = false;
        rec.screenshot = await shot(`failed-step-${i + 1}`).catch(() => undefined);
        out.steps.push(rec);
        break;
      }
      out.steps.push(rec);
    }
    out.endedAt = page.url();
    for (const k of ['console', 'failedRequests', 'stoppedWrites', 'stoppedLeaving']) out[k] = [...new Set(out[k])].slice(0, 15);
  } finally { await browser.close(); }
  writeJson(path.join(runDir, 'plays', `${slug(name)}.result.json`), out);
  return out;
}
