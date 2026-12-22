import fs from 'node:fs';
import { resolveDep } from '../deps.mjs';
import { context, visit, scrollThrough } from '../browser.mjs';
import { pathOf } from '../util.mjs';

const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'];
const SEVERITY = { critical: 'major', serious: 'major', moderate: 'minor', minor: 'trivial' };
const PLAIN = {
  'color-contrast': 'Text is too faint to read for people with low vision, or for anyone in bright sun.',
  'image-alt': 'People who use a screen reader are not told what the image shows.',
  'button-name': 'A screen reader announces only "button", so people cannot tell what it does.',
  'link-name': 'A screen reader announces only "link", so people cannot tell where it goes.',
  label: 'People who use a screen reader cannot tell what to type in the field.',
  'select-name': 'People who use a screen reader cannot tell what the menu is for.',
  'html-has-lang': 'Screen readers may read the page in the wrong accent or language.',
  'document-title': 'The browser tab and screen readers have no name for the page.',
  'target-size': 'Small, crowded buttons are hard to tap on a phone or with a tremor.',
  'meta-viewport': 'People cannot zoom in to read.',
};
const TITLES = {
  'color-contrast': 'Some text is too faint against its background', 'image-alt': 'Some images have no description', 'button-name': 'Some buttons have no name',
  'link-name': 'Some links have no name', label: 'Some form fields have no label', 'html-has-lang': 'The page does not say what language it is in',
  'target-size': 'Some buttons or links are too small to tap', 'heading-order': 'Headings skip a level', region: 'Some content sits outside the page landmarks',
  'landmark-one-main': 'The page does not mark its main content', 'page-has-heading-one': 'The page has no main heading', 'document-title': 'The page has no title',
};
const criteria = (tags) => tags.map((t) => /^wcag(\d)(\d)(\d{1,2})$/.exec(t)).filter(Boolean).map((m) => `${m[1]}.${m[2]}.${m[3]}`);

/** Tab through the page like someone without a mouse. */
async function keyboard(page) {
  const seen = [];
  const hidden = [];
  let stuck = 0;
  await page.evaluate(() => { document.activeElement?.blur(); scrollTo(0, 0); });
  const total = await page.evaluate(() => [...document.querySelectorAll('a[href],button,input,select,textarea,[tabindex]')]
    .filter((e) => e.tabIndex >= 0 && !e.disabled && window.__greenlight.visible(e)).length);
  for (let i = 0; i < Math.min(total + 2, 30); i++) {
    await page.keyboard.press('Tab');
    const el = (await page.evaluateHandle(() => document.activeElement)).asElement();
    const info = await el?.evaluate((e) => (e === document.body || e.localName === 'iframe' ? null
      : { selector: window.__greenlight.selector(e), text: (e.innerText || e.getAttribute('aria-label') || e.name || e.localName).trim().slice(0, 40) }));
    if (!info) continue;
    stuck = seen.at(-1) === info.selector ? stuck + 1 : 0;
    if (stuck >= 2) return { total, reached: new Set(seen).size, trap: info, hidden };
    if (seen.includes(info.selector)) { seen.push(info.selector); continue; }
    seen.push(info.selector);
    if (seen.length > 15) continue;
    const box = await el.boundingBox();
    const view = page.viewportSize();
    if (!box || box.width < 1 || box.y < 0 || box.y + box.height > view.height || box.x < 0) continue;
    const pad = 8;
    const x = Math.max(0, box.x - pad), y = Math.max(0, box.y - pad);
    const clip = { x, y, width: Math.min(view.width - x, box.width + pad * 2), height: Math.min(view.height - y, box.height + pad * 2) };
    const shot = () => page.screenshot({ clip, animations: 'disabled', caret: 'hide' });
    await page.waitForTimeout(60);
    const on = await shot();
    await el.evaluate((e) => e.blur());
    await page.waitForTimeout(60);
    const off = await shot();
    await el.evaluate((e) => e.focus({ preventScroll: true }));
    if (on.equals(off)) hidden.push(info); // not one pixel changed
  }
  return { total, reached: new Set(seen).size, trap: null, hidden };
}

export async function a11y({ browser, pages, storageState }) {
  const axe = fs.readFileSync(resolveDep('axe-core'), 'utf8');
  const findings = [];
  const errors = [];
  const facts = { pages: [], darkMode: false };
  // bypassCSP lets the checker load on sites that (rightly) block outside scripts.
  const ctx = await context(browser, { storageState, bypassCSP: true, reducedMotion: 'reduce' });
  const runAxe = (page, options) => page.evaluate((o) => window.axe.run(document, o), options);

  const report = (violations, at, extra = {}) => {
    for (const v of violations) {
      const best = !v.tags.some((t) => t.startsWith('wcag'));
      const severity = best && SEVERITY[v.impact] === 'major' ? 'minor' : SEVERITY[v.impact] ?? 'minor';
      findings.push({
        area: 'accessibility', rule: `axe-${v.id}${extra.suffix ?? ''}`, severity, page: at, title: `${TITLES[v.id] ?? v.help}${extra.titleSuffix ?? ''}`,
        impact: PLAIN[v.id], wcag: criteria(v.tags), count: v.nodes.length,
        selectors: v.nodes.filter((n) => n.target.length === 1 && typeof n.target[0] === 'string').map((n) => n.target[0]).slice(0, 10),
        actual: (v.nodes[0]?.failureSummary ?? '').split('\n').slice(1, 3).join(' ').trim() || v.description,
        fix: `${v.description}.`, reference: v.helpUrl.split('?')[0], snippet: v.nodes[0]?.html?.slice(0, 200), dark: extra.dark,
      });
    }
  };

  for (const [i, url] of pages.entries()) {
    const at = pathOf(url);
    const page = await ctx.newPage();
    try {
      await visit(page, url);
      await scrollThrough(page);
      await page.addScriptTag({ content: axe });
      const result = await runAxe(page, { runOnly: TAGS, resultTypes: ['violations', 'incomplete'] });
      report(result.violations, at);
      const fact = { page: at, violations: result.violations.length, needsReview: result.incomplete.map((r) => ({ rule: r.id, help: r.help, count: r.nodes.length })) };

      const colors = () => page.evaluate(() => [document.body, document.documentElement].map((e) => getComputedStyle(e).backgroundColor + getComputedStyle(e).color).join());
      const light = await colors();
      await page.emulateMedia({ colorScheme: 'dark' });
      await page.waitForTimeout(300);
      if (await colors() !== light) {
        facts.darkMode = true;
        const lightIds = new Set(result.violations.filter((v) => v.id === 'color-contrast').flatMap((v) => v.nodes.map((n) => String(n.target))));
        const dark = await runAxe(page, { runOnly: { type: 'rule', values: ['color-contrast'] } });
        const only = dark.violations.map((v) => ({ ...v, nodes: v.nodes.filter((n) => !lightIds.has(String(n.target))) })).filter((v) => v.nodes.length);
        report(only, at, { suffix: '-dark', titleSuffix: ' (dark mode)', dark: true });
      }
      await page.emulateMedia({ colorScheme: 'light' });

      if (i < 3) {
        const kb = await keyboard(page);
        fact.keyboard = { interactive: kb.total, reached: kb.reached };
        if (kb.trap) {
          findings.push({ area: 'accessibility', rule: 'keyboard-trap', severity: 'major', page: at, title: 'Keyboard users get stuck', wcag: ['2.1.2'], selector: kb.trap.selector,
            impact: 'People who cannot use a mouse cannot get past this point.', steps: [`Open ${url}`, `Press Tab until you reach "${kb.trap.text}"`, 'Press Tab again'],
            expected: 'Focus moves to the next item', actual: 'Focus stays where it is', fix: 'Let Tab leave the element, and offer Escape to close it.' });
        }
        if (kb.hidden.length) {
          findings.push({ area: 'accessibility', rule: 'focus-not-visible', severity: 'major', page: at, title: 'Some items do not show when they are selected with a keyboard', wcag: ['2.4.7'],
            selectors: kb.hidden.map((h) => h.selector), count: kb.hidden.length, impact: 'People who use a keyboard instead of a mouse lose their place.',
            steps: [`Open ${url}`, 'Press Tab repeatedly and watch the screen'], expected: 'The selected item is clearly outlined',
            actual: `Nothing changes on screen for: ${kb.hidden.slice(0, 5).map((h) => `"${h.text}"`).join(', ')}`, fix: 'Add a clear :focus-visible style, for example outline: 2px solid.' });
        }
      }
      facts.pages.push(fact);
    } catch (e) {
      errors.push(`${at}: ${e.message.split('\n')[0]}`);
    }
    await page.close();
  }
  await ctx.close();
  return { findings, facts, errors, done: facts.pages.length };
}
