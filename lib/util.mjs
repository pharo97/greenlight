import fs from 'node:fs';
import path from 'node:path';

export const UA = 'GreenlightQA/1.0 (+https://github.com/pharo97/greenlight)';

export const readJson = (file, fallback = null) => {
  if (!fs.existsSync(file)) return fallback;
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    throw new Error(`${file} is not valid JSON: ${e.message}`);
  }
};

export const writeJson = (file, data) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n');
};

export const slug = (s) =>
  String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'home';

export const isLocal = (host) =>
  /^(localhost|127\.\d+\.\d+\.\d+|\[?::1\]?|.*\.(localhost|test|local))$/i.test(host);

/** Path + query, which is how pages are named in findings. */
export const pathOf = (url) => {
  const u = new URL(url);
  return u.pathname + u.search;
};

export async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

export const request = (url, { timeout = 15000, ...opts } = {}) =>
  fetch(url, { ...opts, headers: { 'user-agent': UA, ...opts.headers }, signal: AbortSignal.timeout(timeout) });

/** Resolve `rel` inside `root`, or return null if it points anywhere else. */
export const within = (root, rel) => {
  if (typeof rel !== 'string' || !rel) return null;
  const abs = path.resolve(root, rel);
  return abs.startsWith(path.resolve(root) + path.sep) ? abs : null;
};

export const log = (msg) => process.stderr.write(`${msg}\n`);
