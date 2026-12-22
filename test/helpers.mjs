import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const BIN = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../bin/greenlight.mjs');
export const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'greenlight-'));
export const json = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
export const cli = (...args) => new Promise((resolve) => {
  const p = spawn(process.execPath, [BIN, ...args]);
  let out = '', err = '';
  p.stdout.on('data', (d) => { out += d; });
  p.stderr.on('data', (d) => { err += d; });
  p.on('close', (code) => resolve({ code, out, err, dir: /Report: (.*)\/report\.html/.exec(out)?.[1] }));
});
