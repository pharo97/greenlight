import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { serve } from './fixtures/site.mjs';
import { cli, json, tmp } from './helpers.mjs';

test('a bot wall stops the test instead of being graded', async (t) => {
  const site = await serve('wall');
  t.after(site.close);
  const r = await cli('audit', site.url, '--out', tmp());
  assert.equal(r.code, 3);
  assert.match(r.err, /bot check/);
});

test('a site that answers 200 to everything is not accused of leaking .env', async (t) => {
  const site = await serve('spa');
  t.after(site.close);
  const r = await cli('audit', site.url, '--out', tmp(), '--only', 'security,functional', '--no-pdf');
  const rules = json(path.join(r.dir, 'report.json')).findings.map((f) => f.rule);
  assert.ok(!rules.some((x) => x.startsWith('exposed-')), rules.join());
  assert.ok(rules.includes('soft-404'));
});

test('an unreachable site and wrong options give plain errors', async () => {
  const [down, area, none, creds, scheme] = await Promise.all([
    cli('audit', 'http://127.0.0.1:9', '--out', tmp()), cli('audit', 'https://a.test', '--only', 'vibes'), cli('audit'), cli('audit', 'https://me:pw@a.test'), cli('audit', 'file:///etc/passwd'),
  ]);
  assert.deepEqual([down.code, area.code, none.code, creds.code, scheme.code], [3, 2, 2, 2, 2]);
  assert.match(down.err, /Could not open/);
  assert.ok(![down, area, none].some((r) => /\n\s+at /.test(r.err)), 'no stack traces');
});

test('play: reads the page, blocks form posts, blocks leaving, and reports a failed step', async (t) => {
  const site = await serve('buggy');
  t.after(site.close);
  const run = await cli('audit', site.url, '--out', tmp(), '--only', 'security', '--no-pdf');
  const play = async (name, steps, ...args) => {
    const file = path.join(run.dir, `${name}.json`);
    fs.writeFileSync(file, JSON.stringify({ steps }));
    const r = await cli('play', run.dir, file, ...args);
    return r.code ? r : JSON.parse(r.out);
  };
  const steps = [{ do: 'fill', on: '[name=email]', text: 'qa@example.com' }, { do: 'click', on: 'text=Send' }];
  const [sum, sent, wrong, lost, away, typo] = await Promise.all([
    play('sum', [{ do: 'click', on: '#total' }, { do: 'look', on: '#out' }]),
    play('send', steps),
    play('wrong', [{ do: 'fill', on: '[name=email]', text: 'nope' }, { do: 'click', on: 'text=Send' }]),
    play('lost', [{ do: 'click', on: '#not-there' }]),
    play('away', [{ do: 'goto', url: 'https://example.com/' }]),
    play('typo', [{ do: 'clik' }]),
  ]);
  assert.deepEqual(sent.steps[1].invalidFields, undefined);
  assert.equal(wrong.steps[1].invalidFields[0].field, 'email');
  assert.match(sum.steps[1].view, /0\.30000000000000004/);
  assert.match(sent.stoppedWrites[0], /^POST .*\/send/);
  assert.ok(!sent.endedAt.startsWith('chrome-error'), 'a blocked form must not look like a crash');
  assert.ok(!site.hits.includes('POST /send'), 'the form reached the server');
  assert.equal(lost.ok, false);
  assert.ok(fs.existsSync(path.join(run.dir, lost.steps[0].screenshot)));
  assert.match(away.steps[0].error, /outside the site/);
  assert.equal(typo.code, 3);

  await play('send-allowed', steps, '--allow-submit');
  assert.ok(site.hits.includes('POST /send'));
});
