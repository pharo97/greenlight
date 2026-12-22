#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { doctor, setup, SetupError, VERSION } from '../lib/deps.mjs';
import { audit, CannotAudit, listRuns, siteDir } from '../lib/audit.mjs';
import { headline, writeReport } from '../lib/report.mjs';
import { play } from '../lib/play.mjs';
import { AREAS } from '../lib/model.mjs';
import { log, readJson } from '../lib/util.mjs';

const HELP = `greenlight ${VERSION}: test a website and get a clear GO or NO-GO

  greenlight setup                     Install what the tests need (once)
  greenlight doctor                    Check that everything is ready
  greenlight audit <url> [options]     Test a site and write the report
  greenlight report <run-folder>       Rebuild the report after findings change
  greenlight play <run-folder> <file>  Run a steps file in the browser
  greenlight latest <url>              Print the newest run folder for a site

Audit options
  --pages <n>            How many pages to test (default 5)
  --page <path>          Test this page. Repeat for more. Replaces automatic choice
  --only <areas>         ${AREAS.join(',')}
  --skip <areas>         Leave these out. Skipping one means no GO can be given
  --out <folder>         Where reports go (default ./greenlight-reports)
  --compare              Show what changed since the last run of this site
  --storage-state <file> Signed-in browser state saved by Playwright
  --perf-runs <n>        Measure speed n times and use the middle one (default 1)
  --perf-pages <n>       How many pages to measure for speed (default 2)
  --no-probe             Do not ask the site for /.env and /.git/HEAD
  --brand <name>         Put your name on the report
  --logo <file>          Put your logo on the report
  --no-pdf               Skip the PDF
  --fail-on <level>      Exit 1 on: critical, major, no-go, or incomplete (NO-GO or INCOMPLETE)

Play options
  --allow-submit         Let the steps really send forms. Off by default

Exit codes: 0 finished, 1 --fail-on matched, 2 wrong usage, 3 could not test
Only test sites you own or have permission to test.`;

class Usage extends Error {}
const int = (v, name, max) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1 || n > max) throw new Usage(`--${name} must be a whole number from 1 to ${max}`);
  return n;
};
const areaList = (v, name) => {
  if (v == null) return undefined;
  const list = v.split(',').map((s) => s.trim());
  const bad = list.find((a) => !AREAS.includes(a));
  if (bad !== undefined) throw new Usage(`--${name}: "${bad}" is not an area. Use: ${AREAS.join(', ')}`);
  return list;
};
const address = (s) => {
  if (!s) throw new Usage('Which site? Example: greenlight audit https://example.com');
  const local = /^(localhost|127\.|\[::1\])/.test(s);
  let u;
  try { u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(s) ? s : `${local ? 'http' : 'https'}://${s}`); } catch { throw new Usage(`"${s}" is not a web address`); }
  if (!/^https?:$/.test(u.protocol)) throw new Usage('Only http and https addresses can be tested');
  if (u.username || u.password) throw new Usage('Do not put a password in the address. Use --storage-state for signed-in pages');
  return u.href;
};
const runFolder = (s) => {
  if (!s || !fs.existsSync(path.join(s, 'run.json'))) throw new Usage(`${s ?? '(nothing)'} is not a Greenlight run folder`);
  return path.resolve(s);
};
const state = (f) => {
  if (f && !fs.existsSync(f)) throw new Usage(`${f} does not exist`);
  return f;
};

async function main(argv) {
  const { values: o, positionals: [cmd, a, b] } = parseArgs({
    args: argv, allowPositionals: true, allowNegative: true,
    options: {
      pages: { type: 'string', default: '5' }, page: { type: 'string', multiple: true }, only: { type: 'string' }, skip: { type: 'string' },
      out: { type: 'string', default: 'greenlight-reports' }, compare: { type: 'boolean' }, 'storage-state': { type: 'string' },
      'perf-runs': { type: 'string', default: '1' }, 'perf-pages': { type: 'string', default: '2' }, probe: { type: 'boolean', default: true }, pdf: { type: 'boolean', default: true },
      brand: { type: 'string' }, logo: { type: 'string' }, 'fail-on': { type: 'string' }, 'allow-submit': { type: 'boolean' }, help: { type: 'boolean', short: 'h' }, version: { type: 'boolean', short: 'v' },
    },
  });
  if (o.version) return console.log(VERSION);
  if (o.help || !cmd || cmd === 'help') return console.log(HELP);
  const storageState = state(o['storage-state']);

  if (cmd === 'setup') { setup(); log('Ready.'); return; }
  if (cmd === 'doctor') {
    const checks = await doctor();
    for (const [name, ok, note] of checks) console.log(`${ok ? 'ok  ' : 'FAIL'}  ${name}: ${note}`);
    return checks.every((c) => c[1]) ? 0 : 3;
  }
  if (cmd === 'latest') {
    const run = listRuns(siteDir(o.out, address(a))).at(-1);
    if (!run) throw new CannotAudit(`No earlier run of ${a} in ${o.out}`);
    return console.log(path.resolve(run));
  }
  if (cmd === 'audit') {
    const failOn = o['fail-on'];
    if (failOn && !['critical', 'major', 'no-go', 'incomplete'].includes(failOn)) throw new Usage('--fail-on must be critical, major, no-go or incomplete');
    if (o.logo && !fs.existsSync(o.logo)) throw new Usage(`${o.logo} does not exist`);
    const { runDir, previous } = await audit(address(a), {
      out: path.resolve(o.out), pages: int(o.pages, 'pages', 50), page: o.page, only: areaList(o.only, 'only'), skip: areaList(o.skip, 'skip'), storageState,
      probe: o.probe, perfRuns: int(o['perf-runs'], 'perf-runs', 9), perfPages: int(o['perf-pages'], 'perf-pages', 10), brand: o.brand, logo: o.logo && path.resolve(o.logo),
    });
    if (o.compare && !previous) log('No earlier run to compare with, so this one becomes the starting point.');
    const d = await writeReport(runDir, { compareDir: o.compare ? previous : undefined, pdf: o.pdf, storageState });
    console.log(headline(d));
    console.log(`Report: ${path.join(runDir, 'report.html')}`);
    const c = d.counts;
    const failed = { critical: c.critical, major: c.critical + c.major, 'no-go': d.verdict.call === 'NO-GO', incomplete: ['NO-GO', 'INCOMPLETE'].includes(d.verdict.call) }[failOn];
    return failed ? 1 : 0;
  }
  if (cmd === 'report') {
    const dir = runFolder(a);
    console.log(headline(await writeReport(dir, { pdf: o.pdf, storageState })));
    console.log(`Report: ${path.join(dir, 'report.html')}`);
    return;
  }
  if (cmd === 'play') {
    const dir = runFolder(a);
    if (!b || !fs.existsSync(b)) throw new Usage('Give a steps file: greenlight play <run-folder> <file.json>');
    const run = readJson(path.join(dir, 'run.json'));
    console.log(JSON.stringify(await play(readJson(b), { runDir: dir, name: path.basename(b, '.json'), origin: run.origin, storageState, allowSubmit: o['allow-submit'] }), null, 1));
    return;
  }
  throw new Usage(`Unknown command "${cmd}". Run greenlight --help`);
}

try {
  process.exitCode = (await main(process.argv.slice(2))) ?? 0;
} catch (e) {
  const usage = e instanceof Usage || String(e.code).startsWith('ERR_PARSE_ARGS');
  log(usage || e instanceof SetupError || e instanceof CannotAudit ? e.message : `Greenlight failed: ${e.stack}`);
  process.exitCode = usage ? 2 : 3;
}
