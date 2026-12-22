import path from 'node:path';
import fs from 'node:fs';
import { context, visit, scrollThrough } from '../browser.mjs';
import { mapLimit, pathOf, slug } from '../util.mjs';

export const VIEWPORTS = [
  { name: 'phone', width: 375, height: 812 },
  { name: 'tablet', width: 768, height: 1024 },
  { name: 'laptop', width: 1280, height: 800 },
  { name: 'desktop', width: 1920, height: 1080 },
];
const FULL = new Set([375, 1280]); // whole-page shots for the reviewer
const MAX_HEIGHT = 6000;

const layout = () => {
  const width = document.documentElement.clientWidth;
  const clipped = (el) => { for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) if (getComputedStyle(p).overflowX !== 'visible') return true; return false; };
  const scrolls = document.documentElement.scrollWidth > width + 1
    && !['hidden', 'clip'].includes(getComputedStyle(document.documentElement).overflowX) && !['hidden', 'clip'].includes(getComputedStyle(document.body).overflowX);
  const wide = !scrolls ? [] : [...document.body.querySelectorAll('*')]
    .filter((el) => window.__greenlight.visible(el) && el.getBoundingClientRect().right > width + 1 && !clipped(el))
    .filter((el, _, all) => !all.some((o) => o !== el && el.contains(o)))
    .slice(0, 5).map((el) => ({ selector: window.__greenlight.selector(el), right: Math.round(el.getBoundingClientRect().right) }));
  return { scrolls, scrollWidth: document.documentElement.scrollWidth, width, wide };
};

const brokenImages = async () => {
  const out = [];
  for (const img of document.images) {
    if (!img.currentSrc && !img.getAttribute('src')) continue;
    if (!window.__greenlight.visible(img) || (img.complete && img.naturalWidth > 0)) continue;
    const failed = await Promise.race([img.decode().then(() => false, () => true), new Promise((r) => setTimeout(() => r(null), 3000))]);
    if (failed) out.push({ src: img.currentSrc || img.src, selector: window.__greenlight.selector(img) });
  }
  return out;
};

export async function visual({ browser, pages, storageState, runDir }) {
  const findings = [];
  const errors = [];
  const facts = { screenshots: [] };
  const done = new Set();
  fs.mkdirSync(path.join(runDir, 'evidence/visual'), { recursive: true });

  await mapLimit(VIEWPORTS, 2, async ({ width, height, name }) => {
    const ctx = await context(browser, { storageState, viewport: { width, height }, isMobile: width < 1000, hasTouch: width < 1000, reducedMotion: 'reduce' });
    for (const url of pages) {
      const at = pathOf(url);
      const page = await ctx.newPage();
      try {
        await visit(page, url);
        await scrollThrough(page);
        const base = `evidence/visual/${slug(at)}-${width}`;
        await page.screenshot({ path: path.join(runDir, `${base}.jpg`), type: 'jpeg', quality: 80, animations: 'disabled' });
        const shot = { page: at, width, name, path: `${base}.jpg` };
        if (FULL.has(width)) {
          const h = Math.min(MAX_HEIGHT, await page.evaluate(() => document.documentElement.scrollHeight));
          await page.screenshot({ path: path.join(runDir, `${base}-full.jpg`), type: 'jpeg', quality: 70, fullPage: true, animations: 'disabled', clip: { x: 0, y: 0, width, height: h } });
          shot.full = `${base}-full.jpg`;
        }
        facts.screenshots.push(shot);

        if (width === 375 && !await page.evaluate(() => /width/.test(document.querySelector('meta[name=viewport]')?.content ?? ''))) {
          findings.push({ area: 'visual', rule: 'not-set-up-for-phones', severity: 'major', page: at, viewport: width, title: 'The page is not set up for phones',
            expected: 'Text and buttons are a readable size on a phone', actual: 'Phones show a shrunken desktop page, because the viewport tag is missing',
            impact: 'Visitors have to pinch and zoom to read anything.', fix: 'Add <meta name="viewport" content="width=device-width, initial-scale=1"> to the page head.', evidence: [shot.path] });
        }
        const l = await page.evaluate(layout);
        if (l.scrolls) {
          findings.push({ area: 'visual', rule: 'sideways-scroll', severity: width < 1000 ? 'major' : 'minor', page: at, viewport: width, wcag: ['1.4.10'],
            title: 'The page slides sideways because something is too wide', selectors: l.wide.map((w) => w.selector),
            expected: `Everything fits the ${name} screen (${l.width}px)`, actual: `The page is ${l.scrollWidth}px wide on a ${l.width}px screen`,
            impact: 'Visitors see cut-off content and the page wobbles as they scroll.', steps: [`Open ${url} on a screen ${width}px wide`, 'Swipe left'],
            fix: 'Let the wide element shrink (max-width: 100%) or wrap.', evidence: l.wide.length ? [] : [shot.path] });
        }
        if (width === 1280) {
          for (const img of await page.evaluate(brokenImages)) {
            findings.push({ area: 'visual', rule: `broken-image-${img.src.slice(0, 200)}`, severity: 'minor', page: at, viewport: width, selector: img.selector,
              title: 'An image does not load', expected: 'The image shows', actual: `${img.src.slice(0, 200)} failed to load`, fix: 'Correct the image address or upload the missing file.' });
          }
        }
        done.add(at);
      } catch (e) {
        errors.push(`${at} at ${width}px: ${e.message.split('\n')[0]}`);
      }
      await page.close();
    }
    await ctx.close();
  });
  // Smallest screen first: when findings merge, the phone's details are the ones that stay.
  facts.screenshots.sort((a, b) => a.width - b.width);
  findings.sort((a, b) => a.viewport - b.viewport);
  return { findings, facts, errors, done: done.size };
}
