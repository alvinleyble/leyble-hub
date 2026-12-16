// A resend of an SIV that overlaps its own first attempt must be answered as the SIV it
// is, never refused as a duplicate of itself.
//
// The device aborts every request after five seconds (api/client.js), and entering an
// SIV takes several dozen round trips to the database, so the outbox can send the same
// record again while the first attempt is still committing. POST /incoming then asks two
// questions in turn, outside any transaction: "is this request key already stored?" and
// "is this Delivery No already held by a live SIV?". When the first attempt commits
// between the two, the first answer is no and the second is yes — and the resend was
// refused with 409 `duplicate_delivery_no`, naming its own SIV, and parked in Needs
// attention as "this copy was not added to stock", with the customer re-point offered
// for it.
//
// The timing is made exact here: the first attempt is held at its COMMIT until the
// resend's own key lookup has come back empty.
//
// Every number here is invented. Nothing comes from a real paper.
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
const { errorHandler } = require('../src/middleware/errorHandler');

describe('SIV resend overlapping its own first attempt', () => {
  let server;
  let baseUrl;
  let authToken;
  let productId;
  const deliveryIds = [];
  const truckloadIds = [];
  const stamp = Date.now() % 1_000_000_000;
  let seq = 0;
  const next = () => `${stamp}${String(++seq).padStart(3, '0')}`;

  // ── holding the first attempt at its COMMIT ────────────────────────────────
  const realConnect = db.connect;
  const realQuery = db.query;
  const wrapped = new WeakSet();
  // Set while a test wants the next COMMIT held: { reached, release, done }.
  let commitHold = null;
  // Called with the text of each pool query once it has answered.
  let afterPoolQuery = null;

  function deferred() {
    let resolve;
    const promise = new Promise((r) => { resolve = r; });
    return { promise, resolve };
  }

  db.connect = async () => {
    const client = await realConnect();
    if (!wrapped.has(client)) {
      wrapped.add(client);
      const original = client.query.bind(client);
      client.query = async (...args) => {
        const hold = args[0] === 'COMMIT' ? commitHold : null;
        if (!hold) return original(...args);
        commitHold = null;
        hold.reached.resolve();
        await hold.release.promise;
        try {
          return await original(...args);
        } finally {
          hold.done.resolve();
        }
      };
    }
    return client;
  };
  db.query = async (text, params) => {
    const result = await realQuery(text, params);
    if (afterPoolQuery) await afterPoolQuery(String(text));
    return result;
  };

  before(async () => {
    const { rows: [admin] } = await realQuery(
      `SELECT id, email, full_name, role FROM users WHERE email = 'alvin@leyblestore.com' LIMIT 1`
    );
    authToken = jwt.sign(
      { id: admin.id, email: admin.email, role: admin.role, full_name: admin.full_name },
      process.env.JWT_SECRET
    );
    const { rows: [p] } = await realQuery(
      `INSERT INTO products (name, category, unit, sku, base_wholesale_price, deposit_fee, current_stock, is_active)
       VALUES ('TEST_SIV_OVERLAP', 'Softdrinks', 'case', $1, 100, 0, 50, TRUE) RETURNING id`,
      [`TEST_SIV_OVERLAP_${stamp}`]
    );
    productId = p.id;

    const app = express();
    app.use(express.json());
    app.use(cookieParser());
    app.use('/api/v1/incoming', incomingRoutes);
    app.use(errorHandler);
    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, resolve));
    baseUrl = `http://localhost:${server.address().port}/api/v1`;
  });

  after(async () => {
    commitHold = null;
    afterPoolQuery = null;
    db.connect = realConnect;
    db.query = realQuery;
    if (server) await new Promise((resolve) => server.close(resolve));
    await db.query('DELETE FROM supplier_article_matches WHERE product_id = $1', [productId]);
    await db.query('DELETE FROM inventory_audit_logs WHERE product_id = $1', [productId]);
    if (deliveryIds.length) {
      await db.query("DELETE FROM activity_logs WHERE entity_type = 'delivery' AND entity_id = ANY($1::int[])", [deliveryIds]);
      const { rows } = await db.query(
        'SELECT DISTINCT truckload_id FROM supplier_deliveries WHERE id = ANY($1::int[])', [deliveryIds]
      );
      truckloadIds.push(...rows.map((r) => r.truckload_id).filter(Boolean));
      await db.query('DELETE FROM supplier_deliveries WHERE id = ANY($1::int[])', [deliveryIds]);
    }
    await db.query('DELETE FROM supplier_delivery_items WHERE product_id = $1', [productId]);
    await db.query('DELETE FROM products WHERE id = $1', [productId]);
  });

  const post = async (body) => {
    const res = await fetch(`${baseUrl}/incoming`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${authToken}` },
      body: JSON.stringify(body),
    });
    const json = await res.json();
    if (json?.id && !deliveryIds.includes(json.id)) deliveryIds.push(json.id);
    return { status: res.status, body: json };
  };
  const stock = async () => {
    const { rows: [p] } = await realQuery('SELECT current_stock FROM products WHERE id = $1', [productId]);
    return Number(p.current_stock);
  };
  const livesWithDeliveryNo = async (deliveryNo) => {
    const { rows } = await realQuery(
      'SELECT id FROM supplier_deliveries WHERE delivery_no = $1 AND voided_at IS NULL', [deliveryNo]
    );
    return rows.length;
  };

  // The body one outbox record sends, on every attempt.
  const record = (over = {}) => ({
    supplier_name: 'Coca-Cola',
    delivery_no: `9${next()}`,
    load_no: `LD${next()}`,
    invoice_date: '2026-12-08',
    received_at: '2026-12-09',
    payment_terms_days: 7,
    delivery_ref: `2A-DEL-${String((stamp % 90) * 1000 + seq).padStart(5, "0")}`,
    request_key: `rk_${String(stamp).padStart(16, '0')}${String(seq).padStart(16, '0')}`,
    items: [{ product_id: productId, article_no: `77${next()}`, description: 'Test drink 1L x12',
      cases: 4, unit_price: '100.00', match_source: 'asked' }],
    ...over,
  });

  // Sends `body` twice: the first attempt is held at its COMMIT; the second is let
  // through to the point `commitAfter` names, and the first commits right there.
  async function overlap(body, commitAfter) {
    const hold = { reached: deferred(), release: deferred(), done: deferred() };
    commitHold = hold;
    const first = post(body);
    await hold.reached.promise;
    afterPoolQuery = async (text) => {
      if (!commitAfter(text)) return;
      afterPoolQuery = null;
      hold.release.resolve();
      await hold.done.promise;
    };
    const second = await post(body);
    afterPoolQuery = null;
    hold.release.resolve();
    return { first: await first, second };
  }

  const keyLookup = (text) => /FROM supplier_deliveries WHERE request_key = \$1/.test(text);
  const refLookup = (text) => /FROM supplier_deliveries\s+WHERE receipt_station = \$1/.test(text);
  const deliveryNoLookup = (text) => /FROM supplier_deliveries\s+WHERE delivery_no_key = \$1/.test(text);

  it('the first attempt commits between the resend\'s key check and its Delivery No check: answered with its own SIV', async () => {
    const before = await stock();
    const body = record();
    const { first, second } = await overlap(body, keyLookup);

    assert.equal(first.status, 201, JSON.stringify(first.body));
    assert.equal(second.status, 200, `the resend was refused as a duplicate of itself: ${JSON.stringify(second.body)}`);
    assert.equal(second.body.id, first.body.id, 'answered with the very SIV it entered');
    assert.equal(second.body.delivery_ref, first.body.delivery_ref);
    assert.equal(await stock(), before + 4, 'stock added once');
    assert.equal(await livesWithDeliveryNo(body.delivery_no), 1);
  });

  it('the same for a record queued before request keys, recognised by its delivery reference', async () => {
    const before = await stock();
    const body = record({ request_key: undefined });
    const { first, second } = await overlap(body, refLookup);

    assert.equal(first.status, 201, JSON.stringify(first.body));
    assert.equal(second.status, 200, JSON.stringify(second.body));
    assert.equal(second.body.id, first.body.id);
    assert.equal(await stock(), before + 4, 'stock added once');
  });

  it('the first attempt commits after both checks: the resend meets it inside its own transaction and is answered with it', async () => {
    const before = await stock();
    const body = record();
    const { first, second } = await overlap(body, deliveryNoLookup);

    assert.equal(first.status, 201, JSON.stringify(first.body));
    assert.equal(second.status, 200, JSON.stringify(second.body));
    assert.equal(second.body.id, first.body.id);
    assert.equal(await stock(), before + 4, 'stock added once');
    assert.equal(await livesWithDeliveryNo(body.delivery_no), 1);
  });

  it('a different SIV on the same Delivery No is still refused, however the timing falls', async () => {
    const body = record();
    const { first, second } = await overlap(body, keyLookup);
    assert.equal(first.status, 201);
    assert.equal(second.status, 200);

    // Another device's record: its own key and its own reference, the same paper.
    const other = record({ delivery_no: body.delivery_no });
    const refused = await post(other);
    assert.equal(refused.status, 409);
    assert.equal(refused.body.code, 'duplicate_delivery_no');
    assert.equal(refused.body.existing.id, first.body.id);
    assert.equal(await livesWithDeliveryNo(body.delivery_no), 1);
  });
});
