// ADR 0027 — the website's Worker: it forwards /api/* to the Hub's server with the
// website's mark and the browser's cookie, serves the app for everything else, and puts
// the browser protections on every answer. Run with `npm test` in web/.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFileSync } from 'node:fs';
import worker from '../worker.js';
import * as entry from '../worker.js';
import {
  forwardToApi, isApiPath, SECURITY_HEADERS, WEBSITE_CLIENT_HEADER, WEBSITE_CLIENT_VALUE,
} from '../forwarder.js';

// A stand-in for the Hub's server: records what reached it and answers like the login.
let upstream;
let upstreamOrigin;
let received;

before(async () => {
  upstream = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      received.push({ method: req.method, url: req.url, headers: req.headers, body });
      if (req.url.startsWith('/api/v1/auth/login')) {
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'Set-Cookie': 'jwt=signed.token.here; Path=/; HttpOnly; Secure; SameSite=Strict',
        });
        res.end(JSON.stringify({ id: 1, email: 'account-1' }));
        return;
      }
      if (req.url.startsWith('/api/v1/missing')) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Not found' }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
    });
  });
  await new Promise((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  upstreamOrigin = `http://127.0.0.1:${upstream.address().port}`;
});

after(() => new Promise((resolve) => upstream.close(resolve)));

function env(overrides = {}) {
  return {
    API_ORIGIN: upstreamOrigin,
    ASSETS: {
      async fetch(request) {
        const { pathname } = new URL(request.url);
        if (pathname.startsWith('/assets/')) {
          return new Response('console.log(1)', { headers: { 'Content-Type': 'text/javascript' } });
        }
        // The single-page fallback: every other address answers index.html.
        return new Response('<!doctype html><div id="root"></div>', {
          headers: { 'Content-Type': 'text/html; charset=utf-8' },
        });
      },
    },
    ...overrides,
  };
}

function assertProtected(res) {
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
    assert.equal(res.headers.get(name), value, name);
  }
}

test('the entry module exports its handler and nothing else (the Workers runtime refuses more)', () => {
  assert.deepEqual(Object.keys(entry), ['default']);
  assert.equal(typeof worker.fetch, 'function');
});

test('only /api and /api/* are forwarded', () => {
  assert.equal(isApiPath('/api/v1/auth/login'), true);
  assert.equal(isApiPath('/api'), true);
  assert.equal(isApiPath('/apiary'), false);
  assert.equal(isApiPath('/orders'), false);
  assert.equal(isApiPath('/'), false);
});

test('a sign-in is forwarded whole and its cookie comes back to the browser', async () => {
  received = [];
  const request = new Request('https://hub-staging.leyblestore.com/api/v1/auth/login?x=1', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: 'https://hub-staging.leyblestore.com',
      'X-App-Version': '1.2.1',
    },
    body: JSON.stringify({ email: 'account-1', password: 'pw' }),
  });
  const res = await worker.fetch(request, env());
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { id: 1, email: 'account-1' });
  assert.match(res.headers.get('Set-Cookie'), /^jwt=signed\.token\.here; Path=\/; HttpOnly; Secure; SameSite=Strict/);
  assertProtected(res);

  assert.equal(received.length, 1);
  const [got] = received;
  assert.equal(got.method, 'POST');
  assert.equal(got.url, '/api/v1/auth/login?x=1');
  assert.deepEqual(JSON.parse(got.body), { email: 'account-1', password: 'pw' });
  assert.equal(got.headers['content-type'], 'application/json');
  assert.equal(got.headers.origin, 'https://hub-staging.leyblestore.com', 'the browser\'s Origin goes on');
  assert.equal(got.headers['x-app-version'], '1.2.1');
  assert.equal(got.headers[WEBSITE_CLIENT_HEADER.toLowerCase()], WEBSITE_CLIENT_VALUE);
});

test('the cookie goes on; the Access gate\'s cookie, its proof and any Authorization do not', async () => {
  received = [];
  const request = new Request('https://hub-staging.leyblestore.com/api/v1/auth/me', {
    headers: {
      Cookie: 'CF_Authorization=gate.token; jwt=signed.token.here; other=1',
      'Cf-Access-Jwt-Assertion': 'gate.token',
      Authorization: 'Bearer someone-elses-token',
      // A browser cannot set this one itself to pass as the website: it is overwritten.
      [WEBSITE_CLIENT_HEADER]: 'android',
    },
  });
  const res = await worker.fetch(request, env());
  assert.equal(res.status, 200);
  const [got] = received;
  assert.equal(got.method, 'GET');
  assert.equal(got.headers.cookie, 'jwt=signed.token.here; other=1');
  assert.equal(got.headers['cf-access-jwt-assertion'], undefined);
  assert.equal(got.headers.authorization, undefined);
  assert.equal(got.headers[WEBSITE_CLIENT_HEADER.toLowerCase()], WEBSITE_CLIENT_VALUE);
});

test('a request carrying only the gate\'s cookie reaches the server with no cookie at all', async () => {
  received = [];
  await worker.fetch(new Request('https://hub-staging.leyblestore.com/api/v1/version', {
    headers: { Cookie: 'CF_Authorization=gate.token' },
  }), env());
  assert.equal(received[0].headers.cookie, undefined);
});

test('the server\'s errors come back as they are, protected', async () => {
  received = [];
  const res = await worker.fetch(new Request('https://hub-staging.leyblestore.com/api/v1/missing'), env());
  assert.equal(res.status, 404);
  assert.deepEqual(await res.json(), { error: 'Not found' });
  assertProtected(res);
});

test('a PATCH body is forwarded', async () => {
  received = [];
  await worker.fetch(new Request('https://hub-staging.leyblestore.com/api/v1/orders/5', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ notes: 'n' }),
  }), env());
  assert.equal(received[0].method, 'PATCH');
  assert.deepEqual(JSON.parse(received[0].body), { notes: 'n' });
});

test('with no server address set, the website says it is not set up', async () => {
  const res = await worker.fetch(new Request('https://hub-staging.leyblestore.com/api/v1/version'), env({ API_ORIGIN: '' }));
  assert.equal(res.status, 500);
  assert.match((await res.json()).error, /not set up/);
  assertProtected(res);
});

test('a server that does not answer is a 502 with words, not a hang or a blank', async () => {
  const res = await forwardToApi(
    new Request('https://hub-staging.leyblestore.com/api/v1/version'),
    { API_ORIGIN: 'https://example.invalid' },
    { fetchImpl: async () => { throw new TypeError('fetch failed'); } },
  );
  assert.equal(res.status, 502);
  const body = await res.json();
  assert.match(body.error, /did not answer/);
  assert.equal(body.code, 'hub_unreachable', 'the page reads it as no connection (ADR 0027 #9)');
});

test('the server address is used as set, with or without a trailing slash', async () => {
  const seen = [];
  const fetchImpl = async (url) => { seen.push(url); return new Response('{}'); };
  await forwardToApi(new Request('https://h.example/api/v1/a?b=1'), { API_ORIGIN: 'https://api.example/' }, { fetchImpl });
  await forwardToApi(new Request('https://h.example/api/v1/a'), { API_ORIGIN: 'https://api.example' }, { fetchImpl });
  assert.deepEqual(seen, ['https://api.example/api/v1/a?b=1', 'https://api.example/api/v1/a']);
});

test('any other address is the app: index.html, protected and never cached stale', async () => {
  received = [];
  for (const path of ['/', '/login', '/orders/42', '/settings/printer']) {
    const res = await worker.fetch(new Request(`https://hub-staging.leyblestore.com${path}`), env());
    assert.equal(res.status, 200, path);
    assert.match(await res.text(), /id="root"/, path);
    assert.equal(res.headers.get('Cache-Control'), 'no-cache', path);
    assertProtected(res);
  }
  assert.equal(received.length, 0, 'nothing went to the server');
});

test('the app\'s own files are served protected, with their normal caching', async () => {
  const res = await worker.fetch(new Request('https://hub-staging.leyblestore.com/assets/index-abc.js'), env());
  assert.equal(res.headers.get('Content-Type'), 'text/javascript');
  assert.equal(res.headers.get('Cache-Control'), null);
  assertProtected(res);
});

test('the protections: no framing, no type guessing, scripts and connections from this address only', () => {
  const csp = SECURITY_HEADERS['Content-Security-Policy'];
  assert.match(csp, /frame-ancestors 'none'/);
  assert.match(csp, /script-src 'self'(;|$)/);
  assert.match(csp, /connect-src 'self'(;|$)/);
  assert.match(csp, /object-src 'none'/);
  assert.doesNotMatch(csp, /unsafe-eval/);
  assert.equal(SECURITY_HEADERS['X-Frame-Options'], 'DENY');
  assert.equal(SECURITY_HEADERS['X-Content-Type-Options'], 'nosniff');
  assert.match(SECURITY_HEADERS['Permissions-Policy'], /serial=\(self\)/);
});

// ── The configuration Cloudflare builds from ─────────────────────────────────

// wrangler.jsonc allows comments; strip them (outside strings) to read it as JSON.
function readJsonc(path) {
  const text = readFileSync(path, 'utf8');
  let out = '';
  let inString = false;
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (inString) {
      out += c;
      if (c === '\\') { out += text[i + 1]; i += 1; } else if (c === '"') inString = false;
    } else if (c === '"') {
      inString = true; out += c;
    } else if (c === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i += 1;
      out += '\n';
    } else {
      out += c;
    }
  }
  return JSON.parse(out);
}

const config = readJsonc(new URL('../wrangler.jsonc', import.meta.url));

test('config: the app is the client\'s build, with the single-page fallback, and the Worker runs first', () => {
  assert.equal(config.main, './worker.js');
  assert.equal(config.assets.directory, '../client/dist');
  assert.equal(config.assets.binding, 'ASSETS');
  assert.equal(config.assets.not_found_handling, 'single-page-application');
  assert.equal(config.assets.run_worker_first, true);
});

test('config: no workers.dev or preview address — only the gated custom address', () => {
  assert.equal(config.workers_dev, false);
  assert.equal(config.preview_urls, false);
  assert.equal(config.routes, undefined, 'the shared top level has no address');
  assert.equal(config.vars, undefined, 'and no server');
});

test('config: staging is hub-staging.leyblestore.com, forwarding to the staging server', () => {
  assert.deepEqual(config.env.staging.routes, [{ pattern: 'hub-staging.leyblestore.com', custom_domain: true }]);
  assert.deepEqual(config.env.staging.vars, { API_ORIGIN: 'https://leyble-hub.onrender.com' });
});

test('config: nothing is routed or deployed for production in this piece', () => {
  assert.deepEqual(Object.keys(config.env), ['staging']);
  assert.doesNotMatch(JSON.stringify(config), /"hub\.leyblestore\.com"/);
});

test('the website build is the client\'s build with the one switch on', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.match(pkg.scripts.build, /VITE_WEBSITE=on npm --prefix \.\.\/client run build/);
});
