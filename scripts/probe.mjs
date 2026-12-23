#!/usr/bin/env node
/**
 * Availability probe for every source in sources/*.json.
 * Dependency-free (Node >= 20 built-in fetch). Writes status.json.
 *
 * Vantages:
 *   - local runs default to "cn-local": authoritative, writes status.json and
 *     probe-history.json.
 *   - GitHub Actions runs default to "github-actions": writes status-ci.json,
 *     never overwrites the authoritative local status/history.
 *   Override either with --vantage <label>.
 *
 * Usage:
 *   node scripts/probe.mjs [--timeout 20000] [--concurrency 4]
 *                          [--only <id>] [--vantage <label>] [--min-ok <n>]
 */
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isForeignVantage } from './lib/core.mjs';

const ROOT = dirname(fileURLToPath(import.meta.url)).replace(/[\\/]scripts$/, '');
const SOURCES_DIR = join(ROOT, 'sources');
const STATUS_FILE = join(ROOT, 'status.json');
const CI_STATUS_FILE = join(ROOT, 'status-ci.json');
const HISTORY_FILE = join(ROOT, 'probe-history.json');

export const HISTORY_CAP = 10; // last N authoritative results per source
export const MAX_BODY_BYTES = 256 * 1024;
export const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36 dsh-library-sources-probe/1.0';

/** Parse CLI arguments and reject values that would silently do the wrong thing. */
export function parseArgs(argv) {
  const opts = { timeout: 20000, concurrency: 4, only: null, vantage: null, minOk: 0, help: false };
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    const value = () => {
      const v = argv[++i];
      if (v === undefined || v.startsWith('--')) throw new Error(`missing value for ${token}`);
      return v;
    };
    if (token === '--timeout') opts.timeout = Number(value());
    else if (token === '--concurrency') opts.concurrency = Number(value());
    else if (token === '--only') opts.only = value();
    else if (token === '--vantage') opts.vantage = value();
    else if (token === '--min-ok') opts.minOk = Number(value());
    else if (token === '--help' || token === '-h') opts.help = true;
    else throw new Error(`unknown argument: ${token}`);
  }
  if (!Number.isFinite(opts.timeout) || opts.timeout <= 0) throw new Error('--timeout must be a positive number of ms');
  if (!Number.isInteger(opts.concurrency) || opts.concurrency < 1 || opts.concurrency > 8) {
    throw new Error('--concurrency must be an integer from 1 to 8');
  }
  if (!Number.isInteger(opts.minOk) || opts.minOk < 0) throw new Error('--min-ok must be a non-negative integer');
  if (opts.vantage !== null && !/^[a-z0-9][a-z0-9-]*$/.test(opts.vantage)) {
    throw new Error('--vantage must contain lowercase letters, digits or hyphens only');
  }
  return opts;
}

/**
 * Build a request once so fetch and the curl fallback send identical headers
 * and an identically encoded body (JSON objects vs raw strings).
 */
export function prepareProbeRequest(probe, signal) {
  const method = String(probe.method || 'GET').toUpperCase();
  const headers = new Headers({ 'User-Agent': UA, Accept: '*/*' });
  for (const [key, value] of Object.entries(probe.headers || {})) headers.set(key, String(value));

  let body;
  if (probe.body !== undefined) {
    if (probe.body !== null && typeof probe.body === 'object') {
      body = JSON.stringify(probe.body);
      if (!headers.has('content-type')) headers.set('Content-Type', 'application/json');
    } else {
      body = String(probe.body);
      if (!headers.has('content-type')) {
        const trimmed = body.trim();
        let looksJson = false;
        try {
          if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
            JSON.parse(trimmed);
            looksJson = true;
          }
        } catch { /* fall through to form encoding */ }
        headers.set('Content-Type', looksJson ? 'application/json' : 'application/x-www-form-urlencoded');
      }
    }
  }
  const init = { method, headers };
  if (signal) init.signal = signal;
  if (body !== undefined) init.body = body;
  return init;
}

/** Read at most maxBytes from a response body (used only when expectBody is set). */
export async function readTextPrefix(response, maxBytes = MAX_BODY_BYTES) {
  if (!response.body) return { text: '', bytes: 0, truncated: false };
  const reader = response.body.getReader();
  const chunks = [];
  let bytes = 0;
  let truncated = false;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      const remaining = maxBytes - bytes;
      if (value.byteLength > remaining) {
        chunks.push(value.subarray(0, remaining));
        bytes += remaining;
        truncated = true;
        await reader.cancel().catch(() => {});
        break;
      }
      chunks.push(value);
      bytes += value.byteLength;
      if (bytes >= maxBytes) {
        truncated = true;
        await reader.cancel().catch(() => {});
        break;
      }
    }
  } finally {
    try { reader.releaseLock(); } catch { /* already released */ }
  }
  const merged = Buffer.concat(chunks.map((c) => Buffer.from(c.buffer, c.byteOffset, c.byteLength)));
  return { text: new TextDecoder().decode(merged), bytes, truncated };
}

export async function probeOne(source, { timeoutMs = 20000 } = {}) {
  const p = source.probe || {};
  if (!p.url) {
    return { ok: false, httpStatus: null, latencyMs: 0, checkedAt: new Date().toISOString(), error: 'no probe.url defined' };
  }
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const init = prepareProbeRequest(p, controller.signal);
    const res = await fetch(p.url, init);
    const expect = p.expectStatus ?? 200;
    const hasBodyCheck = typeof p.expectBody === 'string' && p.expectBody.length > 0;
    let text = '';
    let bytes = null;
    let truncated = false;
    if (hasBodyCheck) {
      const read = await readTextPrefix(res);
      text = read.text;
      bytes = read.bytes;
      truncated = read.truncated;
    } else {
      const declared = Number(res.headers.get('content-length'));
      if (Number.isFinite(declared)) bytes = declared;
      await res.body?.cancel().catch(() => {});
    }

    const statusOk = res.status === expect;
    const bodyOk = !hasBodyCheck || text.includes(p.expectBody);
    const ok = statusOk && bodyOk;
    let error = '';
    if (!statusOk) error = `unexpected status ${res.status} (expected ${expect})`;
    else if (!bodyOk) {
      error = `response body did not include expected text ${JSON.stringify(p.expectBody)}`
        + (truncated ? ` (checked first ${Math.round(MAX_BODY_BYTES / 1024)} KiB)` : '');
    }
    return {
      ok,
      httpStatus: res.status,
      latencyMs: Date.now() - started,
      ...(bytes !== null ? { bytes } : {}),
      contentType: res.headers.get('content-type') || '',
      checkedAt: new Date().toISOString(),
      ...(error ? { error } : {}),
    };
  } catch (e) {
    const msg = String((e && e.message) || e);
    const timedOut = controller.signal.aborted || (e && e.name === 'AbortError') || /timed? ?out|abort/i.test(msg);
    if (timedOut) {
      return { ok: false, httpStatus: null, latencyMs: Date.now() - started, checkedAt: new Date().toISOString(), error: `fetch timeout after ${timeoutMs}ms` };
    }
    // Some legacy hosts reject Node's undici stack but answer system curl.
    return curlProbe(source, timeoutMs, started, msg);
  } finally {
    clearTimeout(timer);
  }
}

/** Fallback with the same headers/body/expectBody semantics as the fetch path. */
export function curlProbe(source, timeoutMs, started, priorError = '') {
  const p = source.probe || {};
  if (!p.url) return { ok: false, httpStatus: null, latencyMs: Date.now() - started, checkedAt: new Date().toISOString(), error: 'no probe.url defined' };
  const dir = mkdtempSync(join(tmpdir(), 'dsh-library-probe-'));
  const bodyFile = join(dir, 'body');
  try {
    const init = prepareProbeRequest(p);
    const args = ['-sS', '--compressed', '--max-time', String(Math.max(1, Math.ceil(timeoutMs / 1000))), '-o', bodyFile, '-w', '%{http_code}\t%{content_type}'];
    if (p.insecureTls === true) args.push('-k');
    for (const [key, value] of init.headers.entries()) args.push('-H', `${key}: ${value}`);
    if (init.method !== 'GET') args.push('-X', init.method);
    if (init.body !== undefined) args.push('--data-binary', init.body);
    args.push(p.url);

    const stdout = execFileSync('curl', args, { encoding: 'utf8', timeout: timeoutMs, maxBuffer: 64 * 1024 });
    const [codeRaw, ...ctParts] = stdout.trim().split('\t');
    const code = Number(codeRaw);
    const contentType = ctParts.join('\t');
    let size = null;
    try { size = statSync(bodyFile).size; } catch { /* optional */ }

    const expect = p.expectStatus ?? 200;
    const statusOk = code === expect;
    const hasBodyCheck = typeof p.expectBody === 'string' && p.expectBody.length > 0;
    let bodyOk = true;
    let truncated = false;
    if (statusOk && hasBodyCheck) {
      const buf = readFileSync(bodyFile);
      truncated = buf.length > MAX_BODY_BYTES;
      bodyOk = buf.subarray(0, MAX_BODY_BYTES).toString('utf8').includes(p.expectBody);
    }
    let error = '';
    if (!statusOk) error = `unexpected status ${code} (expected ${expect})`;
    else if (!bodyOk) {
      error = `response body did not include expected text ${JSON.stringify(p.expectBody)}`
        + (truncated ? ` (checked first ${Math.round(MAX_BODY_BYTES / 1024)} KiB)` : '');
    }
    return {
      ok: statusOk && bodyOk,
      httpStatus: code,
      latencyMs: Date.now() - started,
      ...(size !== null ? { bytes: size } : {}),
      contentType,
      checkedAt: new Date().toISOString(),
      note: 'via curl fallback',
      ...(error ? { error } : {}),
    };
  } catch (e) {
    const detail = String((e && e.message) || e).replace(/\s+/g, ' ').slice(0, 220);
    const prior = priorError ? `; fetch: ${priorError.replace(/\s+/g, ' ').slice(0, 100)}` : '';
    return { ok: false, httpStatus: null, latencyMs: Date.now() - started, checkedAt: new Date().toISOString(), error: `curl: ${detail}${prior}` };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Run sources with a small bounded worker pool; results keyed by source id. */
export async function probeSources(sources, { timeoutMs = 20000, concurrency = 4, log = console.log } = {}) {
  const results = new Map();
  let cursor = 0;
  const worker = async () => {
    while (true) {
      const index = cursor++;
      if (index >= sources.length) return;
      const source = sources[index];
      const result = await probeOne(source, { timeoutMs });
      results.set(source.id, result);
      log(`[${result.ok ? 'OK  ' : 'FAIL'}] ${source.id.padEnd(12)} ${String(result.httpStatus ?? '-').padEnd(4)} ${result.latencyMs ?? '-'}ms ${result.error || ''}`);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, sources.length) }, () => worker()));
  return results;
}

/** Keep an unprobed source's health only when the previous file came from the same vantage kind. */
export function buildStatusDocument({ generatedAt, probe, previousStatus, probedSources, only }) {
  const sameKind = previousStatus
    && previousStatus.sources
    && typeof previousStatus.sources === 'object'
    && isForeignVantage(previousStatus?.probe?.vantage) === isForeignVantage(probe.vantage);
  const sources = only
    ? { ...(sameKind ? previousStatus.sources : {}), ...probedSources }
    : { ...probedSources };
  return { generatedAt, probe, sources };
}

/** Drop legacy null/geoUnknown runner noise from the local history on read. */
export function normalizeHistory(raw) {
  const history = {};
  for (const [id, entries] of Object.entries(raw || {})) {
    if (!Array.isArray(entries)) continue;
    history[id] = entries
      .filter((e) => e && (e.ok === true || e.ok === false) && e.geoUnknown !== true)
      .slice(-HISTORY_CAP);
  }
  return history;
}

export function appendHistory(history, id, entry) {
  const entries = Array.isArray(history[id]) ? history[id] : [];
  history[id] = [...entries, entry].slice(-HISTORY_CAP);
  return history;
}

async function readJson(path, fallback = null) {
  try { return JSON.parse(await readFile(path, 'utf8')); } catch { return fallback; }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log('Usage: node scripts/probe.mjs [--timeout ms] [--concurrency 1-8] [--only id] [--vantage label] [--min-ok n]');
    return;
  }
  const vantage = opts.vantage ?? (process.env.GITHUB_ACTIONS === 'true' ? 'github-actions' : 'cn-local');
  const foreign = isForeignVantage(vantage);
  const outFile = foreign ? CI_STATUS_FILE : STATUS_FILE;
  const startedAt = new Date().toISOString();

  let allSources = [];
  for (const file of (await readdir(SOURCES_DIR)).filter((f) => f.endsWith('.json')).sort()) {
    allSources.push(JSON.parse(await readFile(join(SOURCES_DIR, file), 'utf8')));
  }
  if (opts.only && !allSources.some((s) => s.id === opts.only)) {
    console.error(`Unknown source id for --only: ${opts.only}`);
    process.exitCode = 1;
    return;
  }
  const selected = opts.only ? allSources.filter((s) => s.id === opts.only) : allSources;

  const previousStatus = await readJson(outFile);
  const results = await probeSources(selected, { timeoutMs: opts.timeout, concurrency: opts.concurrency });
  const okCount = [...results.values()].filter((r) => r.ok).length;
  if (okCount < opts.minOk) {
    console.error(`Refusing to write: only ${okCount}/${selected.length} sources succeeded (min-ok ${opts.minOk}). Likely local network problem or stale vantage.`);
    process.exitCode = 2;
    return;
  }

  const probedSources = {};
  for (const source of selected) {
    const result = results.get(source.id);
    probedSources[source.id] = {
      name: source.name,
      priority: source.priority,
      sourceStatus: source.status,
      adapter: source.adapter,
      ...result,
    };
  }
  const probe = {
    timeoutMs: opts.timeout,
    concurrency: opts.concurrency,
    node: process.version,
    vantage,
    ...(process.env.GITHUB_RUN_ID ? { runId: process.env.GITHUB_RUN_ID } : {}),
  };
  const status = buildStatusDocument({
    generatedAt: startedAt,
    probe,
    previousStatus,
    probedSources,
    only: opts.only,
  });
  await writeFile(outFile, JSON.stringify(status, null, 2) + '\n', 'utf8');

  if (!foreign) {
    const history = normalizeHistory(await readJson(HISTORY_FILE, {}));
    for (const source of selected) {
      const result = results.get(source.id);
      appendHistory(history, source.id, {
        at: result.checkedAt,
        ok: result.ok,
        httpStatus: result.httpStatus ?? null,
        vantage,
      });
    }
    await writeFile(HISTORY_FILE, JSON.stringify(history, null, 2) + '\n', 'utf8');
  }

  console.log(`\nProbed ${selected.length} sources from ${vantage}: ${okCount} ok. Wrote ${outFile.split(/[\\/]/).pop()}`);
}

const isMain = process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;
if (isMain) await main();
