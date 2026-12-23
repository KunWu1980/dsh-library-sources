import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import {
  buildStatusDocument,
  curlProbe,
  normalizeHistory,
  prepareProbeRequest,
  probeOne,
  readTextPrefix,
} from '../scripts/probe.mjs';

function startServer(handler) {
  return new Promise((resolve) => {
    const server = createServer(handler);
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, base: `http://127.0.0.1:${server.address().port}` });
    });
  });
}
function stopServer(server) {
  return new Promise((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
}

test('prepareProbeRequest encodes objects as JSON and JSON strings without double-encoding', () => {
  const fromObject = prepareProbeRequest({ method: 'POST', url: 'http://example', body: { a: 1 } });
  assert.equal(fromObject.headers.get('content-type'), 'application/json');
  assert.equal(fromObject.body, '{"a":1}');

  const fromString = prepareProbeRequest({ method: 'POST', url: 'http://example', body: '{"a":1}' });
  assert.equal(fromString.headers.get('content-type'), 'application/json');
  assert.equal(fromString.body, '{"a":1}');

  const form = prepareProbeRequest({ method: 'POST', url: 'http://example', body: 'a=1&b=2' });
  assert.equal(form.headers.get('content-type'), 'application/x-www-form-urlencoded');
  assert.equal(form.body, 'a=1&b=2');

  const empty = prepareProbeRequest({ method: 'POST', url: 'http://example' });
  assert.equal(empty.headers.has('content-type'), false);
  assert.equal(empty.body, undefined);

  const explicit = prepareProbeRequest({ method: 'GET', headers: { 'User-Agent': 'custom', Accept: 'application/json' } });
  assert.equal(explicit.headers.get('user-agent'), 'custom');
  assert.equal(explicit.headers.get('accept'), 'application/json');
});

test('readTextPrefix truncates without reading the whole body', async () => {
  const response = new Response('abcdefghijklmnopqrstuvwxyz');
  const read = await readTextPrefix(response, 5);
  assert.equal(read.text, 'abcde');
  assert.equal(read.bytes, 5);
  assert.equal(read.truncated, true);
});

test('probeOne checks status and expectBody and keeps POST encoding intact', async () => {
  const seen = [];
  const { server, base } = await startServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      seen.push({ url: req.url, contentType: req.headers['content-type'] || '', body });
      if (req.url === '/ok') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end('{"ok":true,"rows":[1]}');
      } else if (req.url === '/bad-body') {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end('<html>maintenance</html>');
      } else if (req.url === '/missing') {
        res.writeHead(404, { 'Content-Type': 'text/plain' });
        res.end('not found');
      } else {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end('{"echo":true}');
      }
    });
  });
  try {
    const ok = await probeOne({ probe: { method: 'POST', url: `${base}/ok`, body: { q: 1 }, expectStatus: 200, expectBody: '"rows"' } });
    assert.equal(ok.ok, true);
    assert.equal(ok.httpStatus, 200);
    assert.equal(ok.bytes, Buffer.byteLength('{"ok":true,"rows":[1]}'));
    assert.equal(seen[0].contentType, 'application/json');
    assert.equal(seen[0].body, '{"q":1}');

    const stringBody = await probeOne({ probe: { method: 'POST', url: `${base}/echo`, body: '{"q":2}', expectBody: '"echo":true' } });
    assert.equal(stringBody.ok, true);
    assert.equal(seen[1].contentType, 'application/json');
    assert.equal(seen[1].body, '{"q":2}');

    const badBody = await probeOne({ probe: { method: 'GET', url: `${base}/bad-body`, expectBody: 'rows' } });
    assert.equal(badBody.ok, false);
    assert.match(badBody.error, /did not include expected text/);
    assert.equal(badBody.httpStatus, 200);

    const missing = await probeOne({ probe: { method: 'GET', url: `${base}/missing` } });
    assert.equal(missing.ok, false);
    assert.match(missing.error, /unexpected status 404/);
  } finally {
    await stopServer(server);
  }
});

// execFileSync blocks this event loop, so the server must live in another process.
function startExternalServer() {
  const code = `
    const http = require('http');
    const server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (chunk) => { body += chunk; });
      req.on('end', () => {
        const good = req.method === 'POST'
          && req.headers['content-type'] === 'application/json'
          && req.headers['x-probe'] === 'yes'
          && body === '{"q":3}';
        if (good) {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end('{"rows":[1]}');
        } else {
          res.writeHead(400, { 'content-type': 'text/plain' });
          res.end('bad request');
        }
      });
    });
    server.listen(0, '127.0.0.1', () => console.log(server.address().port));
  `;
  const child = spawn(process.execPath, ['-e', code], { stdio: ['ignore', 'pipe', 'inherit'] });
  return new Promise((resolve, reject) => {
    let out = '';
    child.once('error', reject);
    child.once('exit', (code) => reject(new Error(`external test server exited early (${code})`)));
    child.stdout.on('data', (chunk) => {
      out += chunk.toString('utf8');
      const match = out.match(/^(\d+)\s*$/m);
      if (match) resolve({ child, base: `http://127.0.0.1:${match[1]}` });
    });
  });
}

test('curl fallback sends the same headers/body and honours expectBody', async () => {
  const { child, base } = await startExternalServer();
  try {
    const probe = {
      method: 'POST',
      url: `${base}/echo`,
      body: '{"q":3}',
      headers: { 'X-Probe': 'yes' },
      expectStatus: 200,
      expectBody: '"rows"',
    };
    const ok = await curlProbe({ probe }, 10000, Date.now());
    assert.equal(ok.ok, true, JSON.stringify(ok));
    assert.equal(ok.note, 'via curl fallback');
    // The external server returns 400 unless method, content-type, custom
    // header and raw JSON string body all match the fetch-path behaviour.

    const bad = await curlProbe({ probe: { ...probe, expectBody: 'definitely-not-there' } }, 10000, Date.now());
    assert.equal(bad.ok, false);
    assert.match(bad.error, /did not include expected text/);
  } finally {
    child.kill();
  }
});

test('--only merge keeps unprobed sources; differing vantage kinds are not merged', () => {
  const prev = {
    probe: { vantage: 'cn-local' },
    sources: { a: { ok: true }, b: { ok: true }, c: { ok: true } },
  };
  const merged = buildStatusDocument({
    generatedAt: '2026-12-23T00:00:00.000Z',
    probe: { vantage: 'cn-local' },
    previousStatus: prev,
    probedSources: { b: { ok: false } },
    only: 'b',
  });
  assert.equal(merged.sources.a.ok, true);
  assert.equal(merged.sources.b.ok, false);
  assert.equal(merged.sources.c.ok, true);
  assert.equal(merged.generatedAt, '2026-12-23T00:00:00.000Z');

  const noForeignMerge = buildStatusDocument({
    generatedAt: '2026-12-23T00:00:00.000Z',
    probe: { vantage: 'cn-local' },
    previousStatus: { probe: { vantage: 'github-actions#1' }, sources: { a: { ok: true }, b: { ok: true } } },
    probedSources: { b: { ok: true } },
    only: 'b',
  });
  assert.deepEqual(Object.keys(noForeignMerge.sources), ['b']);
});

test('normalizeHistory drops legacy overseas null noise', () => {
  const out = normalizeHistory({
    a: [{ ok: false }, { ok: null, geoUnknown: true }, { ok: true }, { ok: null }],
    b: 'not-an-array',
  });
  assert.deepEqual(out.a, [{ ok: false }, { ok: true }]);
  assert.equal(out.b, undefined);
});
