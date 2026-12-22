/**
 * Dependencies live in ~/.greenlight, not in the plugin folder, because Claude Code
 * replaces the plugin folder on every update. A local node_modules wins when present.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const HOME = process.env.GREENLIGHT_HOME || path.join(os.homedir(), '.greenlight');
export const VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;

const bases = () => [ROOT, HOME].filter((b) => fs.existsSync(path.join(b, 'node_modules')));

export class SetupError extends Error {}

export function resolveDep(name) {
  for (const base of bases()) {
    try {
      return createRequire(path.join(base, 'package.json')).resolve(name);
    } catch { /* not in this base: try the next one */ }
  }
  throw new SetupError(`Missing "${name}". Run: node "${path.join(ROOT, 'bin/greenlight.mjs')}" setup`);
}

export const load = async (name) => {
  const mod = await import(pathToFileURL(resolveDep(name)).href);
  return mod.default && name !== 'lighthouse' ? mod.default : mod;
};

export async function launch(options = {}) {
  const { chromium } = await load('playwright');
  if (!fs.existsSync(chromium.executablePath())) {
    throw new SetupError(`The test browser is not installed. Run: node "${path.join(ROOT, 'bin/greenlight.mjs')}" setup`);
  }
  return chromium.launch(options);
}

const run = (cmd, args, cwd) => {
  const r = spawnSync(cmd, args, { cwd, stdio: ['ignore', 'inherit', 'inherit'], shell: process.platform === 'win32' && cmd === 'npm' });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(`${cmd} ${args[0]} exited with code ${r.status}`);
};

const NODE_MIN = [22, 19];
export function nodeOk() {
  const [maj, min] = process.versions.node.split('.').map(Number);
  return maj > NODE_MIN[0] || (maj === NODE_MIN[0] && min >= NODE_MIN[1]);
}

export function setup() {
  if (!nodeOk()) throw new Error(`Node ${NODE_MIN.join('.')} or newer is needed. You have ${process.versions.node}.`);
  if (!fs.existsSync(path.join(ROOT, 'node_modules'))) {
    fs.mkdirSync(HOME, { recursive: true });
    for (const f of ['package.json', 'package-lock.json']) fs.copyFileSync(path.join(ROOT, f), path.join(HOME, f));
    run('npm', ['ci', '--omit=dev', '--no-audit', '--no-fund'], HOME);
  }
  run(process.execPath, [path.join(path.dirname(resolveDep('playwright')), 'cli.js'), 'install', 'chromium'], ROOT);
}

export async function doctor() {
  const checks = [['Node 22.19 or newer', nodeOk(), process.versions.node]];
  for (const d of ['playwright', 'axe-core', 'lighthouse', 'chrome-launcher']) {
    try { checks.push([d, true, resolveDep(d)]); } catch (e) { checks.push([d, false, e.message]); }
  }
  const lock = (b) => fs.readFileSync(path.join(b, 'package-lock.json'), 'utf8');
  if (bases()[0] === HOME) checks.push(['Dependencies match this version', lock(ROOT) === lock(HOME), HOME]);
  try {
    const b = await launch();
    checks.push(['Test browser starts', true, b.version()]);
    await b.close();
  } catch (e) { checks.push(['Test browser starts', false, e.message.split('\n')[0]]); }
  return checks;
}
