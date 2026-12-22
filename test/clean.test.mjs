import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { serve } from './fixtures/site.mjs';
import { cli, json, tmp } from './helpers.mjs';

test('a good site gets a GO with no false alarms, and a second run compares cleanly', async (t) => {
  const site = await serve('clean');
  t.after(site.close);
  const out = tmp();
  const r = await cli('audit', site.url, '--out', out, '--no-pdf', '--perf-pages', '1', '--fail-on', 'incomplete');
  const d = json(path.join(r.dir, 'report.json'));
  assert.deepEqual(d.findings.map((f) => `${f.id} ${f.title}`), []);
  assert.equal(d.verdict.call, 'GO', JSON.stringify(d.coverage));
  assert.equal(r.code, 0);
  const second = await cli('audit', site.url, '--out', out, '--no-pdf', '--compare', '--only', 'security');
  assert.equal(json(path.join(second.dir, 'report.json')).verdict.call, 'INCOMPLETE');
  assert.match(second.out, /0 fixed, 0 new, 0 still open/);
});
