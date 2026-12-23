import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildIndex, loadSources, okStreak, validateSourceRecord } from '../scripts/lib/core.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { sources, issues } = await loadSources(path.join(ROOT, 'sources'));
const base = sources.find((s) => s.id === 'nlc');
assert.ok(base, 'fixture source nlc must exist');

test('repository source records pass schema validation', () => {
  assert.deepEqual(issues, []);
  assert.equal(sources.length, 31);
  assert.equal(sources.filter((s) => s.status === 'active').length, 10);
  for (const id of ['hubei', 'gansu', 'nlc-guji']) {
    const s = sources.find((x) => x.id === id);
    assert.equal(s?.status, 'active');
    assert.match(s.adapter, /^builtin:/);
  }
});

test('validator reports schema problems with actionable field names', () => {
  const bad = structuredClone(base);
  bad.name = '';
  bad.adapter = 'none';
  bad.capabilities = ['browse', 'bogus'];
  bad.probe = { method: 'GET', url: 'ftp://example.org/x', expectStatus: 999, expectBody: '' };
  const errors = validateSourceRecord(bad, 'nlc.json').join('\n');
  assert.match(errors, /name/);
  assert.match(errors, /active sources must have a builtin adapter/);
  assert.match(errors, /unknown capability "bogus"/);
  assert.match(errors, /probe\.url/);
  assert.match(errors, /probe\.expectStatus/);
  assert.match(errors, /probe\.expectBody/);
  assert.match(validateSourceRecord(base, 'wrong.json').join('\n'), /must match filename/);
});

test('okStreak counts authoritative failures, ignores nulls, resets on success', () => {
  assert.equal(okStreak([]), 0);
  assert.equal(okStreak(undefined), 0);
  assert.equal(okStreak([{ ok: true }, { ok: false }, { ok: false }]), 2);
  assert.equal(okStreak([{ ok: false }, { ok: null }, { ok: false }, { ok: true }]), 0);
  assert.equal(okStreak([{ ok: false }, { ok: null, geoUnknown: true }, { ok: null }]), 1);
});

test('buildIndex keeps cn-local primary and overseas evidence separate', () => {
  const id = base.id;
  const local = {
    generatedAt: '2026-12-20T00:00:00.000Z',
    probe: { vantage: 'cn-local' },
    sources: { [id]: { ok: true, httpStatus: 200, latencyMs: 12, checkedAt: '2026-12-20T00:00:01.000Z' } },
  };
  const ci = {
    generatedAt: '2026-12-21T00:00:00.000Z',
    probe: { vantage: 'github-actions' },
    sources: { [id]: { ok: false, httpStatus: 403, latencyMs: 99, checkedAt: '2026-12-21T00:00:01.000Z', error: 'blocked' } },
  };
  const index = buildIndex({
    sources: [base],
    statusData: local,
    ciStatusData: ci,
    history: { [id]: [{ ok: false }, { ok: null, geoUnknown: true }, { ok: true }] },
  });
  const row = index.sources[0];
  assert.equal(row.health.ok, true);
  assert.equal(row.health.probedFrom, 'cn-local');
  assert.equal(row.health.okStreak, 0);
  assert.equal(row.health.overseas.ok, false);
  assert.equal(row.health.overseas.probedFrom, 'github-actions');
  assert.equal(row.health.overseas.error, 'blocked');
  assert.equal(index.updatedAt, ci.generatedAt);
  assert.equal(index.fetchedAt, index.updatedAt);
  assert.equal(index.count, 1);
  assert.equal(index.activeCount, 1);
});

test('a legacy runner-only status is treated as overseas, never as primary health', () => {
  const id = base.id;
  const legacy = {
    generatedAt: '2026-12-21T06:54:04.152Z',
    probe: { vantage: 'github-actions#50746622190' },
    sources: { [id]: { ok: false, httpStatus: null, latencyMs: 35000, error: 'timeout' } },
  };
  const index = buildIndex({ sources: [base], statusData: legacy, ciStatusData: null, history: {} });
  const row = index.sources[0];
  assert.equal(row.health.ok, null);
  assert.equal(row.health.checkedAt, null);
  assert.equal(row.health.overseas.ok, false);
  assert.equal(row.health.overseas.probedFrom, 'github-actions#50746622190');
});

test('buildIndex is deterministic for identical inputs', () => {
  const local = {
    generatedAt: '2026-12-20T00:00:00.000Z',
    probe: { vantage: 'cn-local' },
    sources: { [base.id]: { ok: true, checkedAt: '2026-12-20T00:00:01.000Z' } },
  };
  const a = buildIndex({ sources, statusData: local, history: {} });
  const b = buildIndex({ sources, statusData: local, history: {} });
  assert.deepEqual(a, b);
  assert.equal(a.updatedAt, '2026-12-20T00:00:00.000Z');
});
