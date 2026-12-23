#!/usr/bin/env node
/**
 * Validate sources/*.json and the human-maintained README source table.
 * Zero dependencies. Exit code 1 on any problem.
 */
import { readFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadSources } from './lib/core.mjs';

const ROOT = dirname(fileURLToPath(import.meta.url)).replace(/[\\/]scripts$/, '');
const SOURCES_DIR = join(ROOT, 'sources');
const README_FILE = join(ROOT, 'README.md');

const { sources, issues } = await loadSources(SOURCES_DIR);
const activeCount = sources.filter((s) => s.status === 'active' && /^builtin:/.test(s.adapter || '')).length;

let readme = '';
try {
  readme = await readFile(README_FILE, 'utf8');
} catch (e) {
  issues.push(`README.md: cannot read (${e.message})`);
}

if (readme) {
  const heading = readme.match(/^## 当前源清单（(\d+) 源 · (\d+) 已接入）/m);
  if (!heading) {
    issues.push('README.md: missing "## 当前源清单（N 源 · M 已接入）" heading');
  } else {
    if (Number(heading[1]) !== sources.length) {
      issues.push(`README.md: heading says ${heading[1]} sources, actual ${sources.length}`);
    }
    if (Number(heading[2]) !== activeCount) {
      issues.push(`README.md: heading says ${heading[2]} active, actual ${activeCount}`);
    }
  }

  const start = readme.indexOf('## 当前源清单');
  const nextSection = start >= 0 ? readme.indexOf('\n## ', start + 1) : -1;
  const block = start >= 0 ? readme.slice(start, nextSection >= 0 ? nextSection : undefined) : '';
  const rows = [...block.matchAll(/^\|\s*([a-z0-9][a-z0-9-]*)\s*\|[^|\n]*\|[^|\n]*\|\s*(active|candidate|blocked)\s*\|/gm)]
    .map((m) => ({ id: m[1], status: m[2] }));
  const rowById = new Map();
  for (const row of rows) {
    if (rowById.has(row.id)) issues.push(`README.md: duplicate source row "${row.id}"`);
    rowById.set(row.id, row);
  }
  for (const source of sources) {
    const row = rowById.get(source.id);
    if (!row) issues.push(`README.md: source "${source.id}" missing from table`);
    else if (row.status !== source.status) {
      issues.push(`README.md: "${source.id}" status ${row.status} != source status ${source.status}`);
    }
  }
  for (const id of rowById.keys()) {
    if (!sources.some((s) => s.id === id)) issues.push(`README.md: table row "${id}" has no source record`);
  }
}

if (issues.length) {
  console.error(`Validation failed (${issues.length} issue${issues.length === 1 ? '' : 's'}):`);
  for (const issue of issues) console.error(`- ${issue}`);
  process.exit(1);
}
console.log(`Validated ${sources.length} sources (${activeCount} active) and README source table.`);
