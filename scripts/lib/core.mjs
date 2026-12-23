/**
 * Pure helpers shared by the source validator, index builder and probe scripts.
 * No runtime dependencies and no file writes; safe to import from tests.
 */
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

export const STATUS_VALUES = new Set(['active', 'candidate', 'blocked']);
export const ACCESS_VALUES = new Set(['anonymous', 'registration', 'account', 'sso', 'unknown']);
export const CAPABILITY_VALUES = new Set([
  'search',
  'browse',
  'metadata',
  'page-image',
  'ocr-text',
  'fulltext',
  'read',
]);
const METHODS = new Set(['GET', 'POST']);
const BUILTIN_ADAPTER = /^builtin:[a-z0-9-]+$/;
const SOURCE_ID = /^[a-z0-9][a-z0-9-]*$/;

function nonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function httpUrl(value) {
  if (!nonEmptyString(value)) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

export function validateSourceRecord(source, filename) {
  const errors = [];
  const add = (message) => errors.push(message);
  if (!source || typeof source !== 'object' || Array.isArray(source)) {
    return ['record must be a JSON object'];
  }

  if (!nonEmptyString(source.id) || !SOURCE_ID.test(source.id)) {
    add('id must be lowercase letters, digits or hyphens');
  }
  if (filename && source.id !== filename.replace(/\.json$/, '')) {
    add(`id "${source.id}" must match filename "${filename}"`);
  }
  for (const field of [
    'name', 'nameEn', 'region', 'category', 'description', 'homepage',
    'adapter', 'adapterNote', 'license', 'rightsNote', 'effort', 'addedAt',
  ]) {
    if (!nonEmptyString(source[field])) add(`${field} must be a non-empty string`);
  }
  if (!Number.isInteger(source.priority) || source.priority < 0) {
    add('priority must be a non-negative integer');
  }
  if (!STATUS_VALUES.has(source.status)) {
    add(`status must be one of: ${[...STATUS_VALUES].join(', ')}`);
  }
  if (!ACCESS_VALUES.has(source.access)) {
    add(`access must be one of: ${[...ACCESS_VALUES].join(', ')}`);
  }
  if (!Array.isArray(source.capabilities) || source.capabilities.length === 0) {
    add('capabilities must be a non-empty array');
  } else {
    if (new Set(source.capabilities).size !== source.capabilities.length) add('capabilities contains duplicates');
    for (const cap of source.capabilities) {
      if (!CAPABILITY_VALUES.has(cap)) add(`unknown capability "${cap}"`);
    }
  }
  if (typeof source.adapter !== 'string' || (source.adapter !== 'none' && !BUILTIN_ADAPTER.test(source.adapter))) {
    add('adapter must be "none" or "builtin:<name>"');
  }
  if (source.status === 'active' && !(BUILTIN_ADAPTER.test(source.adapter || ''))) {
    add('active sources must have a builtin adapter');
  }
  if (source.status && source.status !== 'active' && source.adapter !== 'none') {
    add('non-active sources must use adapter "none"');
  }
  if (!httpUrl(source.homepage)) add('homepage must be an http(s) URL');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(source.addedAt || '')) add('addedAt must be YYYY-MM-DD');

  const p = source.probe;
  if (!p || typeof p !== 'object' || Array.isArray(p)) {
    add('probe must be an object');
  } else {
    if (!httpUrl(p.url)) add('probe.url must be an http(s) URL');
    const method = String(p.method || 'GET').toUpperCase();
    if (!METHODS.has(method)) add('probe.method must be GET or POST');
    if (!Number.isInteger(p.expectStatus ?? 200) || (p.expectStatus ?? 200) < 100 || (p.expectStatus ?? 200) > 599) {
      add('probe.expectStatus must be an integer HTTP status');
    }
    if (p.expectBody !== undefined && !nonEmptyString(p.expectBody)) {
      add('probe.expectBody must be a non-empty string when present');
    }
    if (p.headers !== undefined) {
      if (!p.headers || typeof p.headers !== 'object' || Array.isArray(p.headers)) {
        add('probe.headers must be an object of string values');
      } else {
        for (const [key, value] of Object.entries(p.headers)) {
          if (!nonEmptyString(key) || typeof value !== 'string') add('probe.headers must map strings to strings');
        }
      }
    }
    if (p.insecureTls !== undefined && typeof p.insecureTls !== 'boolean') {
      add('probe.insecureTls must be boolean when present');
    }
    if (method === 'GET' && p.body !== undefined) add('probe.body is only allowed with POST');
    if (p.body !== undefined && p.body !== null && !['string', 'object'].includes(typeof p.body)) {
      add('probe.body must be a string or JSON object');
    }
  }
  return errors;
}

/** Load and validate all source files. Returns every issue instead of throwing. */
export async function loadSources(sourcesDir) {
  const files = (await readdir(sourcesDir)).filter((f) => f.endsWith('.json')).sort();
  const sources = [];
  const issues = [];
  const seen = new Map();
  for (const file of files) {
    let source;
    try {
      source = JSON.parse(await readFile(join(sourcesDir, file), 'utf8'));
    } catch (e) {
      issues.push(`${file}: invalid JSON (${e.message})`);
      continue;
    }
    if (source && typeof source.id === 'string') {
      if (seen.has(source.id)) issues.push(`${file}: duplicate id "${source.id}" (also in ${seen.get(source.id)})`);
      else seen.set(source.id, file);
    }
    for (const message of validateSourceRecord(source, file)) issues.push(`${file}: ${message}`);
    sources.push(source);
  }
  if (sources.length === 0) issues.push('no source records found');
  return { sources, issues, files };
}

/** True for the overseas GitHub-hosted runner vantage (including legacy "#runId" labels). */
export function isForeignVantage(vantage) {
  return typeof vantage === 'string' && vantage.startsWith('github-actions');
}

/**
 * Consecutive failed authoritative runs at the end of the local history.
 * Older histories contain null entries from the overseas runner; they are
 * ignored so they cannot create or break a local streak.
 */
export function okStreak(entries) {
  if (!Array.isArray(entries)) return 0;
  let streak = 0;
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i];
    if (entry?.ok === true) break;
    if (entry?.ok === false) streak++;
  }
  return streak;
}

function latestTimestamp(values) {
  let latest = null;
  for (const value of values) {
    if (!value || typeof value !== 'string') continue;
    if (!latest || Date.parse(value) > Date.parse(latest)) latest = value;
  }
  return latest;
}

/**
 * Assemble the consumer-facing index.
 * `health` is always the authoritative local (cn-local) result.
 * `health.overseas` is an optional, clearly separated GitHub-runner sample.
 */
export function buildIndex({ sources, statusData = null, ciStatusData = null, history = {} }) {
  const primary = statusData && !isForeignVantage(statusData.probe?.vantage) ? statusData : null;
  const ci = ciStatusData || (isForeignVantage(statusData?.probe?.vantage) ? statusData : null);
  const updatedAt = latestTimestamp([primary?.generatedAt, ci?.generatedAt]);

  const rows = sources.map((s) => {
    const live = primary?.sources?.[s.id] || null;
    const ciLive = ci?.sources?.[s.id] || null;
    const health = {
      ok: typeof live?.ok === 'boolean' ? live.ok : null,
      httpStatus: live?.httpStatus ?? null,
      latencyMs: live?.latencyMs ?? null,
      checkedAt: live ? (live.checkedAt ?? primary?.generatedAt ?? null) : null,
      okStreak: okStreak(history[s.id]),
      ...(live?.error ? { error: live.error } : {}),
      ...(live?.note ? { note: live.note } : {}),
      ...(live && primary?.probe?.vantage ? { probedFrom: primary.probe.vantage } : {}),
    };
    if (ciLive) {
      health.overseas = {
        ok: typeof ciLive.ok === 'boolean' ? ciLive.ok : null,
        httpStatus: ciLive.httpStatus ?? null,
        latencyMs: ciLive.latencyMs ?? null,
        checkedAt: ciLive.checkedAt ?? ci?.generatedAt ?? null,
        ...(ciLive.error ? { error: ciLive.error } : {}),
        ...(ciLive.note ? { note: ciLive.note } : {}),
        ...(ci?.probe?.vantage ? { probedFrom: ci.probe.vantage } : {}),
      };
    }
    return {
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
      health,
    };
  });
  rows.sort((a, b) => a.priority - b.priority || a.id.localeCompare(b.id));

  return {
    schema: 1,
    name: 'dsh-library-sources',
    description: '国内图书馆开放/免版权书籍源索引，供 DSH 书架插件在线图书馆同步使用',
    updatedAt,
    fetchedAt: updatedAt,
    count: rows.length,
    activeCount: rows.filter((s) => s.status === 'active' && s.adapter !== 'none').length,
    sources: rows,
  };
}
