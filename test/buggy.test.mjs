import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { serve } from './fixtures/site.mjs';
import { cli, json, tmp } from './helpers.mjs';

test('finds the planted bugs, touches nothing risky, and writes a safe report', async (t) => {
  const site = await serve('buggy');
  t.after(site.close);
  const out = tmp();
  const r = await cli('audit', site.url, '--out', out, '--skip', 'performance', '--fail-on', 'critical');
  assert.equal(r.code, 1, r.err);
  const d = json(path.join(r.dir, 'report.json'));
  assert.equal(d.verdict.call, 'NO-GO');

  const rules = d.findings.map((f) => f.rule);
  for (const want of ['exposed-/.env', 'axe-color-contrast', 'axe-image-alt', 'axe-label', 'axe-html-has-lang', 'focus-not-visible', 'sideways-scroll', 'not-set-up-for-phones', 'request-500-/api/stock',
    'empty-href', 'anchor-#nothing', 'missing-headers', 'cookie-session_id']) assert.ok(rules.includes(want), `missed ${want}. Found: ${rules.join(', ')}`);
  assert.deepEqual(d.findings.find((f) => f.rule === 'sideways-scroll').viewports.slice(0, 2), [375, 768]);
  for (const start of ['broken-link-', 'broken-image-', 'js-referenceerror']) assert.ok(rules.some((x) => x.startsWith(start)), `missed ${start}`);
  assert.deepEqual(d.pages, ['/', '/about'], 'a dead page is a broken link, not a page to test');

  assert.ok(!site.hits.some((h) => /logout|POST/.test(h)), 'opened a sign-out link or sent a form');
  const files = fs.readdirSync(r.dir, { recursive: true }).filter((f) => /\.(json|md|html)$/.test(f));
  for (const f of files) assert.ok(!fs.readFileSync(path.join(r.dir, f), 'utf8').includes('planted-for-tests'), `${f} leaked the exposed secret`);

  const html = fs.readFileSync(path.join(r.dir, 'report.html'), 'utf8');
  assert.ok(!/<script|src="http|href="http[^"]*\.css/.test(html), 'the report must open offline and run no scripts');
  assert.ok(fs.existsSync(path.join(r.dir, 'evidence/findings', `${d.findings.find((f) => f.rule === 'axe-color-contrast').id}.jpg`)));
  assert.ok(fs.statSync(path.join(r.dir, 'report.pdf')).size > 20000);
  assert.equal(fs.readFileSync(path.join(out, '.gitignore'), 'utf8'), '*\n');

  // Agent findings contain text copied from the site. It must land as text.
  fs.writeFileSync(path.join(r.dir, 'findings/explorer.json'), JSON.stringify({ findings: [{ area: 'functional', rule: 'x', title: '<script>alert(1)</script> {{HOST}}', severity: 'major', page: '/', evidence: ['../../../../etc/passwd.png'] }] }));
  assert.equal((await cli('report', r.dir, '--no-pdf')).code, 0);
  const again = fs.readFileSync(path.join(r.dir, 'report.html'), 'utf8');
  assert.ok(again.includes('&lt;script&gt;alert(1)&lt;/script&gt; {{HOST}}') && !again.includes('<script>'));
});
