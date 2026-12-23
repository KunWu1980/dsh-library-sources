#!/usr/bin/env node
/**
 * Build dist/sources.json — the index consumed by the DSH books plugin.
 * Merges sources/*.json with authoritative cn-local health (status.json) and
 * optional overseas runner samples (status-ci.json). Writes deterministic
 * output: rebuilding without new data must not change the file.
 *
 * Usage: node scripts/build-index.mjs [--check]
 */
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildIndex, loadSources } from './lib/core.mjs';

const ROOT = dirname(fileURLToPath(import.meta.url)).replace(/[\\/]scripts$/, '');
const SOURCES_DIR = join(ROOT, 'sources');
const STATUS_FILE = join(ROOT, 'status.json');
const CI_STATUS_FILE = join(ROOT, 'status-ci.json');
const HISTORY_FILE = join(ROOT, 'probe-history.json');
const DIST_DIR = join(ROOT, 'dist');
const INDEX_FILE = join(DIST_DIR, 'sources.json');

async function readJsonIfExists(path, fallback = null) {
  let text;
  try {
    text = await readFile(path, 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') return fallback;
    throw e;
  }
  try {
    return JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch (e) {
    throw new Error(`Invalid JSON in ${path}: ${e.message}`);
  }
}

const args = process.argv.slice(2);
const checkOnly = args.includes('--check');
const unknown = args.filter((a) => a !== '--check');
if (unknown.length) {
  console.error(`Unknown argument(s): ${unknown.join(' ')}`);
  process.exit(1);
}

const { sources, issues } = await loadSources(SOURCES_DIR);
if (issues.length) {
  console.error('Source validation failed:');
  for (const issue of issues) console.error(`- ${issue}`);
  process.exit(1);
}

const [statusData, ciStatusData, history] = await Promise.all([
  readJsonIfExists(STATUS_FILE),
  readJsonIfExists(CI_STATUS_FILE),
  readJsonIfExists(HISTORY_FILE, {}),
]);
const index = buildIndex({ sources, statusData, ciStatusData, history });
const text = JSON.stringify(index, null, 2) + '\n';

if (checkOnly) {
  let existing = null;
  try { existing = await readFile(INDEX_FILE, 'utf8'); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  if (existing === null || existing.replace(/\r\n/g, '\n') !== text) {
    console.error('dist/sources.json is out of date. Run: node scripts/build-index.mjs');
    process.exit(1);
  }
  console.log(`dist/sources.json is up to date: ${index.count} sources (${index.activeCount} active)`);
} else {
  await mkdir(DIST_DIR, { recursive: true });
  await writeFile(INDEX_FILE, text, 'utf8');
  console.log(`Wrote ${INDEX_FILE}: ${index.count} sources (${index.activeCount} with built-in adapters)`);
}
