/** Take a close-up of each finding's element, with a red box around it. */
import fs from 'node:fs';
import path from 'node:path';
import { launch } from './deps.mjs';
import { context, visit } from './browser.mjs';
import { log } from './util.mjs';

const LIMIT = 30;

const mark = ({ selector, label }) => {
  const el = document.querySelector(selector);
  if (!el) return null;
  el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
  const r = el.getBoundingClientRect();
  if (r.width < 1 || r.height < 1) return null;
  const box = document.createElement('div');
  box.id = '__greenlight_mark';
  const style = (n, s) => { for (const [k, v] of Object.entries(s)) n.style.setProperty(k, v, 'important'); };
  style(box, { all: 'initial', position: 'fixed', left: `${r.left - 5}px`, top: `${r.top - 5}px`, width: `${r.width + 10}px`, height: `${r.height + 10}px`,
    border: '3px solid #d4242b', 'border-radius': '4px', 'box-sizing': 'border-box', 'z-index': '2147483647', 'pointer-events': 'none' });
  const tag = document.createElement('div');
  tag.textContent = label;
  style(tag, { all: 'initial', position: 'absolute', left: '-3px', [r.top > 40 ? 'bottom' : 'top']: '100%', background: '#d4242b', color: '#fff', font: '600 13px/1 system-ui, sans-serif', padding: '6px 8px', 'white-space': 'nowrap' });
  box.append(tag);
  document.documentElement.append(box);
  return { x: r.left, y: r.top, w: r.width, h: r.height };
};

export async function takeShots(runDir, run, findings, storageState) {
  const todo = findings.filter((f) => f.selectors.some((s) => !/^(html|body)$/.test(s)) && !f.evidence.some((e) => /\.(png|jpe?g|webp)$/i.test(e)) && f.severity !== 'trivial').slice(0, LIMIT);
  const shots = {};
  if (!todo.length) return shots;
  fs.mkdirSync(path.join(runDir, 'evidence/findings'), { recursive: true });
  const browser = await launch();
  try {
    for (const f of todo) {
      const width = f.viewports[0] ?? 1280;
      const ctx = await context(browser, { storageState, viewport: { width, height: 800 }, isMobile: width < 1000, colorScheme: f.dark ? 'dark' : 'light', reducedMotion: 'reduce' });
      try {
        const page = await ctx.newPage();
        await visit(page, new URL(f.pages[0], run.origin).href);
        for (const selector of f.selectors.filter((s) => !/^(html|body)$/.test(s))) {
          const r = await page.evaluate(mark, { selector, label: f.id }).catch(() => null);
          if (!r) continue;
          await page.waitForTimeout(150);
          const w = Math.min(width, Math.max(640, r.w + 120));
          const h = Math.min(800, Math.max(300, r.h + 140));
          const clip = { x: Math.max(0, Math.min(width - w, r.x + r.w / 2 - w / 2)), y: Math.max(0, Math.min(800 - h, r.y + r.h / 2 - h / 2)), width: w, height: h };
          const rel = `evidence/findings/${f.id}.jpg`;
          await page.screenshot({ path: path.join(runDir, rel), type: 'jpeg', quality: 85, clip, animations: 'disabled' });
          shots[f.key] = rel;
          break;
        }
      } catch (e) {
        log(`  no close-up for ${f.id}: ${e.message.split('\n')[0]}`);
      } finally { await ctx.close(); }
    }
  } finally { await browser.close(); }
  return shots;
}
