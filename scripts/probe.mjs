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

const ROOT = dirname(fileURLToPath(import.meta.url)).replace(/[\\/]scripts$/, '');
const SOURCES_DIR = join(ROOT, 'sources');
const STATUS_FILE = join(ROOT, 'status.json');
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
    return { ok: false, error: `${e.name || 'Error'}: ${e.message}`, latencyMs: Date.now() - started };
  } finally {
    clearTimeout(timer);
  }
}

const files = (await readdir(SOURCES_DIR)).filter((f) => f.endsWith('.json')).sort();
const status = {
  generatedAt: new Date().toISOString(),
  probe: { timeoutMs: TIMEOUT, node: process.version },
  sources: {},
};
let okCount = 0;
for (const file of files) {
  const source = JSON.parse(await readFile(join(SOURCES_DIR, file), 'utf8'));
  if (ONLY && source.id !== ONLY) continue;
  const result = await probeOne(source);
  status.sources[source.id] = {
    name: source.name,
    priority: source.priority,
    sourceStatus: source.status,
    adapter: source.adapter,
    ...result,
  };
  if (result.ok) okCount++;
  console.log(`[${result.ok ? 'OK  ' : 'FAIL'}] ${source.id.padEnd(12)} ${String(result.httpStatus ?? '-').padEnd(4)} ${result.latencyMs ?? '-'}ms ${result.error || ''}`);
}
await writeFile(STATUS_FILE, JSON.stringify(status, null, 2) + '\n', 'utf8');
console.log(`\nProbed ${Object.keys(status.sources).length} sources: ${okCount} ok. Wrote status.json`);
