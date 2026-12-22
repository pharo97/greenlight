/** Findings, verdict and comparison. Every report format reads its numbers from here. */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { readJson } from './util.mjs';

export const AREAS = ['functional', 'accessibility', 'performance', 'security', 'visual'];
const ALL_AREAS = [...AREAS, 'seo'];
export const SEVERITIES = ['critical', 'major', 'minor', 'trivial'];
const PREFIX = { functional: 'FUNC', accessibility: 'A11Y', performance: 'PERF', security: 'SEC', visual: 'VIS', seo: 'SEO' };
const SEV_ALIAS = { serious: 'major', high: 'major', blocker: 'critical', moderate: 'minor', medium: 'minor', low: 'trivial', info: 'trivial' };

const rank = (s) => SEVERITIES.indexOf(s);
const arr = (v) => (v == null ? [] : Array.isArray(v) ? v : [v]);

/** Turn a raw finding into a clean one, or throw with a message the author can act on. */
export function normalize(raw, source) {
  const where = `${source}: "${raw?.title ?? raw?.rule ?? 'untitled finding'}"`;
  if (!raw?.title) throw new Error(`${where} has no title`);
  const area = String(raw.area ?? '').toLowerCase();
  if (!ALL_AREAS.includes(area)) throw new Error(`${where} has area "${raw.area}". Use one of: ${ALL_AREAS.join(', ')}`);
  const s = String(raw.severity ?? '').toLowerCase();
  const severity = SEV_ALIAS[s] ?? s;
  if (!SEVERITIES.includes(severity)) throw new Error(`${where} has severity "${raw.severity}". Use one of: ${SEVERITIES.join(', ')}`);
  const pages = [...new Set([...arr(raw.pages), ...arr(raw.page)].map(String))];
  return {
    ...raw, area, severity, source,
    rule: String(raw.rule || raw.title).toLowerCase(),
    title: String(raw.title),
    pages: pages.length ? pages : ['/'],
    selectors: [...new Set([...arr(raw.selectors), ...arr(raw.selector)].map(String))],
    viewports: [...new Set([...arr(raw.viewports), ...arr(raw.viewport)].map(Number))],
    evidence: arr(raw.evidence).map(String),
    steps: arr(raw.steps).map(String),
  };
}

export const fingerprint = (f) => crypto.createHash('sha256').update(`${f.area}|${f.rule}`).digest('hex').slice(0, 12);

/** One root cause is one finding, however many pages or tools noticed it. */
export function merge(list) {
  const byKey = new Map();
  for (const f of list) {
    const key = fingerprint(f);
    const have = byKey.get(key);
    if (!have) { byKey.set(key, { ...f, key, count: f.count ?? 1 }); continue; }
    const union = (k) => [...new Set([...have[k], ...f[k]])];
    byKey.set(key, {
      ...f, ...have,
      severity: rank(f.severity) < rank(have.severity) ? f.severity : have.severity,
      pages: union('pages'), selectors: union('selectors').slice(0, 20), evidence: union('evidence'), viewports: union('viewports').sort((a, b) => a - b),
      source: [...new Set(`${have.source}, ${f.source}`.split(', '))].join(', '),
      count: have.count + (f.count ?? 1),
    });
  }
  return [...byKey.values()];
}

/** Read every findings file in a run, apply the verifier's rulings, give stable ids. */
export function collect(runDir, run) {
  const dir = path.join(runDir, 'findings');
  const raw = [];
  for (const file of fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort() : []) {
    const data = readJson(path.join(dir, file));
    const list = Array.isArray(data) ? data : data.findings;
    if (!Array.isArray(list)) throw new Error(`${file} must be a list, or an object with a "findings" list`);
    raw.push(...list.map((f) => normalize(f, path.basename(file, '.json'))));
  }
  const findings = merge(raw);

  run.ids ??= {};
  for (const f of [...findings].sort((a, b) => rank(a.severity) - rank(b.severity) || a.key.localeCompare(b.key))) {
    if (!run.ids[f.key]) {
      const n = Object.values(run.ids).filter((id) => id.startsWith(PREFIX[f.area])).length + 1;
      run.ids[f.key] = `${PREFIX[f.area]}-${String(n).padStart(3, '0')}`;
    }
    f.id = run.ids[f.key];
  }

  const rulings = readJson(path.join(runDir, 'verdicts.json'), {});
  const byId = new Map(findings.map((f) => [f.id, f]));
  const unknown = Object.keys(rulings).filter((id) => !byId.has(id));
  if (unknown.length) throw new Error(`verdicts.json names findings that do not exist: ${unknown.join(', ')}`);
  const ruledOut = [];
  for (const [id, r] of Object.entries(rulings)) {
    const f = byId.get(id);
    if (!['confirmed', 'rejected', 'adjusted', 'duplicate'].includes(r.status)) {
      throw new Error(`verdicts.json: ${id} has status "${r.status}". Use confirmed, rejected, adjusted or duplicate`);
    }
    f.verified = r.status;
    f.verifierNote = r.reason ?? '';
    if (r.status === 'adjusted') {
      if (!SEVERITIES.includes(r.severity)) throw new Error(`verdicts.json: ${id} is adjusted but has no valid severity`);
      f.originalSeverity = f.severity;
      f.severity = r.severity;
    }
    if (r.status === 'rejected') { ruledOut.push(f); byId.delete(id); }
  }
  // Duplicates go last so a ruling on the finding they point at has already landed.
  for (const [id, r] of Object.entries(rulings).filter(([, v]) => v.status === 'duplicate')) {
    const f = byId.get(id);
    const target = byId.get(r.of);
    if (!target || r.of === id) throw new Error(`verdicts.json: ${id} is a duplicate of "${r.of}", which is not an open finding`);
    target.pages = [...new Set([...target.pages, ...f.pages])];
    target.evidence = [...new Set([...target.evidence, ...f.evidence])];
    target.also = [...(target.also ?? []), f.id];
    byId.delete(id);
  }
  const open = [...byId.values()].sort((a, b) => rank(a.severity) - rank(b.severity) || b.pages.length - a.pages.length || a.id.localeCompare(b.id));
  return { findings: open, ruledOut };
}

export const count = (findings) =>
  Object.fromEntries(SEVERITIES.map((s) => [s, findings.filter((f) => f.severity === s).length]));

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const listAnd = (xs) => xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`;

/** Bad news never needs full coverage. Good news always does. */
export function decide(findings, coverage) {
  const c = count(findings);
  const missing = AREAS.filter((a) => !['ok', 'partial'].includes(coverage[a]?.status));
  const partial = AREAS.filter((a) => coverage[a]?.status === 'partial');
  const gap = missing.length ? ` Not tested: ${listAnd(missing)}.` : '';
  if (c.critical) return { call: 'NO-GO', level: 'stop', reason: `${plural(c.critical, 'critical problem')} must be fixed before launch.${gap}` };
  if (c.major > 3) return { call: 'NO-GO', level: 'stop', reason: `${c.major} major problems add up to too much risk for visitors.${gap}` };
  if (missing.length) return { call: 'INCOMPLETE', level: 'unknown', reason: `No call can be made yet, because part of the site was not tested: ${listAnd(missing)}.` };
  if (c.major) return { call: 'GO WITH CONDITIONS', level: 'caution', reason: `Nothing blocks launch, but ${plural(c.major, 'major problem')} should be fixed soon.` };
  if (partial.length) return { call: 'GO WITH CONDITIONS', level: 'caution', reason: `Nothing serious was found, but these checks only partly finished: ${listAnd(partial)}.` };
  if (c.minor > 10) return { call: 'GO WITH CONDITIONS', level: 'caution', reason: `Nothing serious was found, but ${c.minor} minor problems are worth a cleanup pass.` };
  return { call: 'GO', level: 'go', reason: 'All five areas were tested and nothing serious was found.' };
}

/** "Fixed" is only claimed for areas and pages that both runs covered. */
export function compare(before, after) {
  const now = new Map(after.findings.map((f) => [f.key, f]));
  const then = new Map(before.findings.map((f) => [f.key, f]));
  const pages = new Set(after.pages);
  const retested = (f) => (f.area === 'seo' || after.coverage[f.area]?.status === 'ok') && f.pages.every((p) => pages.has(p));
  const scanFound = (f) => !/explorer|reviewer/.test(f.source) || (after.reviewed ?? false);
  const dismissed = new Set((before.ruledOut ?? []).map((f) => f.key));
  const gone = before.findings.filter((f) => !now.has(f.key));
  const lite = (f) => ({ id: f.id, title: f.title, severity: f.severity, area: f.area });
  return {
    against: { at: before.at, verdict: before.verdict.call },
    fixed: gone.filter((f) => retested(f) && scanFound(f)).map(lite),
    notRetested: gone.filter((f) => !(retested(f) && scanFound(f))).map(lite),
    added: after.findings.filter((f) => !then.has(f.key) && !dismissed.has(f.key)).map(lite),
    dismissedBefore: after.findings.filter((f) => dismissed.has(f.key)).map(lite),
    remaining: after.findings.filter((f) => then.has(f.key)).map(lite),
  };
}
