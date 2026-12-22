import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AREAS, collect, compare, decide, fingerprint, merge, normalize } from '../lib/model.mjs';
import { choosePages, isRisky } from '../lib/browser.mjs';
import { within } from '../lib/util.mjs';

const cover = (over = {}) => ({ ...Object.fromEntries(AREAS.map((a) => [a, { status: 'ok' }])), ...over });
const f = (severity, rule = severity, extra = {}) => normalize({ area: 'functional', rule, title: rule, severity, page: '/', ...extra }, 'scan');
const many = (n, sev) => Array.from({ length: n }, (_, i) => f(sev, `${sev}${i}`));

test('verdict follows the severity rules', () => {
  assert.equal(decide([], cover()).call, 'GO');
  assert.equal(decide(many(10, 'minor'), cover()).call, 'GO');
  assert.equal(decide(many(11, 'minor'), cover()).call, 'GO WITH CONDITIONS');
  assert.equal(decide(many(3, 'major'), cover()).call, 'GO WITH CONDITIONS');
  assert.equal(decide(many(4, 'major'), cover()).call, 'NO-GO');
  assert.equal(decide(many(1, 'critical'), cover()).call, 'NO-GO');
});

test('an untested area can never lead to a GO, but a critical problem still means NO-GO', () => {
  assert.equal(decide([], {}).call, 'INCOMPLETE');
  for (const status of ['failed', 'skipped']) assert.equal(decide([], cover({ performance: { status } })).call, 'INCOMPLETE');
  assert.equal(decide([], cover({ visual: { status: 'partial' } })).call, 'GO WITH CONDITIONS');
  assert.equal(decide(many(1, 'critical'), cover({ visual: { status: 'failed' } })).call, 'NO-GO');
});

test('the same root cause on two pages is one finding with the worst severity', () => {
  const [one, ...rest] = merge([f('minor', 'x', { page: '/a' }), f('major', 'x', { page: '/b' })]);
  assert.equal(rest.length, 0);
  assert.deepEqual([one.pages, one.severity], [['/a', '/b'], 'major']);
});

test('bad findings are refused with a useful message', () => {
  assert.throws(() => normalize({ area: 'functional', severity: 'major' }, 's'), /no title/);
  assert.throws(() => normalize({ area: 'vibes', severity: 'major', title: 't' }, 's'), /area "vibes"/);
  assert.throws(() => normalize({ area: 'visual', severity: 'awful', title: 't' }, 's'), /severity "awful"/);
});

const runWith = (findings, verdicts) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'greenlight-'));
  fs.mkdirSync(path.join(dir, 'findings'));
  fs.writeFileSync(path.join(dir, 'findings/scan.json'), JSON.stringify(findings));
  if (verdicts) fs.writeFileSync(path.join(dir, 'verdicts.json'), JSON.stringify(verdicts));
  return dir;
};
const two = [{ area: 'functional', rule: 'a', title: 'A', severity: 'critical', page: '/' }, { area: 'functional', rule: 'b', title: 'B', severity: 'major', page: '/b' }];

test('verifier rulings: rejected leaves the report, adjusted changes severity, duplicate folds in', () => {
  let r = collect(runWith(two, { 'FUNC-001': { status: 'rejected', reason: 'works' } }), {});
  assert.deepEqual([r.findings.map((x) => x.id), r.ruledOut.map((x) => x.id)], [['FUNC-002'], ['FUNC-001']]);
  r = collect(runWith(two, { 'FUNC-001': { status: 'adjusted', severity: 'minor' } }), {});
  assert.equal(r.findings.find((x) => x.id === 'FUNC-001').severity, 'minor');
  r = collect(runWith(two, { 'FUNC-002': { status: 'duplicate', of: 'FUNC-001' } }), {});
  assert.deepEqual([r.findings.length, r.findings[0].pages], [1, ['/', '/b']]);
});

test('rulings that name nothing, or make no sense, are errors rather than silence', () => {
  assert.throws(() => collect(runWith(two, { 'FUNC-999': { status: 'rejected' } }), {}), /do not exist/);
  assert.throws(() => collect(runWith(two, { 'FUNC-001': { status: 'meh' } }), {}), /status "meh"/);
  assert.throws(() => collect(runWith(two, { 'FUNC-001': { status: 'duplicate', of: 'FUNC-001' } }), {}), /not an open finding/);
});

test('ids stay the same when a report is rebuilt or a site is tested again', () => {
  const run = {};
  collect(runWith([two[1]]), run);
  const again = collect(runWith(two), run).findings;
  assert.equal(again.find((x) => x.rule === 'b').id, 'FUNC-001');
  assert.equal(again.find((x) => x.rule === 'a').id, 'FUNC-002');
});

test('"fixed" is claimed only for what was tested again', () => {
  const full = (list) => list.map((x) => ({ ...x, key: fingerprint(x), id: x.rule }));
  const before = { at: '', verdict: { call: 'NO-GO' }, findings: full([f('major', 'gone'), f('major', 'elsewhere', { page: '/x' }), f('minor', 'stays'), { ...f('major', 'by-hand'), source: 'explorer' }]) };
  const c = compare(before, { findings: full([f('minor', 'stays'), f('minor', 'fresh')]), pages: ['/'], coverage: cover(), reviewed: false });
  assert.deepEqual(c.fixed.map((x) => x.id), ['gone']);
  assert.deepEqual(c.notRetested.map((x) => x.id), ['elsewhere', 'by-hand']);
  assert.deepEqual([c.added.map((x) => x.id), c.remaining.map((x) => x.id)], [['fresh'], ['stays']]);
});

test('page choice prefers navigation and variety, and avoids risky or off-site links', () => {
  const l = (href, nav = false) => ({ href, nav });
  const got = choosePages('https://a.test/', [l('https://a.test/blog/1'), l('https://a.test/blog/2'), l('https://a.test/pricing', true), l('https://a.test/logout', true), l('https://b.test/'), l('https://a.test/x.pdf'), l('https://a.test/#top')]);
  assert.deepEqual(got, ['https://a.test/', 'https://a.test/pricing', 'https://a.test/blog/1', 'https://a.test/blog/2']);
  assert.ok(isRisky('https://a.test/account?action=delete'));
});

test('evidence paths cannot leave the run folder', () => {
  assert.equal(within('/run', '../secret.png'), null);
  assert.equal(within('/run', '/etc/passwd'), null);
  assert.equal(within('/run', 'evidence/a.png'), path.resolve('/run/evidence/a.png'));
});
