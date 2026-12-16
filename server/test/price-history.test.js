// Coca-Cola's price history and the pairs (routes/priceHistory.js): what the server
// hands the client to build the list of articles and a product's Price history from,
// and pairing an article from that list. Every number here is invented.
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const cookieParser = require('cookie-parser');
const jwt = require('jsonwebtoken');
const http = require('node:http');

process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgresql://localhost/leyble_hub';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret-key-32-chars-minimum!!';

const db = require('../src/db');
const incomingRoutes = require('../src/routes/incoming');
const productRoutes = require('../src/routes/products');
const { errorHandler } = require('../src/middleware/errorHandler');

describe('Price history — GET /incoming/articles, /incoming/price-history, pairs', () => {
  let server;
  let baseUrl;
  let authToken;
  let adminId;
  const productIds = [];
  const deliveryIds = [];
  const stamp = Date.now() % 1_000_000_000;
  let seq = 0;
  const deliveryNo = () => `8${stamp}${String(++seq).padStart(3, '0')}`;
  const ART_A = `66${stamp}1`;
  const ART_B = `66${stamp}2`;

  before(async () => {
    const { rows: [admin] } = await db.query(
      `SELECT id, email, full_name, role FROM users WHERE email = 'alvin@leyblestore.com' LIMIT 1`
    );
    adminId = admin.id;
    authToken = jwt.sign(
      { id: admin.id, email: admin.email, role: admin.role, full_name: admin.full_name },
      process.env.JWT_SECRET
    );
    for (const [name, price] of [['TEST_PH_A', 650], ['TEST_PH_B', 300], ['TEST_PH_C', 410]]) {
      const { rows: [p] } = await db.query(
        `INSERT INTO products (name, category, unit, sku, base_wholesale_price, deposit_fee, current_stock, is_active)
         VALUES ($1, 'Softdrinks', 'case', $2, $3, 0, 50, TRUE) RETURNING id`,
        [name, `${name}_${stamp}`, price]
      );
      productIds.push(p.id);
    }
    const app = express();
    app.use(express.json());
    app.use(cookieParser());
    app.use('/api/v1/incoming', incomingRoutes);
    app.use('/api/v1/products', productRoutes);
    app.use(errorHandler);
    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, resolve));
    baseUrl = `http://localhost:${server.address().port}/api/v1`;
  });

  after(async () => {
    if (server) await new Promise((resolve) => server.close(resolve));
    await db.query('DELETE FROM supplier_article_matches WHERE product_id = ANY($1::int[])', [productIds]);
    await db.query("DELETE FROM activity_logs WHERE entity_type = 'product' AND entity_id = ANY($1::int[])", [productIds]);
    await db.query('DELETE FROM inventory_audit_logs WHERE product_id = ANY($1::int[])', [productIds]);
    if (deliveryIds.length) {
      await db.query("DELETE FROM activity_logs WHERE entity_type = 'delivery' AND entity_id = ANY($1::int[])", [deliveryIds]);
      await db.query('DELETE FROM supplier_deliveries WHERE id = ANY($1::int[])', [deliveryIds]);
    }
    await db.query('DELETE FROM supplier_delivery_items WHERE product_id = ANY($1::int[])', [productIds]);
    await db.query('DELETE FROM products WHERE id = ANY($1::int[])', [productIds]);
  });

  function call(p, options = {}) {
    return fetch(`${baseUrl}${p}`, {
      ...options,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${authToken}`, ...(options.headers || {}) },
    });
  }
  const json = async (res) => (res.status === 204 ? null : res.json());
  const post = async (body) => {
    const res = await call('/incoming', { method: 'POST', body: JSON.stringify(body) });
    const out = await json(res);
    assert.equal(res.status, 201, JSON.stringify(out));
    deliveryIds.push(out.id);
    return out;
  };
  const siv = (day, items, over = {}) => ({
    supplier_name: 'Coca-Cola', delivery_no: deliveryNo(), load_no: `LPH${stamp}${seq}`,
    received_at: day, containers_amount: '0.00', items, ...over,
  });
  const line = (productIdx, article, price, discount, cases = 10, over = {}) => ({
    product_id: productIds[productIdx], article_no: article, description: `TEST ARTICLE ${article}`,
    cases, unit_price: price, discount_per_case: discount, ...over,
  });
  const articles = async () => {
    const res = await call('/incoming/articles');
    assert.equal(res.status, 200);
    const body = await res.json();
    return {
      ...body,
      mine: body.items.filter((it) => [ART_A, ART_B].includes(it.article_no)),
    };
  };

  let first;
  let corrected;
  let voided;

  it('hands over paid and free-goods SIV items of live SIVs, with corrected values, keyed by article', async () => {
    first = await post(siv('2026-11-02', [
      line(0, ART_A, '600.00', '-20.00', 10, { match_source: 'asked' }),
      line(1, ART_B, '280.00', '0.00'),
    ]));
    corrected = await post(siv('2026-11-16', [line(0, ART_A, '640.00', '-20.00')]));
    // Corrected: the price was typed wrong; 612.00 is what the paper says.
    const fix = await call(`/incoming/${corrected.id}`, {
      method: 'PATCH',
      body: JSON.stringify(siv('2026-11-16', [line(0, ART_A, '612.00', '-20.00')], { delivery_no: corrected.delivery_no })),
    });
    assert.equal(fix.status, 200, JSON.stringify(await fix.clone().json()));
    // Voided: entered by mistake, so never a point.
    voided = await post(siv('2026-11-20', [line(0, ART_A, '999.00', '0.00')]));
    const del = await call(`/incoming/${voided.id}`, { method: 'DELETE' });
    assert.equal(del.status, 204);
    // Free goods on its own SIV.
    await post(siv('2026-11-30', [
      line(0, ART_A, '612.00', '-15.00'),
      line(0, ART_A, '0.00', '0.00', 2),
    ]));

    const { mine, matches } = await articles();
    const a = mine.filter((it) => it.article_no === ART_A);
    assert.deepEqual(a.map((it) => [it.delivery_id, Number(it.unit_cost), Number(it.discount_per_case), it.cases]),
      [[first.id, 600, 20, 10], [corrected.id, 612, 20, 10],
       [deliveryIds[deliveryIds.length - 1], 612, 15, 10], [deliveryIds[deliveryIds.length - 1], 0, 0, 2]]);
    assert.ok(!a.some((it) => it.delivery_id === voided.id), 'a voided SIV is left out');
    assert.ok(!a.some((it) => Number(it.unit_cost) === 640), 'a corrected SIV counts with its corrected values');
    assert.equal(a[0].article_key, ART_A);
    assert.ok(a[0].received_at, 'the day the truck came');
    assert.ok(matches.some((m) => m.article_key === ART_A && m.product_id === productIds[0]), 'the pair is listed');
    assert.ok(!matches.some((m) => m.article_key === ART_B), 'B was never paired');
  });

  it('leaves out an entry from before SIV entry (no article, no printed price)', async () => {
    const res = await call('/incoming', {
      method: 'POST',
      body: JSON.stringify({ supplier_name: 'Coca-Cola', received_at: '2026-11-05', items: [{ product_id: productIds[0], quantity_received: 1.5, unit_cost: 5 }] }),
    });
    const out = await res.json();
    assert.equal(res.status, 201, JSON.stringify(out));
    deliveryIds.push(out.id);
    const hist = await (await call(`/incoming/price-history/products/${productIds[0]}`)).json();
    assert.ok(!hist.items.some((it) => it.delivery_id === out.id));
  });

  it('a product\'s history: its SIV items, whatever article, and every change to Our price', async () => {
    for (const price of ['665.00', '672.00']) {
      const res = await call(`/products/${productIds[0]}`, { method: 'PATCH', body: JSON.stringify({ base_wholesale_price: price }) });
      assert.equal(res.status, 200);
    }
    // A deposit change is a price_change too, but not Our price.
    await call(`/products/${productIds[0]}`, { method: 'PATCH', body: JSON.stringify({ deposit_fee: '1.00' }) });

    const res = await call(`/incoming/price-history/products/${productIds[0]}`);
    assert.equal(res.status, 200);
    const h = await res.json();
    assert.equal(h.product.id, productIds[0]);
    assert.equal(Number(h.product.base_wholesale_price), 672);
    assert.deepEqual(h.price_changes.map((c) => [Number(c.previous_value), Number(c.new_value)]), [[650, 665], [665, 672]]);
    assert.ok(h.price_changes.every((c) => c.performed_by_name), 'who changed it');
    assert.equal(h.items.length, 4, 'paid and free items of live SIVs, none of B\'s');
    assert.ok(h.items.every((it) => it.product_id === productIds[0]));

    const never = await (await call(`/incoming/price-history/products/${productIds[2]}`)).json();
    assert.deepEqual(never.items, []);
    assert.deepEqual(never.price_changes, [], 'never changed');
    assert.equal(Number(never.product.base_wholesale_price), 410);

    assert.equal((await call('/incoming/price-history/products/999999999')).status, 404);
    assert.equal((await call('/incoming/price-history/products/abc')).status, 400);
  });

  it('pairs an article with no pair, and keeps who did it and when', async () => {
    const res = await call(`/incoming/article-matches/${ART_B}`, {
      method: 'PUT', body: JSON.stringify({ product_id: productIds[1], description: `TEST ARTICLE ${ART_B}` }),
    });
    const row = await res.json();
    assert.equal(res.status, 200, JSON.stringify(row));
    assert.equal(row.product_id, productIds[1]);
    assert.equal(row.updated_by_name, 'Admin');
    const { rows } = await db.query(
      "SELECT summary, performed_by FROM activity_logs WHERE entity_type = 'product' AND entity_id = $1 ORDER BY id",
      [productIds[1]]
    );
    assert.equal(rows.length, 1);
    assert.equal(rows[0].performed_by, adminId);
    assert.match(rows[0].summary, new RegExp(`Coca-Cola article ${ART_B} .* paired with TEST_PH_B_${stamp}`));
    assert.match(rows[0].summary, /SIVs already entered are unchanged/);
  });

  it('changing a pair applies to SIVs entered afterwards; one already entered keeps its product and stock', async () => {
    const stockBefore = await db.query('SELECT id, current_stock FROM products WHERE id = ANY($1::int[]) ORDER BY id', [productIds]);
    const res = await call(`/incoming/article-matches/${ART_A}`, { method: 'PUT', body: JSON.stringify({ product_id: productIds[2] }) });
    assert.equal(res.status, 200);
    assert.equal((await res.json()).product_id, productIds[2]);

    const stockAfter = await db.query('SELECT id, current_stock FROM products WHERE id = ANY($1::int[]) ORDER BY id', [productIds]);
    assert.deepEqual(stockAfter.rows, stockBefore.rows, 'no stock moves');
    const { rows: items } = await db.query(
      'SELECT DISTINCT product_id FROM supplier_delivery_items WHERE article_no = $1', [ART_A]
    );
    assert.deepEqual(items.map((r) => r.product_id), [productIds[0]], 'SIVs already entered are untouched');
    const h = await (await call(`/incoming/price-history/products/${productIds[0]}`)).json();
    assert.equal(h.items.length, 4, 'the old product keeps its history');

    const { rows: logs } = await db.query(
      "SELECT entity_id, summary FROM activity_logs WHERE entity_type = 'product' AND entity_id = ANY($1::int[]) AND summary LIKE $2 ORDER BY id",
      [[productIds[0], productIds[2]], `%article ${ART_A}%`]
    );
    assert.deepEqual(logs.map((l) => l.entity_id).sort(), [productIds[0], productIds[2]].sort(), 'kept against both products');
    assert.ok(logs.some((l) => /was TEST_PH_A/.test(l.summary)));

    // The same product again is not a change and is not logged again.
    await call(`/incoming/article-matches/${ART_A}`, { method: 'PUT', body: JSON.stringify({ product_id: productIds[2] }) });
    const { rows: again } = await db.query(
      "SELECT 1 FROM activity_logs WHERE entity_type = 'product' AND entity_id = ANY($1::int[]) AND summary LIKE $2",
      [[productIds[0], productIds[2]], `%article ${ART_A}%`]
    );
    assert.equal(again.length, 2);
  });

  it('removes a pair, keeps the change, and the next SIV is asked again', async () => {
    const res = await call(`/incoming/article-matches/${ART_A}`, { method: 'DELETE' });
    assert.equal(res.status, 204);
    const { matches } = await articles();
    assert.ok(!matches.some((m) => m.article_key === ART_A));
    const { mine } = await articles();
    assert.ok(mine.some((it) => it.article_no === ART_A), 'the article stays on the list from its SIVs');
    const { rows } = await db.query(
      "SELECT summary FROM activity_logs WHERE entity_type = 'product' AND entity_id = $1 AND summary LIKE '%no longer paired%' ORDER BY id DESC LIMIT 1",
      [productIds[2]]
    );
    assert.match(rows[0].summary, /SIVs already entered are unchanged/);
    assert.equal((await call(`/incoming/article-matches/${ART_A}`, { method: 'DELETE' })).status, 404);
  });

  it('refuses a bad pair and anyone not signed in', async () => {
    assert.equal((await call(`/incoming/article-matches/${ART_A}`, { method: 'PUT', body: JSON.stringify({}) })).status, 400);
    assert.equal((await call(`/incoming/article-matches/${ART_A}`, { method: 'PUT', body: JSON.stringify({ product_id: 999999999 }) })).status, 404);
    for (const [method, p] of [['GET', '/incoming/articles'], ['GET', `/incoming/price-history/products/${productIds[0]}`],
      ['PUT', `/incoming/article-matches/${ART_A}`], ['DELETE', `/incoming/article-matches/${ART_B}`]]) {
      const res = await fetch(`${baseUrl}${p}`, { method, headers: { 'Content-Type': 'application/json' }, body: method === 'PUT' ? '{"product_id":1}' : undefined });
      assert.equal(res.status, 401, `${method} ${p}`);
    }
  });
});
