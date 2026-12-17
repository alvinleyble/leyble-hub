// ADR 0027 — the website: its addresses pass the origin check, it passes the minimum
// build check by its own rule while the Android rule stays as it was, it is never given a
// device letter (piece 1), and it makes no orders while it edits and deletes them (piece 2).
const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const cookieParser = require('cookie-parser');
const cors = require('cors');
const jwt = require('jsonwebtoken');
const http = require('node:http');

process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgresql://localhost/leyble_hub_v2audit';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret-key-32-chars-minimum!!';

const db = require('../src/db');
const stationRoutes = require('../src/routes/stations');
const { requireAuth } = require('../src/middleware/auth');
const { requireMinVersion } = require('../src/middleware/version');
const { errorHandler } = require('../src/middleware/errorHandler');
const { setMinVersionCache, clearMinVersionCache } = require('../src/lib/version');
const { allowedOrigins, corsOrigin } = require('../src/lib/allowedOrigins');
const {
  WEBSITE_ORIGINS, WEBSITE_CLIENT_HEADER, WEBSITE_CLIENT_VALUE, isWebsiteRequest,
} = require('../src/lib/websiteClient');

const WEBSITE = { [WEBSITE_CLIENT_HEADER]: WEBSITE_CLIENT_VALUE };

describe('ADR 0027 — the origin check lets the website in', () => {
  const allows = (env, origin) => new Promise((resolve) => {
    corsOrigin(env)(origin, (err, ok) => resolve(!err && ok === true));
  });

  it('both website addresses pass on a production server, with no setting', async () => {
    const env = { NODE_ENV: 'production' };
    assert.deepEqual(WEBSITE_ORIGINS, ['https://hub.leyblestore.com', 'https://hub-staging.leyblestore.com']);
    for (const origin of WEBSITE_ORIGINS) assert.equal(await allows(env, origin), true, origin);
  });

  it('the Android app\'s origins still pass, and nothing else new does', async () => {
    const env = { NODE_ENV: 'production' };
    assert.equal(await allows(env, 'https://localhost'), true);
    assert.equal(await allows(env, 'capacitor://localhost'), true);
    assert.equal(await allows(env, undefined), true, 'no Origin (native fetch, same-origin GET)');
    for (const origin of [
      'https://leyblestore.com', 'https://evil.example', 'http://hub-staging.leyblestore.com',
      'https://hub-staging.leyblestore.com.evil.example', 'https://x.hub.leyblestore.com',
    ]) {
      assert.equal(await allows(env, origin), false, origin);
    }
  });

  it('production ignores the dev extras; staging extras still apply as before', () => {
    const list = allowedOrigins({
      NODE_ENV: 'production', DEV_CORS_EXTRA_ORIGINS: 'http://dev.example', STAGING_CORS_EXTRA_ORIGINS: 'http://localhost',
    });
    assert.ok(!list.includes('http://dev.example'));
    assert.ok(list.includes('http://localhost'));
    assert.ok(allowedOrigins({ DEV_CORS_EXTRA_ORIGINS: 'http://dev.example' }).includes('http://dev.example'));
  });

  it('through the cors middleware: a website write is answered with its own origin; a stranger is refused', async () => {
    const app = express();
    app.use(cors({ origin: corsOrigin({ NODE_ENV: 'production' }), credentials: true }));
    app.post('/api/v1/thing', (req, res) => res.json({ ok: true }));
    app.use(errorHandler);
    const server = http.createServer(app);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const url = `http://127.0.0.1:${server.address().port}/api/v1/thing`;
    try {
      const ok = await fetch(url, { method: 'POST', headers: { Origin: 'https://hub-staging.leyblestore.com' } });
      assert.equal(ok.status, 200);
      assert.equal(ok.headers.get('access-control-allow-origin'), 'https://hub-staging.leyblestore.com');
      assert.equal(ok.headers.get('access-control-allow-credentials'), 'true');
      const refused = await fetch(url, { method: 'POST', headers: { Origin: 'https://evil.example' } });
      assert.notEqual(refused.status, 200);
      assert.equal(refused.headers.get('access-control-allow-origin'), null);
    } finally {
      await new Promise((r) => server.close(r));
    }
  });
});

describe('ADR 0027 — what counts as a website request', () => {
  const req = (headers) => ({ headers });

  it('the forwarder\'s mark with the cookie sign-in', () => {
    assert.equal(isWebsiteRequest(req({ 'x-leyble-client': 'website' })), true);
  });

  it('never a request carrying a Bearer token, whatever else it carries', () => {
    assert.equal(isWebsiteRequest(req({ 'x-leyble-client': 'website', authorization: 'Bearer abc' })), false);
  });

  it('never a request without the mark', () => {
    assert.equal(isWebsiteRequest(req({})), false);
    assert.equal(isWebsiteRequest(req({ 'x-leyble-client': 'android' })), false);
  });
});

describe('ADR 0027 — the minimum build check, for both clients', () => {
  let server;
  let baseUrl;
  let userId;
  let token;
  let savedNodeEnv;

  before(async () => {
    const email = `test-website-ver-${Date.now()}-${Math.floor(Math.random() * 1e6)}@example.invalid`;
    const { rows: [user] } = await db.query(
      `INSERT INTO users (email, password_hash, full_name, role, is_active)
       VALUES ($1, 'dummyhash', 'Website Version Test', 'admin', TRUE) RETURNING id, email, full_name, role`,
      [email]
    );
    userId = user.id;
    token = jwt.sign({ id: user.id, email: user.email, full_name: user.full_name, role: user.role }, process.env.JWT_SECRET);

    const app = express();
    app.use(express.json());
    app.use(cookieParser());
    app.post('/api/v1/auth/login-gate', requireMinVersion, (req, res) => res.json({ ok: true }));
    app.get('/api/v1/protected-test', requireAuth, (req, res) => res.json({ ok: true }));
    app.use(errorHandler);
    server = http.createServer(app);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    baseUrl = `http://127.0.0.1:${server.address().port}/api/v1`;

    // Render's staging server and production both run with NODE_ENV=production, where the
    // developer preview's cookie exemption does not apply: test there.
    savedNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
  });

  after(async () => {
    process.env.NODE_ENV = savedNodeEnv;
    if (savedNodeEnv === undefined) delete process.env.NODE_ENV;
    clearMinVersionCache();
    if (server) await new Promise((r) => server.close(r));
    if (userId) await db.query('DELETE FROM users WHERE id = $1', [userId]);
  });

  // The minimum build production enforces is far above the build a browser reports (4).
  beforeEach(() => setMinVersionCache('25', 60_000));

  const get = (headers) => fetch(`${baseUrl}/protected-test`, { headers });

  it('the website, signed in by cookie, passes although a browser reports build 4', async () => {
    const res = await get({ ...WEBSITE, Cookie: `jwt=${token}`, 'X-App-Version': '1.2.1', 'X-App-Build': '4' });
    assert.equal(res.status, 200);
  });

  it('the website\'s sign-in itself passes', async () => {
    const res = await fetch(`${baseUrl}/auth/login-gate`, {
      method: 'POST', headers: { ...WEBSITE, 'Content-Type': 'application/json', 'X-App-Build': '4' }, body: '{}',
    });
    assert.equal(res.status, 200);
  });

  it('a browser without the forwarder\'s mark is still refused (no route around the gate)', async () => {
    const res = await get({ Cookie: `jwt=${token}`, 'X-App-Version': '1.2.1', 'X-App-Build': '4' });
    assert.equal(res.status, 426);
  });

  it('Android below the minimum is refused exactly as before — with or without the mark', async () => {
    for (const extra of [{}, WEBSITE]) {
      const res = await get({ ...extra, Authorization: `Bearer ${token}`, 'X-App-Version': '1.2.1', 'X-App-Build': '24' });
      assert.equal(res.status, 426);
      const body = await res.json();
      assert.equal(body.code, 'update_required');
      assert.equal(body.min_version, '25');
    }
  });

  it('Android signing in below the minimum is refused too', async () => {
    const res = await fetch(`${baseUrl}/auth/login-gate`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-App-Version': '1.2.1', 'X-App-Build': '24' }, body: '{}',
    });
    assert.equal(res.status, 426);
  });

  it('Android at or above the minimum passes as before', async () => {
    for (const build of ['25', '26']) {
      const res = await get({ Authorization: `Bearer ${token}`, 'X-App-Version': '1.3.0', 'X-App-Build': build });
      assert.equal(res.status, 200, build);
    }
  });
});

describe('ADR 0027 — the website is never given a device letter', () => {
  let server;
  let baseUrl;
  let userId;
  let token;
  const deviceKeys = [];

  before(async () => {
    const email = `test-website-letter-${Date.now()}-${Math.floor(Math.random() * 1e6)}@example.invalid`;
    const { rows: [user] } = await db.query(
      `INSERT INTO users (email, password_hash, full_name, role, is_active)
       VALUES ($1, 'dummyhash', 'Website Letter Test', 'admin', TRUE) RETURNING id, email, full_name, role`,
      [email]
    );
    userId = user.id;
    token = jwt.sign({ id: user.id, email: user.email, full_name: user.full_name, role: user.role }, process.env.JWT_SECRET);
    clearMinVersionCache();
    setMinVersionCache(null, 60_000);

    const app = express();
    app.use(express.json());
    app.use(cookieParser());
    app.use('/api/v1/stations', stationRoutes);
    app.use(errorHandler);
    server = http.createServer(app);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    baseUrl = `http://127.0.0.1:${server.address().port}/api/v1`;
  });

  after(async () => {
    clearMinVersionCache();
    if (server) await new Promise((r) => server.close(r));
    if (deviceKeys.length) {
      await db.query('DELETE FROM user_devices WHERE device_key = ANY($1)', [deviceKeys]);
      await db.query('DELETE FROM stations WHERE device_key = ANY($1)', [deviceKeys]);
    }
    if (userId) {
      await db.query('DELETE FROM activity_logs WHERE performed_by = $1', [userId]);
      await db.query('DELETE FROM users WHERE id = $1', [userId]);
    }
  });

  const register = (headers, deviceKey) => {
    deviceKeys.push(deviceKey);
    return fetch(`${baseUrl}/stations/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify({ device_key: deviceKey }),
    });
  };

  it('a website request to POST /stations/register is refused and nothing is allocated', async () => {
    const key = `TEST_WEB_${Date.now()}`;
    const res = await register({ ...WEBSITE, Cookie: `jwt=${token}` }, key);
    assert.equal(res.status, 403);
    assert.equal((await res.json()).code, 'website_not_a_station');
    const { rows: devices } = await db.query('SELECT 1 FROM user_devices WHERE user_id = $1', [userId]);
    assert.equal(devices.length, 0);
    const { rows: stations } = await db.query('SELECT 1 FROM stations WHERE device_key = $1', [key]);
    assert.equal(stations.length, 0);
    const { rows: [person] } = await db.query('SELECT receipt_person FROM users WHERE id = $1', [userId]);
    assert.equal(person.receipt_person, null, 'no person number either');
  });

  it('the Android app still registers and takes its letter (unchanged)', async () => {
    const res = await register({ Authorization: `Bearer ${token}` }, `TEST_WEB_ANDROID_${Date.now()}`);
    assert.ok(res.ok, `register answered ${res.status}`);
    const body = await res.json();
    assert.equal(typeof body.device_letter, 'string');
    assert.ok(body.device_letter.length > 0);
  });
});

describe('ADR 0027 — the website makes no orders, and edits and deletes them', () => {
  const orderRoutes = require('../src/routes/orders');
  let server;
  let baseUrl;
  let userId;
  let token;
  let customerId;
  let productId;

  before(async () => {
    const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
    const { rows: [user] } = await db.query(
      `INSERT INTO users (email, password_hash, full_name, role, is_active)
       VALUES ($1, 'dummyhash', 'Website Orders Test', 'admin', TRUE) RETURNING id, email, full_name, role`,
      [`test-website-orders-${stamp}@example.invalid`]
    );
    userId = user.id;
    token = jwt.sign({ id: user.id, email: user.email, full_name: user.full_name, role: user.role }, process.env.JWT_SECRET);
    const { rows: [customer] } = await db.query(
      `INSERT INTO customers (name) VALUES ($1) RETURNING id`, [`Website Orders Customer ${stamp}`]
    );
    customerId = customer.id;
    const { rows: [product] } = await db.query(
      `INSERT INTO products (name, sku, unit, base_wholesale_price, current_stock)
       VALUES ($1, $2, 'cs', 100, 50) RETURNING id`,
      [`Website Orders Product ${stamp}`, `WEB-${stamp}`]
    );
    productId = product.id;

    const app = express();
    app.use(express.json());
    app.use(cookieParser());
    app.use('/api/v1/orders', orderRoutes);
    app.use(errorHandler);
    server = http.createServer(app);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    baseUrl = `http://127.0.0.1:${server.address().port}/api/v1/orders`;
  });

  after(async () => {
    if (server) await new Promise((r) => server.close(r));
    const { rows } = await db.query('SELECT id FROM orders WHERE customer_id = $1', [customerId]);
    const ids = rows.map((r) => r.id);
    if (ids.length) {
      // Orders take their stock out when saved (ADR 0028), so they carry stock history.
      await db.query('DELETE FROM inventory_audit_logs WHERE related_order_id = ANY($1)', [ids]);
      await db.query('DELETE FROM request_keys WHERE entity_id = ANY($1)', [ids]).catch(() => {});
      await db.query('DELETE FROM orders WHERE id = ANY($1)', [ids]);
    }
    await db.query('DELETE FROM activity_logs WHERE performed_by = $1', [userId]);
    await db.query('DELETE FROM inventory_audit_logs WHERE product_id = $1', [productId]).catch(() => {});
    if (productId) await db.query('DELETE FROM products WHERE id = $1', [productId]);
    if (customerId) await db.query('DELETE FROM customers WHERE id = $1', [customerId]);
    if (userId) await db.query('DELETE FROM users WHERE id = $1', [userId]);
  });

  const send = (method, path, body, client) => fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(client === 'website' ? { ...WEBSITE, Cookie: `jwt=${token}` } : { Authorization: `Bearer ${token}` }),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const draftBody = () => ({
    customer_id: customerId, status: 'draft', order_type: 'pickup',
    items: [{ product_id: productId, quantity: 1, unit_price: 100 }],
  });
  const ordersOfCustomer = async () => (await db.query(
    'SELECT id, status FROM orders WHERE customer_id = $1 ORDER BY id', [customerId]
  )).rows;

  it('a website POST /orders is refused, a draft or not, and no row is made', async () => {
    for (const body of [draftBody(), { ...draftBody(), status: undefined }]) {
      const res = await send('POST', '/', body, 'website');
      assert.equal(res.status, 403);
      assert.equal((await res.json()).code, 'website_no_orders');
    }
    assert.deepEqual(await ordersOfCustomer(), []);
  });

  it('the website edits and saves a draft, but cannot make it an order', async () => {
    const made = await send('POST', '/', draftBody(), 'android');
    assert.ok(made.ok, `the app still makes a draft (${made.status})`);
    const draft = await made.json();

    const edited = await send('PATCH', `/${draft.id}`, {
      ...draftBody(), notes: 'edited on the website', items: [{ product_id: productId, quantity: 2, unit_price: 100 }],
    }, 'website');
    assert.equal(edited.status, 200, 'a draft is saved from the website');
    const { rows: [afterEdit] } = await db.query('SELECT status, notes FROM orders WHERE id = $1', [draft.id]);
    assert.deepEqual(afterEdit, { status: 'draft', notes: 'edited on the website' });

    const finalized = await send('POST', `/${draft.id}/finalize`, {}, 'website');
    assert.equal(finalized.status, 403);
    assert.equal((await finalized.json()).code, 'website_no_orders');
    const { rows: [still] } = await db.query('SELECT status, receipt_number FROM orders WHERE id = $1', [draft.id]);
    assert.deepEqual(still, { status: 'draft', receipt_number: null }, 'still a draft, no receipt number');
  });

  it('the website deletes a draft', async () => {
    const made = await send('POST', '/', draftBody(), 'android');
    const draft = await made.json();
    const res = await send('DELETE', `/${draft.id}`, null, 'website');
    assert.ok(res.ok, `deleted (${res.status})`);
    const { rows } = await db.query('SELECT 1 FROM orders WHERE id = $1', [draft.id]);
    assert.equal(rows.length, 0);
  });

  it('the website edits an existing order and cancels it (a real order is cancelled, never removed)', async () => {
    const made = await send('POST', '/', draftBody(), 'android');
    const draft = await made.json();
    const finalized = await send('POST', `/${draft.id}/finalize`, {}, 'android');
    const order = await finalized.json();
    assert.equal(order.status, 'pending');

    const edited = await send('PATCH', `/${order.id}`, {
      customer_id: customerId, order_type: 'pickup', revision: order.revision,
      items: [{ product_id: productId, quantity: 3, unit_price: 100 }],
    }, 'website');
    assert.equal(edited.status, 200, 'an order is edited from the website');
    const afterEdit = await edited.json();
    assert.equal(Number(afterEdit.total_amount), 300);
    assert.equal(afterEdit.receipt_number, order.receipt_number, 'the edit asks for no receipt number');

    const cancelled = await send('POST', `/${order.id}/status`, {
      status: 'cancelled', revision: afterEdit.revision,
    }, 'website');
    assert.equal(cancelled.status, 200);
    const { rows: [row] } = await db.query('SELECT status FROM orders WHERE id = $1', [order.id]);
    assert.equal(row.status, 'cancelled');
  });

  it('the app still makes a draft into an order (Android unchanged)', async () => {
    const made = await send('POST', '/', draftBody(), 'android');
    const draft = await made.json();
    const res = await send('POST', `/${draft.id}/finalize`, {}, 'android');
    assert.equal(res.status, 200);
    const { rows: [row] } = await db.query('SELECT status FROM orders WHERE id = $1', [draft.id]);
    assert.equal(row.status, 'pending');
  });
});
