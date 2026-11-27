#!/usr/bin/env node
/**
 * Build dist/sources.json — the index consumed by the DSH books plugin.
 * Merges sources/*.json with the latest status.json probe results.
 */
import { readdir, readFile, mkdir, writeFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(fileURLToPath(import.meta.url)).replace(/[\\/]scripts$/, '');
const SOURCES_DIR = join(ROOT, 'sources');
const STATUS_FILE = join(ROOT, 'status.json');
const DIST_DIR = join(ROOT, 'dist');
const INDEX_FILE = join(DIST_DIR, 'sources.json');

let statusData = null;
try { statusData = JSON.parse(await readFile(STATUS_FILE, 'utf8')); } catch { /* first run */ }

const files = (await readdir(SOURCES_DIR)).filter((f) => f.endsWith('.json')).sort();
const sources = [];
for (const file of files) {
  const s = JSON.parse(await readFile(join(SOURCES_DIR, file), 'utf8'));
  const live = statusData?.sources?.[s.id];
  sources.push({
    id: s.id,
    name: s.name,
    nameEn: s.nameEn,
    region: s.region,
    category: s.category,
    priority: s.priority,
    status: s.status,
    access: s.access,
    homepage: s.homepage,
    capabilities: s.capabilities,
    adapter: s.adapter,
    adapterNote: s.adapterNote,
    license: s.license,
    rightsNote: s.rightsNote,
    effort: s.effort,
    geoNote: s.geoNote,
    addedAt: s.addedAt,
    health: live
      ? { ok: live.ok, httpStatus: live.httpStatus, latencyMs: live.latencyMs, checkedAt: statusData.generatedAt, ...(live.error ? { error: live.error } : {}), ...(live.note ? { note: live.note } : {}) }
      : { ok: null, checkedAt: null },
  });
}
sources.sort((a, b) => a.priority - b.priority || a.id.localeCompare(b.id));

const index = {
  schema: 1,
  name: 'dsh-library-sources',
  description: '国内图书馆开放/免版权书籍源索引，供 DSH 书架插件在线图书馆同步使用',
  updatedAt: new Date().toISOString(),
  fetchedAt: statusData?.generatedAt || null,
  count: sources.length,
  activeCount: sources.filter((s) => s.status === 'active' && s.adapter !== 'none').length,
  sources,
};
await mkdir(DIST_DIR, { recursive: true });
await writeFile(INDEX_FILE, JSON.stringify(index, null, 2) + '\n', 'utf8');
console.log(`Wrote ${INDEX_FILE}: ${index.count} sources (${index.activeCount} with built-in adapters)`);
