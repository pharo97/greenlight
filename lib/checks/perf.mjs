import fs from 'node:fs';
import path from 'node:path';
import { load } from '../deps.mjs';
import { pathOf, slug, isLocal } from '../util.mjs';

const LIMITS = {
  LCP: { good: 2500, poor: 4000 }, // ms until the main content shows
  CLS: { good: 0.1, poor: 0.25 }, // how much the page jumps
  TBT: { good: 200, poor: 600 }, // ms the page is frozen while loading
};
export const rate = (metric, v) => (v == null ? 'unknown' : v <= LIMITS[metric].good ? 'good' : v <= LIMITS[metric].poor ? 'needs work' : 'poor');
const secs = (ms) => `${(ms / 1000).toFixed(1)}s`;

export async function perf({ pages, runDir, runs = 1, maxPages = 2 }) {
  const { default: lighthouse } = await load('lighthouse');
  const { launch } = await load('chrome-launcher');
  const { chromium } = await load('playwright');
  const findings = [];
  const errors = [];
  const facts = { pages: [], runs, device: 'mid-range phone on a slow 4G connection (simulated)' };
  // Ubuntu and most containers refuse to start Chrome's sandbox. Playwright leaves it off for the other checks too.
  const chromeFlags = ['--headless=new', '--no-first-run', ...(process.platform === 'linux' ? ['--no-sandbox', '--disable-dev-shm-usage'] : [])];
  const targets = pages.slice(0, maxPages);
  fs.mkdirSync(path.join(runDir, 'evidence/performance'), { recursive: true });

  for (const url of targets) {
    const at = pathOf(url);
    try {
      const results = [];
      for (let i = 0; i < runs; i++) {
        const chrome = await launch({ chromePath: chromium.executablePath(), chromeFlags, logLevel: 'silent' });
        try {
          const r = await lighthouse(url, { port: chrome.port, output: 'html', logLevel: 'silent', onlyCategories: ['performance', 'best-practices', 'seo'] });
          if (r.lhr.runtimeError) throw new Error(r.lhr.runtimeError.message);
          if (r.lhr.categories.performance.score == null) throw new Error('Lighthouse returned no performance score');
          results.push(r);
        } finally { chrome.kill(); }
      }
      results.sort((a, b) => a.lhr.categories.performance.score - b.lhr.categories.performance.score);
      const { lhr, report } = results[Math.floor((results.length - 1) / 2)]; // median, lower one on a tie
      const file = `evidence/performance/${slug(at)}.html`;
      fs.writeFileSync(path.join(runDir, file), Array.isArray(report) ? report[0] : report);

      const v = (id) => lhr.audits[id]?.numericValue ?? null;
      const score = (id) => Math.round((lhr.categories[id]?.score ?? 0) * 100);
      const m = { LCP: v('largest-contentful-paint'), CLS: v('cumulative-layout-shift'), TBT: v('total-blocking-time'), FCP: v('first-contentful-paint'), bytes: v('total-byte-weight') };
      const saved = (a, k) => a.metricSavings?.[k] ?? 0;
      const advice = (k) => Object.values(lhr.audits).filter((a) => saved(a, k) > 0 && (a.score ?? 0) < 1)
        .sort((a, b) => saved(b, k) - saved(a, k)).slice(0, 3).map((a) => a.title);
      facts.pages.push({ page: at, performance: score('performance'), bestPractices: score('best-practices'), seo: score('seo'), metrics: m, report: file });

      const slow = (metric, rule, title, impact, value) => {
        const rating = rate(metric, m[metric]);
        if (rating !== 'poor' && rating !== 'needs work') return;
        const tips = advice(metric);
        findings.push({ area: 'performance', rule, severity: rating === 'poor' ? 'major' : 'minor', page: at, title, impact, expected: `${value(LIMITS[metric].good)} or less`,
          actual: `${value(m[metric])} on a ${facts.device}`, fix: tips.length ? `Start with: ${tips.join('; ')}.` : 'Open the full speed report for this page and work down the list.', reference: file });
      };
      slow('LCP', 'slow-main-content', 'The main content is slow to appear on phones', 'Visitors look at an unfinished page and may leave. Google also uses this number.', secs);
      slow('CLS', 'layout-jumps', 'The page jumps around while it loads', 'People lose their place or tap the wrong thing.', (x) => x.toFixed(2));
      slow('TBT', 'frozen-while-loading', 'The page freezes while it loads on phones', 'Taps and scrolling do nothing for a moment.', (x) => `${Math.round(x)}ms`);

      for (const ref of lhr.categories.seo?.auditRefs ?? []) {
        const a = lhr.audits[ref.id];
        if (!ref.weight || a.score !== 0 || ['document-title', 'image-alt', 'link-text'].includes(ref.id)) continue; // covered by accessibility
        const hidden = ref.id === 'is-crawlable';
        if (hidden && isLocal(new URL(url).hostname)) continue;
        findings.push({ area: 'seo', rule: `seo-${ref.id}`, severity: hidden ? 'major' : 'minor', page: at, title: hidden ? 'The site tells search engines not to list it' : a.title,
          impact: hidden ? 'People cannot find this page on Google. This is right for a test site and serious for a live one.' : undefined,
          actual: a.displayValue || a.title, fix: hidden ? 'If this is the live site, remove the noindex rule or the robots.txt block.' : a.description.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1') });
      }
    } catch (e) {
      errors.push(`${at}: ${e.message.split('\n')[0]}`);
    }
  }
  return { findings, facts, errors, done: facts.pages.length, expected: targets.length };
}
