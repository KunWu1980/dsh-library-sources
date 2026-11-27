#!/usr/bin/env node
/**
 * Weekly availability probe for every source in sources/*.json.
 * Dependency-free (Node >= 18 built-in fetch). Writes status.json.
 *
 * Usage: node scripts/probe.mjs [--timeout 20000] [--only <id>]
 */
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const ROOT = dirname(fileURLToPath(import.meta.url)).replace(/[\\/]scripts$/, '');
const SOURCES_DIR = join(ROOT, 'sources');
const STATUS_FILE = join(ROOT, 'status.json');
const HISTORY_FILE = join(ROOT, 'probe-history.json');
const HISTORY_CAP = 10; // keep the last N weekly results per source
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36 dsh-library-sources-probe/1.0';

const argv = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
};
const TIMEOUT = Number(arg('timeout', '20000'));
const ONLY = arg('only', null);

async function probeOne(source) {
  const p = source.probe || {};
  if (!p.url) return { ok: false, error: 'no probe.url defined' };
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT);
  try {
    const init = {
      method: p.method || 'GET',
      headers: { 'User-Agent': UA, Accept: '*/*', ...(p.headers || {}) },
      signal: controller.signal,
    };
    if (init.method === 'POST') {
      init.headers['Content-Type'] =
        typeof p.body === 'object' ? 'application/json' : 'application/x-www-form-urlencoded';
      init.body = typeof p.body === 'object' ? JSON.stringify(p.body) : (p.body || '');
    }
    const res = await fetch(p.url, init);
    const text = await res.text().catch(() => '');
    const expect = p.expectStatus || 200;
    const ok = res.status === expect && (!p.expectBody || text.includes(p.expectBody));
    return {
      ok,
      httpStatus: res.status,
      latencyMs: Date.now() - started,
      bytes: text.length,
      contentType: res.headers.get('content-type') || '',
      ...(ok ? {} : { error: `unexpected status ${res.status} (expected ${expect})` }),
    };
  } catch (e) {
    const msg = String((e && e.message) || e);
    const timedOut = (e && e.name === 'AbortError') || /timed? ?out|abort/i.test(msg);
    if (timedOut) {
      // The source is slow/unreachable from this network — do NOT waste time on
      // a curl fallback (e.g. shaanxi from GitHub US runners: ETIMEDOUT 35s).
      return { ok: false, httpStatus: null, latencyMs: Date.now() - started, error: `fetch timeout after ${TIMEOUT}ms` };
    }
    // Non-timeout failure: some sources (e.g. msq.ynlib.cn) reject Node's
    // undici TLS/HTTP stack but answer curl fine (CR/LF + cert quirks).
    return curlProbe(source, TIMEOUT, started);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Probe via the system curl when Node fetch fails (see yunnan: CR/LF + cert quirks).
 * GitHub Actions ubuntu-latest ships curl; Windows/macOS also bundle it.
 */
function curlProbe(source, timeoutMs, started) {
  const p = source.probe || {};
  if (!p.url) return { ok: false, error: 'no probe.url defined', latencyMs: Date.now() - started };
  const args = ['-k', '-sS', '-o', process.platform === 'win32' ? 'NUL' : '/dev/null', '-w', '%{http_code}', '--max-time', String(Math.ceil(timeoutMs / 1000))];
  if ((p.method || 'GET') === 'POST') args.push('-X', 'POST', '-H', 'Content-Type: application/json', '-d', JSON.stringify(p.body || {}));
  args.push(p.url);
  try {
    const stdout = execFileSync('curl', args, { encoding: 'utf8', timeout: timeoutMs });
    const code = Number(stdout.trim());
    return {
      ok: code === (p.expectStatus || 200),
      httpStatus: code,
      latencyMs: Date.now() - started,
      bytes: 0,
      contentType: '',
      note: 'via curl fallback',
      ...(code === (p.expectStatus || 200) ? {} : { error: `unexpected status ${code} (expected ${p.expectStatus || 200})` }),
    };
  } catch (e) {
    return { ok: false, httpStatus: null, error: `curl: ${String(e.message || e).slice(0, 160)}`, latencyMs: Date.now() - started };
  }
}

const files = (await readdir(SOURCES_DIR)).filter((f) => f.endsWith('.json')).sort();
// Where is this probe running from? GitHub Actions runs on oversea runners that
// cannot reach most mainland-China hosts (they time out / get blocked). Local
// runs have a China vantage. Consumers need this to interpret health signals.
const RUNNER = process.env.GITHUB_ACTIONS ? `github-actions${process.env.GITHUB_RUN_ID ? `#${process.env.GITHUB_RUN_ID}` : ''}` : 'local';
const status = {
  generatedAt: new Date().toISOString(),
  probe: { timeoutMs: TIMEOUT, node: process.version, vantage: RUNNER },
  sources: {},
};
// Load previous probe history (per-source rolling window) for failure trending.
let history = {};
try { history = JSON.parse(await readFile(HISTORY_FILE, 'utf8')); } catch { /* first run */ }
let okCount = 0;
for (const file of files) {
  const source = JSON.parse(await readFile(join(SOURCES_DIR, file), 'utf8'));
  if (ONLY && source.id !== ONLY) continue;
  const result = await probeOne(source);
  const entry = {
    name: source.name,
    priority: source.priority,
    sourceStatus: source.status,
    adapter: source.adapter,
    ...result,
  };
  status.sources[source.id] = entry;
  // Trending history: record this run's reliability. The GitHub Actions runner
  // sits overseas and cannot reach most mainland-China hosts — timeouts, WAF
  // blocks (401/403), DNS failures and SSL errors are all geo noise there and
  // carry NO information about whether the source is actually down. So from the
  // runner, only `ok` is recorded; everything else is null (geoUnknown). Local
  // (China) runs are authoritative: record ok/false as-is. okStreak therefore
  // accumulates only from local evidence and ignores runner noise.
  const histOk = result.ok ? true : (process.env.GITHUB_ACTIONS === 'true' ? null : false);
  history[source.id] = history[source.id] || [];
  history[source.id].push({ at: status.generatedAt, ok: histOk, ...(histOk === null ? { geoUnknown: true } : {}) });
  if (history[source.id].length > HISTORY_CAP) history[source.id].shift();
  if (result.ok) okCount++;
  console.log(`[${result.ok ? 'OK  ' : 'FAIL'}] ${source.id.padEnd(12)} ${String(result.httpStatus ?? '-').padEnd(4)} ${result.latencyMs ?? '-'}ms ${result.error || ''}`);
}
await writeFile(STATUS_FILE, JSON.stringify(status, null, 2) + '\n', 'utf8');
if (!ONLY) {
  await writeFile(HISTORY_FILE, JSON.stringify(history, null, 2) + '\n', 'utf8');
} else {
  // Still persist history for the probed subset (merge with existing file).
  await writeFile(HISTORY_FILE, JSON.stringify(history, null, 2) + '\n', 'utf8');
}
console.log(`\nProbed ${Object.keys(status.sources).length} sources: ${okCount} ok. Wrote status.json`);
