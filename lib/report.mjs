import fs from 'node:fs';
import path from 'node:path';
import { AREAS, SEVERITIES, collect, compare, count, decide } from './model.mjs';
import { launch } from './deps.mjs';
import { takeShots } from './shots.mjs';
import { rate } from './checks/perf.mjs';
import { readJson, within, writeJson } from './util.mjs';

class Raw { constructor(s) { this.s = s; } }
const raw = (s) => new Raw(s);
const escape = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const show = (v) => (v == null || v === false ? '' : v instanceof Raw ? v.s : Array.isArray(v) ? v.map(show).join('') : escape(v));
/** Everything placed in a template is escaped unless it came from another h`` call. */
const h = (parts, ...values) => raw(parts.reduce((out, p, i) => out + p + (i < values.length ? show(values[i]) : ''), ''));

const AREA_NAME = { functional: 'How it works', accessibility: 'Accessibility', performance: 'Speed', security: 'Security basics', visual: 'Layout', seo: 'Search engines' };
const cap = (s) => s[0].toUpperCase() + s.slice(1);
const MIME = { '.png': 'png', '.jpg': 'jpeg', '.jpeg': 'jpeg', '.webp': 'webp' };
const image = (dir, rel, alt) => {
  const file = within(dir, rel);
  const type = MIME[path.extname(file ?? '').toLowerCase()];
  if (!type || !fs.existsSync(file)) return null;
  return h`<img alt="${alt}" src="data:image/${type};base64,${fs.readFileSync(file).toString('base64')}">`;
};
const shotOf = (f) => f.evidence.find((e) => MIME[path.extname(e).toLowerCase()]);
const readSummary = (runDir) => {
  const s = readJson(path.join(runDir, 'summary.json'));
  if (s) for (const k of ['fix_first', 'good_news']) if (s[k] && !Array.isArray(s[k])) throw new Error(`summary.json: "${k}" must be a list`);
  return s;
};

function build(runDir, compareDir) {
  const run = readJson(path.join(runDir, 'run.json'));
  const { findings, ruledOut } = collect(runDir, run);
  const data = {
    tool: run.tool, url: run.url, origin: run.origin, at: run.at, pages: run.pages, signedIn: run.signedIn, brand: run.brand,
    reviewed: ['explorer', 'reviewer'].every((n) => fs.existsSync(path.join(runDir, 'findings', `${n}.json`))),
    verdict: decide(findings, run.coverage), counts: count(findings), coverage: run.coverage, facts: run.facts, findings, ruledOut, summary: readSummary(runDir),
  };
  if (compareDir) {
    const before = readJson(path.join(compareDir, 'report.json'));
    if (!before) throw new Error(`${compareDir} has no report.json to compare with`);
    if (before.origin !== data.origin) throw new Error(`Cannot compare ${data.origin} with ${before.origin}`);
    data.changes = compare(before, data);
  }
  return { run, data };
}

export async function writeReport(runDir, { compareDir, pdf = true, storageState } = {}) {
  const first = readJson(path.join(runDir, 'report.json'));
  const against = compareDir ?? (first?.compareDir ? path.resolve(runDir, first.compareDir) : undefined);
  const { run, data } = build(runDir, against);
  if (against) data.compareDir = path.relative(runDir, against);
  run.shots = { ...run.shots, ...await takeShots(runDir, run, data.findings.filter((f) => !run.shots?.[f.key]), storageState) };
  for (const f of data.findings) if (run.shots[f.key] && !shotOf(f)) f.evidence.push(run.shots[f.key]);
  writeJson(path.join(runDir, 'run.json'), run);
  writeJson(path.join(runDir, 'report.json'), data);
  fs.writeFileSync(path.join(runDir, 'report.md'), markdown(data));
  const htmlFile = path.join(runDir, 'report.html');
  fs.writeFileSync(htmlFile, page(runDir, run, data));
  if (pdf) {
    const browser = await launch();
    try {
      const p = await browser.newPage({ javaScriptEnabled: false });
      await p.goto(`file://${htmlFile}`, { waitUntil: 'load' });
      await p.pdf({ path: path.join(runDir, 'report.pdf'), format: 'A4', printBackground: true, displayHeaderFooter: true, headerTemplate: '<span></span>',
        margin: { top: '14mm', bottom: '16mm', left: '13mm', right: '13mm' },
        footerTemplate: `<div style="font:8px system-ui;color:#5b6675;width:100%;padding:0 13mm;display:flex;justify-content:space-between"><span>${escape(new URL(data.url).host)}</span><span><span class="pageNumber"></span> / <span class="totalPages"></span></span></div>` });
    } finally { await browser.close(); }
  }
  return data;
}

const host = (d) => new URL(d.url).host;
const dateOf = (iso) => new Date(iso).toLocaleDateString('en-CA', { year: 'numeric', month: 'long', day: 'numeric' });
const pagesText = (f) => {
  const names = f.pages.map((p) => (p === '/' ? 'home page' : p));
  return names.length > 4 ? `${names.slice(0, 4).join(', ')} and ${names.length - 4} more` : names.join(', ');
};
const LIMITS = (d) => [
  'Testing can show that problems exist. It cannot prove that none are left.',
  'Automatic checks catch only part of what the accessibility rules (WCAG 2.2 AA) ask for. A person using a screen reader should test before anyone claims the site conforms.',
  'Security covers what the site shows every visitor. It is not a penetration test.',
  d.facts.performance && `Speed was measured in a lab on a simulated ${d.facts.performance.device}. Real visitors will vary.`,
  !d.signedIn && 'Pages behind a sign-in were not tested.',
  d.reviewed && d.findings.some((f) => ['critical', 'major'].includes(f.severity) && !f.verified) && 'Some critical or major problems were not confirmed by a second check. The ones that were say so.',
  !d.reviewed && 'This report is from the automatic scan alone. Nobody has explored the site or double-checked these findings.',
].filter(Boolean);

function markdown(d) {
  const cell = (s) => String(s).replace(/[|\n]/g, ' ').replace(/</g, '&lt;');
  const L = [`# ${d.verdict.call}: ${host(d)}`, '', d.verdict.reason, '', `Tested ${dateOf(d.at)}. Pages: ${d.pages.map((p) => `\`${p}\``).join(', ')}.`, ''];
  if (d.summary) {
    L.push('## In plain English', '', d.summary.plain_english ?? '', '');
    if (d.summary.fix_first?.length) L.push('**Fix these first**', '', ...d.summary.fix_first.map((f, i) => `${i + 1}. **${f.title}** ${f.plain ?? ''}${f.effort ? ` _(${f.effort})_` : ''}`), '');
    if (d.summary.good_news?.length) L.push('**Already working well**', '', ...d.summary.good_news.map((g) => `- ${g}`), '');
  }
  if (d.changes) {
    const c = d.changes;
    L.push(`## Since the last test (${dateOf(c.against.at)}, ${c.against.verdict})`, '', `Fixed: ${c.fixed.length}. New: ${c.added.length}. Still open: ${c.remaining.length}.`, '',
      ...c.fixed.map((f) => `- Fixed: ${f.id} ${f.title}`), ...c.added.map((f) => `- New: ${f.id} ${f.title}`), ...c.notRetested.map((f) => `- Not tested again: ${f.id} ${f.title}`), '');
  }
  L.push('## All findings', '', '| ID | Severity | Area | Finding | Pages |', '|---|---|---|---|---|', ...d.findings.map((f) => `| ${f.id} | ${cap(f.severity)} | ${AREA_NAME[f.area]} | ${cell(f.title)} | ${cell(pagesText(f))} |`), '');
  for (const f of d.findings.filter((x) => x.severity !== 'trivial')) {
    L.push(`### ${f.id}: ${f.title}`, '', `**${cap(f.severity)}**, ${AREA_NAME[f.area]}, on ${pagesText(f)}${f.verified === 'confirmed' ? ', confirmed by a second check' : ''}`, '');
    if (f.impact) L.push(f.impact, '');
    if (f.steps.length) L.push(...f.steps.map((s, i) => `${i + 1}. ${s.replace(/^\d+\.\s*/, '')}`), '');
    if (f.expected) L.push(`- Expected: ${f.expected}`);
    if (f.actual) L.push(`- Actual: ${f.actual}`);
    if (f.selectors.length) L.push(`- Where: ${f.selectors.slice(0, 5).map((s) => `\`${s}\``).join(', ')}`);
    if (f.wcag?.length) L.push(`- WCAG: ${f.wcag.join(', ')}`);
    if (f.fix) L.push(`- Fix: ${f.fix}`);
    if (shotOf(f)) L.push('', `![${f.id}](${shotOf(f)})`);
    L.push('');
  }
  if (d.ruledOut.length) L.push('## Checked and ruled out', '', ...d.ruledOut.map((f) => `- ${f.id} ${f.title}: ${f.verifierNote}`), '');
  L.push('## Coverage', '', ...AREAS.map((a) => `- ${AREA_NAME[a]}: ${d.coverage[a].status}${d.coverage[a].errors.length ? ` (${d.coverage[a].errors.join('; ')})` : ''}`), '', '## Limits', '', ...LIMITS(d).map((x) => `- ${x}`), '');
  return L.join('\n');
}

const CSS = `
:root{--ink:#10233f;--soft:#51617a;--line:#d5dee9;--paper:#fff;--tint:#f3f7fc;--blue:#1c4fa0;--stop:#b4232a;--caution:#8f5600;--go:#0d6b43;--unknown:#51617a}
*{box-sizing:border-box}body{margin:0;color:var(--ink);background:var(--paper);font:16px/1.55 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;-webkit-print-color-adjust:exact;print-color-adjust:exact}
main{max-width:940px;margin:0 auto;padding:48px 28px 80px}h1,h2,h3{line-height:1.2;text-wrap:balance}h1{font-size:clamp(34px,6vw,54px);margin:0;letter-spacing:-.02em;overflow-wrap:anywhere}
h2{font-size:26px;margin:60px 0 14px;letter-spacing:-.01em}h3{font-size:18px;margin:0}p{margin:0 0 12px;max-width:70ch}a{color:var(--blue)}code{font:13px ui-monospace,Menlo,Consolas,monospace;overflow-wrap:anywhere}
.top{display:flex;justify-content:space-between;gap:20px;align-items:flex-start;color:var(--soft);font-size:14px;margin-bottom:28px}.top img{max-height:44px;max-width:200px}
.verdict{display:grid;grid-template-columns:auto 1fr;gap:26px;align-items:center;margin:32px 0;padding:26px 28px;border:2px solid var(--c);border-radius:10px;background:var(--tint)}
.verdict strong{display:block;color:var(--c);font-size:clamp(26px,5vw,38px);line-height:1.1;margin-bottom:6px}.verdict p{margin:0}
.stop{--c:var(--stop)}.caution{--c:var(--caution)}.go{--c:var(--go)}.unknown{--c:var(--unknown)}
.nums{display:grid;grid-template-columns:repeat(5,1fr);border-block:1px solid var(--line)}.nums div{padding:16px 14px 14px;border-left:1px solid var(--line)}.nums div:first-child{border:0;padding-left:0}
.nums b{display:block;font-size:24px;line-height:1.2;font-variant-numeric:tabular-nums}.nums span{font-size:13px;color:var(--soft);display:block}
.first{padding:0;margin:20px 0;list-style:none;counter-reset:n}.first li{counter-increment:n;display:grid;grid-template-columns:36px 1fr auto;gap:4px 12px;padding:14px 0;border-top:1px solid var(--line)}
.first li:before{content:counter(n);font-weight:700;font-size:20px;color:var(--blue)}.first p{margin:2px 0 0;grid-column:2}.first em{font-style:normal;font-size:13px;color:var(--soft)}
.f{border:1px solid var(--line);border-radius:10px;padding:20px 22px;margin:16px 0;break-inside:avoid}.f header{display:flex;justify-content:space-between;gap:16px;align-items:flex-start}.meta{color:var(--soft);font-size:14px;margin:4px 0 12px}
.sev{font-size:13px;font-weight:700;color:#fff;border-radius:4px;padding:3px 9px;white-space:nowrap}.critical{background:#8c1016}.major{background:#b84300}.minor{background:#5a6472}.trivial{background:#7b8492}
.f img{display:block;max-width:100%;max-height:420px;margin:14px 0;border:1px solid var(--line);border-radius:6px}.f dl{display:grid;grid-template-columns:84px 1fr;gap:6px 12px;margin:12px 0;font-size:15px}.f dt{color:var(--soft)}.f dd{margin:0;overflow-wrap:anywhere}.f ol{margin:8px 0;padding-left:22px;font-size:15px}
.fix{background:var(--tint);border-radius:6px;padding:10px 14px;margin:12px 0 0;font-size:15px;max-width:none}
.scroll{overflow-x:auto}table{border-collapse:collapse;width:100%;font-size:14px;margin:10px 0 20px}th,td{text-align:left;vertical-align:top;padding:9px 12px 9px 0;border-bottom:1px solid var(--line);overflow-wrap:anywhere}th{color:var(--soft);font-weight:600}tr{break-inside:avoid}td.n{white-space:nowrap;font-variant-numeric:tabular-nums}
.good{color:var(--go);font-weight:600}.bad{color:var(--stop);font-weight:600}.mid{color:var(--caution);font-weight:600}
.screens{display:flex;gap:14px;align-items:flex-start}.screens figure{margin:0;min-width:0}.screens img{width:100%;border:1px solid var(--line);border-radius:6px;display:block}figcaption{font-size:13px;color:var(--soft);margin-top:6px}
.quiet{color:var(--soft);font-size:14px}li{max-width:70ch}h2{break-after:avoid}
@media(max-width:680px){.nums{grid-template-columns:1fr 1fr}.nums div,.nums div:first-child{border:0;padding:12px 0}.verdict{grid-template-columns:1fr}.screens{flex-wrap:wrap}.screens figure{flex:1 1 40%!important}}
@media print{main{padding:0;max-width:none}h2{margin-top:34px}body{font-size:14px}}`;

const signal = (level) => {
  const lamp = (y, on, c) => h`<circle cx="26" cy="${y}" r="13" fill="${on ? c : '#dbe3ee'}"/>`;
  return h`<svg width="52" height="112" viewBox="0 0 52 112" aria-hidden="true"><rect x="1.5" y="1.5" width="49" height="109" rx="12" fill="#fff" stroke="#10233f" stroke-width="3"/>${lamp(22, level === 'stop', '#c8272f')}${lamp(56, level === 'caution', '#d98a00')}${lamp(90, level === 'go', '#128a57')}</svg>`;
};

const card = (dir, f) => {
  const pic = shotOf(f) && image(dir, shotOf(f), `Close-up of ${f.id}`);
  return h`<article class="f" id="${f.id}"><header><h3>${f.title}</h3><span class="sev ${f.severity}">${cap(f.severity)}</span></header>
<p class="meta">${f.id}, ${AREA_NAME[f.area]}, on ${pagesText(f)}${f.viewports.length ? `, at ${f.viewports.join(' and ')}px wide` : ''}${f.wcag?.length ? `, WCAG ${f.wcag.join(', ')}` : ''}${f.verified === 'confirmed' || f.verified === 'adjusted' ? '. Confirmed by a second check' : ''}</p>
${f.impact && h`<p>${f.impact}</p>`}${pic}
${f.steps.length > 0 && h`<ol>${f.steps.map((s) => h`<li>${s.replace(/^\d+\.\s*/, '')}</li>`)}</ol>`}
<dl>${f.expected && h`<dt>Expected</dt><dd>${f.expected}</dd>`}${f.actual && h`<dt>Actual</dt><dd>${f.actual}</dd>`}${f.selectors.length > 0 && h`<dt>Where</dt><dd>${f.selectors.slice(0, 3).map((s, i) => h`${i ? ', ' : ''}<code>${s}</code>`)}${f.selectors.length > 3 ? ` and ${f.selectors.length - 3} more` : ''}</dd>`}</dl>
${f.fix && h`<p class="fix"><b>Fix:</b> ${f.fix}</p>`}</article>`;
};

const tone = { good: 'good', 'needs work': 'mid', poor: 'bad', unknown: '' };

function page(dir, run, d) {
  const perf = d.facts.performance?.pages ?? [];
  const sec = d.facts.security;
  const big = d.findings.filter((f) => ['critical', 'major'].includes(f.severity));
  const small = d.findings.filter((f) => !['critical', 'major'].includes(f.severity));
  const inArea = (a) => (['ok', 'partial'].includes(d.coverage[a].status) ? d.findings.filter((f) => f.area === a).length : null);
  const found = (n) => (n == null ? 'Not tested' : n === 0 ? 'None' : String(n));
  const home = (d.facts.visual?.screenshots ?? []).filter((s) => s.page === d.pages[0]);
  const logo = run.logo && fs.existsSync(run.logo) ? image(path.dirname(path.resolve(run.logo)), path.basename(run.logo), d.brand ?? 'Logo') : null;
  const metric = (k, v, text) => h`<td class="n ${tone[rate(k, v)]}">${v == null ? 'Not measured' : text(v)}</td>`;
  const s = d.summary;
  const c = d.changes;
  const lines = (label, list) => list.length > 0 && h`<tr><th>${label}</th><td>${list.map((f) => h`${f.title} <span class="quiet">(${f.id}, ${f.severity})</span><br>`)}</td></tr>`;
  return `<!doctype html>${h`<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${d.verdict.call}: ${host(d)}</title><style>${raw(CSS)}</style></head><body><main>
<div class="top"><span>${logo ?? d.brand ?? 'Website test report'}</span><span>${dateOf(d.at)}</span></div>
<h1>${host(d)}</h1>
<section class="verdict ${d.verdict.level}">${signal(d.verdict.level)}<div><strong>${d.verdict.call}</strong><p>${d.verdict.reason}</p></div></section>
<p class="quiet">Problems found in each area</p><div class="nums">${AREAS.map((a) => h`<div><b>${found(inArea(a))}</b><span>${AREA_NAME[a]}</span></div>`)}</div>
${s && h`<h2>In plain English</h2><p>${s.plain_english}</p>${(s.fix_first ?? []).length > 0 && h`<h3>Fix these first</h3><ol class="first">${s.fix_first.map((f) => h`<li><h3>${f.title}</h3><em>${f.effort}</em><p>${f.plain}</p></li>`)}</ol>`}${(s.good_news ?? []).length > 0 && h`<h3>Already working well</h3><ul>${s.good_news.map((g) => h`<li>${g}</li>`)}</ul>`}`}
${c && h`<h2>Since the last test</h2><p>Last tested ${dateOf(c.against.at)}, when the call was ${c.against.verdict}. ${c.fixed.length} fixed, ${c.added.length} new, ${c.remaining.length} still open.</p><table>${lines('Fixed', c.fixed)}${lines('New', c.added)}${lines('Still open', c.remaining)}${lines('Not tested again', c.notRetested)}${lines('Ruled out last time, found again', c.dismissedBefore)}</table>`}
<h2>Critical and major problems</h2>${big.length ? big.map((f) => card(dir, f)) : h`<p>None found in what was tested.</p>`}
${small.length > 0 && h`<h2>Smaller problems</h2>${small.filter((f) => f.severity === 'minor').map((f) => card(dir, f))}${small.some((f) => f.severity === 'trivial') && h`<ul>${small.filter((f) => f.severity === 'trivial').map((f) => h`<li>${f.title} <span class="quiet">(${f.id}, ${pagesText(f)})</span></li>`)}</ul>`}`}
${home.length > 0 && h`<h2>How it looks on each screen</h2><div class="screens">${home.map((x) => h`<figure style="flex:${raw(String(x.width === 375 ? 1 : x.width === 768 ? 1.6 : 3.2))}">${image(dir, x.path, `${host(d)} on a ${x.name} screen`)}<figcaption>${cap(x.name)}, ${x.width}px</figcaption></figure>`)}</div>`}
${perf.length > 0 && h`<h2>Speed</h2><p>Measured on a ${d.facts.performance.device}.</p><div class="scroll"><table><tr><th>Page</th><th>Score of 100</th><th>Main content shows</th><th>Page jumps</th><th>Frozen for</th><th>Download</th></tr>${perf.map((p) => h`<tr><td>${p.page}</td><td class="n">${p.performance}</td>${metric('LCP', p.metrics.LCP, (v) => `${(v / 1000).toFixed(1)}s`)}${metric('CLS', p.metrics.CLS, (v) => v.toFixed(2))}${metric('TBT', p.metrics.TBT, (v) => `${Math.round(v)}ms`)}<td class="n">${p.metrics.bytes == null ? '' : `${(p.metrics.bytes / 1048576).toFixed(1)} MB`}</td></tr>`)}</table></div><p class="quiet">Good is 2.5s, 0.10 and 200ms or less. These are LCP, CLS and TBT.</p>`}
${sec && h`<h2>Security basics</h2><table>${sec.tls && h`<tr><th>Certificate</th><td>${sec.tls.trusted ? h`<span class="good">Valid</span>, ${sec.tls.daysLeft} days left, from ${sec.tls.issuer}` : h`<span class="bad">Not trusted</span>`}</td></tr>`}${sec.redirectsToHttps != null && h`<tr><th>Moves visitors to https</th><td>${sec.redirectsToHttps ? h`<span class="good">Yes</span>` : h`<span class="bad">No</span>`}</td></tr>`}${Object.entries(sec.headers).filter(([, v]) => v != null).map(([k, v]) => h`<tr><th>${k}</th><td>${v ? h`<span class="good">Sent</span>` : h`<span class="mid">Missing</span>`}</td></tr>`)}<tr><th>Private files exposed</th><td>${!sec.probed ? 'Not checked' : d.findings.some((f) => f.rule.startsWith('exposed-')) ? h`<span class="bad">Yes, see above</span>` : 'None found of the two checked (.env, .git)'}</td></tr>${sec.thirdParties.length > 0 && h`<tr><th>Scripts from other companies</th><td>${sec.thirdParties.join(', ')}</td></tr>`}</table>`}
<h2>What was tested</h2><p>Pages: ${d.pages.join(', ')}</p><table>${AREAS.map((a) => h`<tr><th>${AREA_NAME[a]}</th><td>${{ ok: 'Tested', partial: 'Partly tested', failed: 'Could not be tested', skipped: 'Skipped' }[d.coverage[a].status]}${d.coverage[a].pages ? `, ${d.coverage[a].pages} page${d.coverage[a].pages === 1 ? '' : 's'}` : ''}${d.coverage[a].errors.length > 0 && h`<br><span class="quiet">${d.coverage[a].errors.join('; ')}</span>`}</td></tr>`)}</table>
${d.ruledOut.length > 0 && h`<h3>Checked and ruled out</h3><ul>${d.ruledOut.map((f) => h`<li>${f.title}. <span class="quiet">${f.verifierNote}</span></li>`)}</ul>`}
<h3>Limits of this report</h3><ul>${LIMITS(d).map((x) => h`<li>${x}</li>`)}</ul>
</main></body></html>`.s}`;
}

export const headline = (d) => [
  '', `${d.verdict.call}  ${host(d)}`, d.verdict.reason, '',
  ...SEVERITIES.map((s) => `${String(d.counts[s]).padStart(4)} ${s}`), '',
  ...d.findings.filter((f) => f.severity !== 'trivial').slice(0, 25).map((f) => `${f.id.padEnd(9)}${f.severity.padEnd(9)} ${f.title.slice(0, 90)}  [${pagesText(f)}]`),
  ...(d.changes ? ['', `Since last test: ${d.changes.fixed.length} fixed, ${d.changes.added.length} new, ${d.changes.remaining.length} still open`] : []), '',
].join('\n');
