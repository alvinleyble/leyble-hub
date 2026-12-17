// A save tried again after "No answer from the server. Try again." (ADR 0027 #9).
//
// The website keeps no outbox: each save goes straight to the server with a retry key,
// and a save that gets no answer in 5 seconds may still have landed. The website now
// tries it again under the SAME key (client offline/outbox.js sendNow), so these routes
// must recognise a key they already spent and answer with what the first try made:
// POST /customers, POST /personnel and POST /customers/:id/prices (lib/idempotency.js
// createOnce). A request with no key — every tablet record queued before this, every
// older client — is made as it always was.
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const cookieParser = require('cookie-parser');
const jwt = require('jsonwebtoken');
const http = require('node:http');
const crypto = require('node:crypto');

process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgresql://localhost/leyble_hub';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret-key-32-chars-minimum!!';

const db = require('../src/db');
const customerRoutes = require('../src/routes/customers');
const personnelRoutes = require('../src/routes/personnel');
const { errorHandler } = require('../src/middleware/errorHandler');

describe('a website save tried again under the same key is saved once', () => {
  let server;
  let baseUrl;
  let token;
  let user;
  let productId;
  const customerIds = new Set();
  const personnelIds = new Set();
  const tag = `RETRYKEY_${Date.now()}`;

  before(async () => {
    // An account the migrated test database already has: activity_logs (append-only)
    // keeps who saved, so a made-up account could not be removed afterwards.
    ({ rows: [user] } = await db.query(
      `SELECT id, email, full_name, role FROM users WHERE is_active ORDER BY id LIMIT 1`
    ));
    token = jwt.sign({ id: user.id, email: user.email, role: user.role, full_name: user.full_name }, process.env.JWT_SECRET);
    ({ rows: [{ id: productId }] } = await db.query(
      `INSERT INTO products (name, unit, base_wholesale_price) VALUES ($1, 'case', 100) RETURNING id`, [`${tag} product`]
    ));
    const app = express();
    app.use(express.json());
    app.use(cookieParser());
    app.use('/api/v1/customers', customerRoutes);
    app.use('/api/v1/personnel', personnelRoutes);
    app.use(errorHandler);
    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, resolve));
    baseUrl = `http://localhost:${server.address().port}/api/v1`;
  });

  after(async () => {
    if (server) await new Promise((resolve) => server.close(resolve));
    const customers = [...customerIds];
    if (customers.length) {
      await db.query('DELETE FROM customer_product_prices WHERE customer_id = ANY($1::int[])', [customers]);
      await db.query('DELETE FROM customers WHERE id = ANY($1::int[])', [customers]);
    }
    if (personnelIds.size) await db.query('DELETE FROM personnel WHERE id = ANY($1::int[])', [[...personnelIds]]);
    await db.query(`DELETE FROM request_keys WHERE entity_type IN ('customer', 'personnel', 'customer_price')
                     AND request_key LIKE 'test-retry-%'`);
    if (productId) await db.query('DELETE FROM products WHERE id = $1', [productId]);
  });

  const newKey = () => `test-retry-${crypto.randomUUID()}`;

  async function post(path, body) {
    const res = await fetch(`${baseUrl}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: await res.json().catch(() => null) };
  }

  const count = async (sql, params) => Number((await db.query(sql, params)).rows[0].n);

  it('a new customer: the same key again answers the same customer, and there is one', async () => {
    const key = newKey();
    const body = { name: `${tag} Tindahan`, customer_type: 'regular', request_key: key };
    const first = await post('/customers', body);
    assert.equal(first.status, 201);
    customerIds.add(first.body.id);
    // The answer to the first try never reached the website; Save is pressed again.
    const again = await post('/customers', body);
    assert.equal(again.status, 200, 'answered as already done');
    assert.equal(again.body.id, first.body.id);
    assert.equal(again.body.name, body.name);
    assert.equal(await count('SELECT COUNT(*) AS n FROM customers WHERE name = $1', [body.name]), 1);
    assert.equal(await count(
      `SELECT COUNT(*) AS n FROM activity_logs WHERE entity_type = 'customer' AND entity_id = $1 AND action = 'created'`,
      [first.body.id]), 1, 'one "created" line, not two');
  });

  it('a new customer under a new key, or with no key, is a new customer (a deliberate second save)', async () => {
    const name = `${tag} Twice`;
    const a = await post('/customers', { name, request_key: newKey() });
    const b = await post('/customers', { name, request_key: newKey() });
    const c = await post('/customers', { name });
    for (const r of [a, b, c]) { assert.equal(r.status, 201); customerIds.add(r.body.id); }
    assert.equal(new Set([a.body.id, b.body.id, c.body.id]).size, 3);
  });

  it('new personnel: the same key again answers the same person, and there is one', async () => {
    const key = newKey();
    const body = { full_name: `${tag} Driver`, request_key: key };
    const first = await post('/personnel', body);
    assert.equal(first.status, 201);
    personnelIds.add(first.body.id);
    const again = await post('/personnel', body);
    assert.equal(again.status, 200);
    assert.equal(again.body.id, first.body.id);
    assert.equal(await count('SELECT COUNT(*) AS n FROM personnel WHERE full_name = $1', [body.full_name]), 1);
    const plain = await post('/personnel', { full_name: body.full_name });
    assert.equal(plain.status, 201, 'no key: made as it always was');
    personnelIds.add(plain.body.id);
  });

  it('a custom price: the same key again answers the same entry, and the history gets one row', async () => {
    const made = await post('/customers', { name: `${tag} Priced` });
    customerIds.add(made.body.id);
    const key = newKey();
    const body = { product_id: productId, custom_unit_price: 95, order_type: 'delivery', request_key: key };
    const first = await post(`/customers/${made.body.id}/prices`, body);
    assert.equal(first.status, 201);
    assert.equal(first.body.product_name, `${tag} product`);
    const again = await post(`/customers/${made.body.id}/prices`, body);
    assert.equal(again.status, 200);
    assert.deepEqual(again.body, first.body, 'the entry as stored, with its product and who set it');
    assert.equal(await count('SELECT COUNT(*) AS n FROM customer_product_prices WHERE customer_id = $1', [made.body.id]), 1);
  });

  it('a key spent on one kind of row is never answered with it for another: 409, nothing made', async () => {
    const key = newKey();
    const made = await post('/customers', { name: `${tag} Spent`, request_key: key });
    customerIds.add(made.body.id);
    const misuse = await post('/personnel', { full_name: `${tag} Misuse`, request_key: key });
    assert.equal(misuse.status, 409);
    assert.equal(misuse.body.code, 'request_key_reused');
    assert.equal(await count('SELECT COUNT(*) AS n FROM personnel WHERE full_name = $1', [`${tag} Misuse`]), 0);
    // A price key replayed against another customer is not answered with this one's entry.
    const other = await post('/customers', { name: `${tag} Other` });
    customerIds.add(other.body.id);
    const priceKey = newKey();
    const price = { product_id: productId, custom_unit_price: 80, request_key: priceKey };
    assert.equal((await post(`/customers/${made.body.id}/prices`, price)).status, 201);
    const crossed = await post(`/customers/${other.body.id}/prices`, price);
    assert.equal(crossed.status, 409);
    assert.equal(await count('SELECT COUNT(*) AS n FROM customer_product_prices WHERE customer_id = $1', [other.body.id]), 0);
  });

  it('two tries of one save at the same moment make one customer', async () => {
    const body = { name: `${tag} Together`, request_key: newKey() };
    const answers = await Promise.all([post('/customers', body), post('/customers', body), post('/customers', body)]);
    for (const a of answers) customerIds.add(a.body.id);
    assert.equal(new Set(answers.map((a) => a.body.id)).size, 1);
    assert.deepEqual(answers.map((a) => a.status).sort(), [200, 200, 201]);
    assert.equal(await count('SELECT COUNT(*) AS n FROM customers WHERE name = $1', [body.name]), 1);
  });

  it('a malformed key is refused, as everywhere else', async () => {
    const r = await post('/customers', { name: `${tag} Bad`, request_key: 'has spaces in it' });
    assert.equal(r.status, 400);
  });
});
