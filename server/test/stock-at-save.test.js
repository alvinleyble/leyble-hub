const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const cookieParser = require('cookie-parser');
const jwt = require('jsonwebtoken');
const http = require('node:http');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgresql://localhost/leyble_hub';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret-key-32-chars-minimum!!';

const db = require('../src/db');
const { applyDeltaMap, orderStockNets, settleDeltas } = require('../src/lib/inventory');
const { STOCK_START, countsStock } = require('../src/lib/stockStart');
const { syncTruckloadDay } = require('../src/lib/truckloads');
const orderRoutes = require('../src/routes/orders');
const incomingRoutes = require('../src/routes/incoming');
const { errorHandler } = require('../src/middleware/errorHandler');

const clientRule = () => import(pathToFileURL(path.join(__dirname, '../../client/src/utils/stockStart.js')).href);

// ADR 0028 — an order takes its stock out when the server saves it (created as Pending, a
// draft finalized, or an order arriving from a tablet's outbox), exactly once; cancelling
// gives it back; an edit moves the difference; no stage moves stock; a draft never does;
// and nothing from before 12am Dec 7, 2026 (Manila) moves stock again — neither an order
// saved before then nor an SIV delivered before then.
//
// This suite replaces the ADR 0012 one (stock at dispatch) that lived in
// orders-stock.test.js. Every name and number here is invented.

const BEFORE_START = '2026-12-06T23:59:59+08:00';
const AT_START = '2026-12-07T00:00:00+08:00';

describe('Stock is taken out when an order is saved (ADR 0028)', () => {
  let server;
  let base;
  let authToken;
  let testUserId;
  let testCustomerId;
  const tag = `${Date.now() % 1000000}`;
  let receiptSeq = (Math.floor(Date.now() / 1000) % 80000) + 1000;

  before(async () => {
    let { rows: [user] } = await db.query(
      `SELECT id, email, full_name, role FROM users WHERE role = 'admin' AND is_active = TRUE LIMIT 1`
    );
    if (!user) {
      const { rows: [created] } = await db.query(
        `INSERT INTO users (email, password_hash, full_name, role)
         VALUES ('stock-at-save@example.test', 'dummyhash', 'Stock Tester', 'admin')
         RETURNING id, email, full_name, role`
      );
      user = created;
    }
    testUserId = user.id;
    authToken = jwt.sign(
      { id: user.id, email: user.email, role: user.role, full_name: user.full_name },
      process.env.JWT_SECRET
    );

    const { rows: [customer] } = await db.query(
      `INSERT INTO customers (name, customer_type) VALUES ($1, 'regular') RETURNING id`,
      [`TEST_SAS customer ${tag}`]
    );
    testCustomerId = customer.id;

    const app = express();
    app.use(express.json());
    app.use(cookieParser());
    app.use('/api/v1/orders', orderRoutes);
    app.use('/api/v1/incoming', incomingRoutes);
    app.use(errorHandler);
    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, resolve));
    base = `http://localhost:${server.address().port}/api/v1`;
  });

  after(async () => {
    if (server) await new Promise((resolve) => server.close(resolve));
    // The stock history is append-only, even in tests; this suite runs against the
    // documented throwaway database and leaves its uniquely named fixtures there.
  });

  async function createProduct(stock = 100) {
    const { rows: [p] } = await db.query(
      `INSERT INTO products (name, category, unit, sku, base_wholesale_price, deposit_fee, current_stock, is_active)
       VALUES ($1, 'Test', 'case', $2, 100, 0, $3, TRUE) RETURNING *`,
      [`TEST_SAS product ${tag} ${Math.random()}`, `SAS-${tag}-${Math.floor(Math.random() * 1e9)}`, stock]
    );
    return p;
  }

  const stockOf = async (id) => Number(
    (await db.query('SELECT current_stock FROM products WHERE id = $1', [id])).rows[0].current_stock
  );
  const auditOf = async (orderId) => (await db.query(
    'SELECT * FROM inventory_audit_logs WHERE related_order_id = $1 ORDER BY id', [orderId]
  )).rows;
  const nextReceipt = () => `1A-${String(receiptSeq += 1).padStart(5, '0')}`;
  const nextKey = () => `sas-${tag}-${Math.random().toString(36).slice(2)}`;

  async function api(endpoint, { method = 'GET', body } = {}) {
    const res = await fetch(`${base}${endpoint}`, {
      method,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${authToken}` },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  }

  const save = (items, extra = {}) => api('/orders', {
    method: 'POST', body: { customer_id: testCustomerId, items, ...extra },
  });
  const setStatus = (id, status) => api(`/orders/${id}/status`, { method: 'POST', body: { status } });

  // An order already in the table, written the way an older server left it: no stock moved.
  async function insertOrder({ status = 'pending', createdAt = null, orderType = 'delivery', qty = 5, productId }) {
    const { rows: [o] } = await db.query(
      `INSERT INTO orders (customer_id, status, order_type, total_amount, created_at, created_by)
       VALUES ($1, $2, $3, 0, COALESCE($4::timestamptz, NOW()), $5) RETURNING *`,
      [testCustomerId, status, orderType, createdAt, testUserId]
    );
    await db.query(
      `INSERT INTO order_items (order_id, product_id, quantity, unit_price) VALUES ($1, $2, $3, 100)`,
      [o.id, productId, qty]
    );
    return o;
  }

  // A stock movement already logged against an order (what ADR 0012's dispatch wrote).
  async function logMovement(productId, orderId, delta) {
    await db.query(
      `UPDATE products SET current_stock = current_stock + $2 WHERE id = $1`, [productId, delta]
    );
    await db.query(
      `INSERT INTO inventory_audit_logs
         (product_id, action_type, field_changed, previous_value, new_value, delta, reason, performed_by, related_order_id)
       VALUES ($1, 'order_fulfillment', 'current_stock', '0', '0', $2, 'TEST earlier movement', $3, $4)`,
      [productId, delta, testUserId, orderId]
    );
  }

  describe('1. Saving takes the stock out, exactly once', () => {
    it('a direct Pending order takes its stock out, logged against it', async () => {
      const a = await createProduct(50);
      const b = await createProduct(30);
      const { status, body: order } = await save([
        { product_id: a.id, quantity: 10, unit_price: 100 },
        { product_id: b.id, quantity: 2.5, unit_price: 150 },
        { product_id: a.id, quantity: 2, unit_price: 90 },
      ]);
      assert.equal(status, 201);
      assert.equal(order.status, 'pending');
      assert.equal(await stockOf(a.id), 38);
      assert.equal(await stockOf(b.id), 27.5);
      const rows = await auditOf(order.id);
      assert.equal(rows.length, 2, 'one row per product, two lines of one product summed');
      assert.ok(rows.every((r) => r.action_type === 'order_fulfillment' && r.performed_by === testUserId));
      assert.equal(Number(rows.find((r) => r.product_id === a.id).delta), -12);
      assert.equal(Number(rows.find((r) => r.product_id === b.id).delta), -2.5);
      assert.deepEqual([...(await orderStockNets(db, order.id))].sort((x, y) => x[0] - y[0]),
        [[a.id, -1200], [b.id, -250]].sort((x, y) => x[0] - y[0]),
        'its own history nets 12 of A and 2.5 of B out, in hundredths');
    });

    it('a saved Pending order cannot be deleted: its stock stays out, to be given back only by a cancel', async () => {
      const p = await createProduct(20);
      const { body: order } = await save([{ product_id: p.id, quantity: 5, unit_price: 100 }]);
      assert.equal(await stockOf(p.id), 15);
      const before = await auditOf(order.id);
      const res = await api(`/orders/${order.id}`, { method: 'DELETE' });
      assert.equal(res.status, 400);
      assert.equal(await stockOf(p.id), 15);
      assert.deepEqual((await auditOf(order.id)).map((r) => r.id), before.map((r) => r.id));
      const { rows: [still] } = await db.query('SELECT status FROM orders WHERE id = $1', [order.id]);
      assert.equal(still.status, 'pending');
    });

    it('a draft moves nothing while parked or edited; finalizing takes its stock out', async () => {
      const p = await createProduct(40);
      const { body: draft } = await save([{ product_id: p.id, quantity: 4, unit_price: 100 }], { status: 'draft' });
      assert.equal(draft.status, 'draft');
      await api(`/orders/${draft.id}`, { method: 'PATCH', body: { items: [{ product_id: p.id, quantity: 6, unit_price: 100 }] } });
      assert.equal(await stockOf(p.id), 40, 'a draft never moves stock');
      assert.equal((await auditOf(draft.id)).length, 0);

      const key = nextKey();
      const fin = await api(`/orders/${draft.id}/finalize`, { method: 'POST', body: { request_key: key } });
      assert.equal(fin.status, 200);
      assert.equal(fin.body.status, 'pending');
      assert.equal(await stockOf(p.id), 34);

      // The 5-second abort's replay of the same finalize: answered, nothing more taken.
      const replay = await api(`/orders/${draft.id}/finalize`, { method: 'POST', body: { request_key: key } });
      assert.equal(replay.status, 200);
      assert.equal(await stockOf(p.id), 34);
      // And a keyless resend is refused (it is no longer a draft), still taking nothing.
      const keyless = await api(`/orders/${draft.id}/finalize`, { method: 'POST', body: {} });
      assert.equal(keyless.status, 400);
      assert.equal(await stockOf(p.id), 34);
      assert.equal((await auditOf(draft.id)).length, 1);
    });

    it('a draft that is discarded never moved stock', async () => {
      const p = await createProduct(10);
      const { body: draft } = await save([{ product_id: p.id, quantity: 3, unit_price: 100 }], { status: 'draft' });
      assert.equal((await api(`/orders/${draft.id}`, { method: 'DELETE' })).status, 204);
      assert.equal(await stockOf(p.id), 10);
    });

    it('an order from a tablet outbox takes its stock out once; a replay with the same request key takes nothing more', async () => {
      const p = await createProduct(100);
      const body = {
        receipt_number: nextReceipt(), request_key: nextKey(),
        created_at: new Date(Date.now() - 3 * 3600 * 1000).toISOString(), // sold three hours ago
      };
      const first = await save([{ product_id: p.id, quantity: 7, unit_price: 100 }], body);
      assert.equal(first.status, 201);
      assert.equal(await stockOf(p.id), 93);

      const replay = await save([{ product_id: p.id, quantity: 7, unit_price: 100 }], body);
      assert.equal(replay.status, 200, 'a resend is answered with the stored order');
      assert.equal(replay.body.id, first.body.id);
      assert.equal(await stockOf(p.id), 93, 'the replay is a read, not a second sale');
      assert.equal((await auditOf(first.body.id)).length, 1);
    });

    it('two overlapping drains of the same record take the stock out once', async () => {
      const p = await createProduct(100);
      const body = { receipt_number: nextReceipt(), request_key: nextKey() };
      const [a, b] = await Promise.all([
        save([{ product_id: p.id, quantity: 4, unit_price: 100 }], body),
        save([{ product_id: p.id, quantity: 4, unit_price: 100 }], body),
      ]);
      assert.deepEqual([a.status, b.status].sort(), [200, 201]);
      assert.equal(a.body.id, b.body.id);
      assert.equal(await stockOf(p.id), 96);
    });
  });

  describe('1b. Two saves at once that share a product', () => {
    // Each save inserts its lines (their foreign key holds FOR KEY SHARE on the product
    // until COMMIT) before it takes the stock out. Postgres's row-lock table: FOR UPDATE
    // conflicts with KEY SHARE, FOR NO KEY UPDATE does not. So with both saves holding
    // their lines, the stock lock must let the first through and make the second wait,
    // never deadlock (40P01) the pair.
    it('both take their stock out, one after the other', async () => {
      const p = await createProduct(50);
      const a = await db.connect();
      const b = await db.connect();
      try {
        const saveLines = async (c, qty) => {
          await c.query('BEGIN');
          await c.query("SET LOCAL lock_timeout = '10s'");
          const { rows: [o] } = await c.query(
            `INSERT INTO orders (customer_id, status, order_type, total_amount, created_at, created_by)
             VALUES ($1, 'pending', 'delivery', 0, NOW(), $2) RETURNING id`,
            [testCustomerId, testUserId]
          );
          await c.query(
            'INSERT INTO order_items (order_id, product_id, quantity, unit_price) VALUES ($1, $2, $3, 100)',
            [o.id, p.id, qty]
          );
          return o.id;
        };
        const orderA = await saveLines(a, 3);
        const orderB = await saveLines(b, 4);
        const opts = (orderId) => ({ actionType: 'order_fulfillment', reason: 'TEST concurrent save', userId: testUserId, orderId });
        const takeOut = (c, delta, orderId) => applyDeltaMap(c, { [p.id]: delta }, opts(orderId))
          .then(() => c.query('COMMIT'))
          .then(() => 'ok', (err) => err.code || err.message);
        const results = await Promise.all([takeOut(a, -3, orderA), takeOut(b, -4, orderB)]);
        assert.deepEqual(results, ['ok', 'ok']);
        assert.equal(await stockOf(p.id), 43);
      } finally {
        await a.query('ROLLBACK').catch(() => {});
        await b.query('ROLLBACK').catch(() => {});
        a.release();
        b.release();
      }
    });
  });

  describe('2. Cancelling gives it back; editing moves the difference', () => {
    it('cancelling gives back exactly what the order took, once, even when replayed', async () => {
      const p = await createProduct(60);
      const { body: order } = await save([{ product_id: p.id, quantity: 15, unit_price: 100 }]);
      assert.equal(await stockOf(p.id), 45);

      const key = nextKey();
      const cancel = await api(`/orders/${order.id}/status`, {
        method: 'POST', body: { status: 'cancelled', request_key: key },
      });
      assert.equal(cancel.status, 200);
      assert.equal(await stockOf(p.id), 60);
      const replay = await api(`/orders/${order.id}/status`, {
        method: 'POST', body: { status: 'cancelled', request_key: key },
      });
      assert.equal(replay.status, 200);
      assert.equal(await stockOf(p.id), 60, 'a replayed cancel gives nothing back twice');
      const cancelRows = (await auditOf(order.id)).filter((r) => r.action_type === 'order_cancel');
      assert.equal(cancelRows.length, 1);
      assert.equal(Number(cancelRows[0].delta), 15);
    });

    it('an order since the start that never took stock (saved before this rule) gives nothing back', async () => {
      const p = await createProduct(50);
      const order = await insertOrder({ productId: p.id, qty: 20 });
      assert.equal((await setStatus(order.id, 'cancelled')).status, 200);
      assert.equal(await stockOf(p.id), 50, 'nothing left, so nothing comes back');
      assert.equal((await auditOf(order.id)).length, 0);
    });

    it('an edit moves the per-product difference, at any stage', async () => {
      const a = await createProduct(100);
      const b = await createProduct(100);
      const c = await createProduct(100);
      const { body: order } = await save([
        { product_id: a.id, quantity: 20, unit_price: 100 },
        { product_id: b.id, quantity: 10, unit_price: 100 },
      ]);
      assert.deepEqual([await stockOf(a.id), await stockOf(b.id), await stockOf(c.id)], [80, 90, 100]);

      // Pending: A 20 → 15, B removed, C added 25.
      const e1 = await api(`/orders/${order.id}`, { method: 'PATCH', body: { items: [
        { product_id: a.id, quantity: 15, unit_price: 100 },
        { product_id: c.id, quantity: 25, unit_price: 100 },
      ] } });
      assert.equal(e1.status, 200);
      assert.deepEqual([await stockOf(a.id), await stockOf(b.id), await stockOf(c.id)], [85, 100, 75]);
      const edits = (await auditOf(order.id)).filter((r) => r.action_type === 'order_edit');
      assert.deepEqual(
        edits.map((r) => [r.product_id, Number(r.delta)]).sort((x, y) => x[0] - y[0]),
        [[a.id, 5], [b.id, 10], [c.id, -25]]
      );

      // Dispatched (moves nothing), then edited again: A 15 → 30, C 25 → 10.
      await setStatus(order.id, 'in_transit');
      assert.deepEqual([await stockOf(a.id), await stockOf(c.id)], [85, 75]);
      await api(`/orders/${order.id}`, { method: 'PATCH', body: { items: [
        { product_id: a.id, quantity: 30, unit_price: 100 },
        { product_id: c.id, quantity: 10, unit_price: 100 },
      ] } });
      assert.deepEqual([await stockOf(a.id), await stockOf(c.id)], [70, 90]);

      // Cancel gives back whatever is on the order now.
      await setStatus(order.id, 'cancelled');
      assert.deepEqual([await stockOf(a.id), await stockOf(b.id), await stockOf(c.id)], [100, 100, 100]);
    });

    it('an order emptied and filled again takes its stock out again', async () => {
      const p = await createProduct(20);
      const { body: order } = await save([{ product_id: p.id, quantity: 5, unit_price: 100 }]);
      await api(`/orders/${order.id}`, { method: 'PATCH', body: { items: [] } });
      assert.equal(await stockOf(p.id), 20);
      await api(`/orders/${order.id}`, { method: 'PATCH', body: { items: [{ product_id: p.id, quantity: 3, unit_price: 100 }] } });
      assert.equal(await stockOf(p.id), 17);
    });

    it('0.5-case quantities settle exactly', async () => {
      const p = await createProduct(10);
      const { body: order } = await save([{ product_id: p.id, quantity: 0.5, unit_price: 100 }]);
      for (const q of [1.5, 0.5, 2.5, 0.5]) {
        await api(`/orders/${order.id}`, { method: 'PATCH', body: { items: [{ product_id: p.id, quantity: q, unit_price: 100 }] } });
      }
      assert.equal(await stockOf(p.id), 9.5);
      await setStatus(order.id, 'cancelled');
      assert.equal(await stockOf(p.id), 10);
    });

    it('an edit of a cancelled order moves nothing', async () => {
      const p = await createProduct(30);
      const { body: order } = await save([{ product_id: p.id, quantity: 5, unit_price: 100 }]);
      await setStatus(order.id, 'cancelled');
      await api(`/orders/${order.id}`, { method: 'PATCH', body: { items: [{ product_id: p.id, quantity: 9, unit_price: 100 }] } });
      assert.equal(await stockOf(p.id), 30);
    });
  });

  describe('3. No stage moves stock', () => {
    it('a delivery through every stage and back moves nothing after the save', async () => {
      const p = await createProduct(50);
      const { body: order } = await save([{ product_id: p.id, quantity: 8, unit_price: 100 }], { order_type: 'delivery' });
      assert.equal(await stockOf(p.id), 42);
      const rowsAfterSave = (await auditOf(order.id)).length;

      for (const s of ['in_transit', 'pending', 'in_transit', 'completed']) {
        assert.equal((await setStatus(order.id, s)).status, 200, s);
        assert.equal(await stockOf(p.id), 42, `→ ${s}`);
      }
      const closed = await api(`/orders/${order.id}/close`, { method: 'POST', body: { items: [] } });
      assert.equal(closed.status, 200);
      for (const s of ['completed', 'in_transit', 'pending']) {
        assert.equal((await setStatus(order.id, s)).status, 200, s);
        assert.equal(await stockOf(p.id), 42, `→ ${s}`);
      }
      assert.equal((await auditOf(order.id)).length, rowsAfterSave, 'no stage wrote a movement');
    });

    it('a pickup picked up and stepped back moves nothing after the save', async () => {
      const p = await createProduct(50);
      const { body: order } = await save([{ product_id: p.id, quantity: 6, unit_price: 100 }], { order_type: 'pickup' });
      assert.equal(await stockOf(p.id), 44);
      for (const s of ['completed', 'pending', 'completed', 'done', 'completed']) {
        assert.equal((await setStatus(order.id, s)).status, 200, s);
        assert.equal(await stockOf(p.id), 44, `→ ${s}`);
      }
    });

    it('an order ADR 0012 dispatched (stock out at dispatch) gives back exactly that on cancel, and steps back keep it out', async () => {
      const p = await createProduct(100);
      const order = await insertOrder({ productId: p.id, qty: 12, status: 'in_transit' });
      await logMovement(p.id, order.id, -12);
      assert.equal(await stockOf(p.id), 88);
      await setStatus(order.id, 'pending');
      assert.equal(await stockOf(p.id), 88, 'back to Pending keeps the stock out');
      await setStatus(order.id, 'cancelled');
      assert.equal(await stockOf(p.id), 100);
    });
  });

  describe('4. Nothing from before the start moves stock again', () => {
    it('the start is 12am Dec 7, 2026 in Manila, and the app agrees', async () => {
      assert.equal(STOCK_START, '2026-12-07T00:00:00+08:00');
      const client = await clientRule();
      assert.equal(client.STOCK_START, STOCK_START);
      const cases = [
        [BEFORE_START, false], [AT_START, true], ['2026-12-06T16:00:00Z', true],
        ['2026-12-06T15:59:59Z', false], ['2026-11-27T10:00:00+08:00', false],
        [new Date('2026-12-08T00:00:00Z'), true], [null, false], ['', false], ['not a date', false],
        // A truck's day as the SIV form holds it: Dec 6 is before, Dec 7 counts.
        ['2026-12-06', false], ['2026-12-07', true],
      ];
      for (const [when, expected] of cases) {
        assert.equal(countsStock(when), expected, `server: ${when}`);
        assert.equal(client.countsStock(when), expected, `app: ${when}`);
      }
      assert.match(client.cancelStockMessage({ created_at: AT_START }), /put back into inventory/);
      assert.equal(client.cancelStockMessage({ created_at: BEFORE_START }), 'The order will be cancelled. Stock not changed.');
    });

    it('an order saved before the start takes nothing, even arriving now from an outbox', async () => {
      const p = await createProduct(50);
      const early = await save([{ product_id: p.id, quantity: 5, unit_price: 100 }], {
        receipt_number: nextReceipt(), request_key: nextKey(), created_at: BEFORE_START,
      });
      assert.equal(early.status, 201);
      assert.equal(await stockOf(p.id), 50);
      const onTime = await save([{ product_id: p.id, quantity: 5, unit_price: 100 }], {
        receipt_number: nextReceipt(), request_key: nextKey(), created_at: AT_START,
      });
      assert.equal(onTime.status, 201);
      assert.equal(await stockOf(p.id), 45, 'an order at exactly 12am Dec 7 counts');
    });

    it('cancelling, editing or moving an order saved before the start changes no count, whatever history it has', async () => {
      const p = await createProduct(100);
      const q = await createProduct(100);
      // Dispatched under ADR 0012 before the start: 10 out, logged against it.
      const order = await insertOrder({ productId: p.id, qty: 10, status: 'in_transit', createdAt: BEFORE_START });
      await logMovement(p.id, order.id, -10);
      assert.equal(await stockOf(p.id), 90);
      const rows = (await auditOf(order.id)).length;

      const edit = await api(`/orders/${order.id}`, { method: 'PATCH', body: { items: [
        { product_id: p.id, quantity: 3, unit_price: 100 }, { product_id: q.id, quantity: 4, unit_price: 100 },
      ] } });
      assert.equal(edit.status, 200);
      for (const s of ['pending', 'in_transit', 'completed', 'cancelled']) {
        assert.equal((await setStatus(order.id, s)).status, 200, s);
      }
      assert.deepEqual([await stockOf(p.id), await stockOf(q.id)], [90, 100]);
      assert.equal((await auditOf(order.id)).length, rows, 'no movement written');
    });

    it('a draft from before the start finalized now takes nothing', async () => {
      const p = await createProduct(20);
      const draft = await insertOrder({ productId: p.id, qty: 2, status: 'draft', createdAt: BEFORE_START });
      assert.equal((await api(`/orders/${draft.id}/finalize`, { method: 'POST', body: {} })).status, 200);
      assert.equal(await stockOf(p.id), 20);
    });

    it('an SIV delivered before the start adds nothing, and correcting or voiding it changes no count, whatever history it has', async () => {
      const p = await createProduct(100);
      const entered = await api('/incoming', { method: 'POST', body: {
        supplier_name: 'TEST_SAS supplier', received_at: '2026-12-06',
        items: [{ product_id: p.id, quantity_received: 9 }],
      } });
      assert.equal(entered.status, 201, JSON.stringify(entered.body));
      assert.equal(await stockOf(p.id), 100, 'an SIV from before the start adds nothing');

      // An SIV from before the start that did add stock when it was entered (Dec 16's go-live).
      await db.query('UPDATE products SET current_stock = current_stock + 9 WHERE id = $1', [p.id]);
      await db.query(
        `INSERT INTO inventory_audit_logs
           (product_id, action_type, field_changed, previous_value, new_value, delta, reason, performed_by, related_delivery_id)
         VALUES ($1, 'restock', 'current_stock', '100', '109', 9, 'TEST earlier restock', $2, $3)`,
        [p.id, testUserId, entered.body.id]
      );
      const corrected = await api(`/incoming/${entered.body.id}`, { method: 'PATCH', body: {
        items: [{ product_id: p.id, quantity_received: 4 }],
      } });
      assert.equal(corrected.status, 200, JSON.stringify(corrected.body));
      assert.equal(await stockOf(p.id), 109);
      assert.equal((await api(`/incoming/${entered.body.id}`, { method: 'DELETE' })).status, 204);
      assert.equal(await stockOf(p.id), 109, 'voiding it takes nothing back');
      const { rows: [act] } = await db.query(
        `SELECT summary FROM activity_logs WHERE entity_type = 'delivery' AND entity_id = $1 AND action = 'voided'`,
        [entered.body.id]
      );
      assert.match(act.summary, / voided; stock not changed$/);
    });

    it('an SIV delivered on or after the start adds its cases, and voiding it takes them back', async () => {
      const p = await createProduct(100);
      const entered = await api('/incoming', { method: 'POST', body: {
        supplier_name: 'TEST_SAS supplier', received_at: '2026-12-07',
        items: [{ product_id: p.id, quantity_received: 6 }],
      } });
      assert.equal(entered.status, 201, JSON.stringify(entered.body));
      assert.equal(await stockOf(p.id), 106);
      await api(`/incoming/${entered.body.id}`, { method: 'PATCH', body: { items: [{ product_id: p.id, quantity_received: 8 }] } });
      assert.equal(await stockOf(p.id), 108);
      assert.equal((await api(`/incoming/${entered.body.id}`, { method: 'DELETE' })).status, 204);
      assert.equal(await stockOf(p.id), 100);
    });

    async function enter(day, qty, productId, extra = {}) {
      const r = await api('/incoming', { method: 'POST', body: {
        supplier_name: 'TEST_SAS supplier', received_at: day,
        items: [{ product_id: productId, quantity_received: qty }], ...extra,
      } });
      assert.equal(r.status, 201, JSON.stringify(r.body));
      return r.body;
    }
    const truckDay = async (truckloadId, day) => {
      const r = await api(`/incoming/truckloads/${truckloadId}`, { method: 'PATCH', body: { received_at: day } });
      assert.equal(r.status, 200, JSON.stringify(r.body));
    };
    const deliveryDeltas = async (deliveryId) => (await db.query(
      'SELECT delta FROM inventory_audit_logs WHERE related_delivery_id = $1 ORDER BY id', [deliveryId]
    )).rows.map((r) => Number(r.delta));

    it('a truck day moved across the start adds its SIVs\' cases or takes them back; a day on one side moves nothing', async () => {
      const p = await createProduct(100);
      const siv = await enter('2026-12-06', 9, p.id);
      assert.equal(await stockOf(p.id), 100);
      await truckDay(siv.truckload_id, '2026-12-05');
      assert.equal(await stockOf(p.id), 100, 'still before the start');
      await truckDay(siv.truckload_id, '2026-12-07');
      assert.equal(await stockOf(p.id), 109, 'moved to the start: its cases are added');
      await truckDay(siv.truckload_id, '2026-12-10');
      assert.equal(await stockOf(p.id), 109, 'still on or after the start');
      await truckDay(siv.truckload_id, '2026-12-06');
      assert.equal(await stockOf(p.id), 100, 'moved before the start: they are taken back');
      assert.deepEqual(await deliveryDeltas(siv.id), [9, -9]);
    });

    it('a truck day moved across the start moves nothing for a voided SIV, either way', async () => {
      const p = await createProduct(100);
      const live = await enter('2026-12-07', 4, p.id);
      const voided = await enter('2026-12-07', 7, p.id, { truckload_id: live.truckload_id });
      assert.equal(voided.truckload_id, live.truckload_id);
      assert.equal(await stockOf(p.id), 111);
      assert.equal((await api(`/incoming/${voided.id}`, { method: 'DELETE' })).status, 204);
      assert.equal(await stockOf(p.id), 104);
      await truckDay(live.truckload_id, '2026-12-06');
      assert.equal(await stockOf(p.id), 100, 'only the live SIV\'s cases are taken back');
      await truckDay(live.truckload_id, '2026-12-08');
      assert.equal(await stockOf(p.id), 104, 'only the live SIV\'s cases are added');
      assert.deepEqual(await deliveryDeltas(voided.id), [7, -7], 'its entry and its void, nothing more');
    });

    it('an SIV moved to a truckload on the other side of the start adds its cases or takes them back', async () => {
      const p = await createProduct(100);
      const host = await createProduct(100);
      const early = await enter('2026-12-06', 1, host.id);
      const late = await enter('2026-12-08', 1, host.id);
      const siv = await enter('2026-12-05', 6, p.id);
      assert.equal(await stockOf(p.id), 100);
      const move = async (body) => {
        const r = await api(`/incoming/${siv.id}/move`, { method: 'POST', body });
        assert.equal(r.status, 200, JSON.stringify(r.body));
      };
      await move({ truckload_id: late.truckload_id });
      assert.equal(await stockOf(p.id), 106);
      await move({ truckload_id: early.truckload_id });
      assert.equal(await stockOf(p.id), 100);
      await move({ new_truckload: true });
      assert.equal(await stockOf(p.id), 100, 'a new truckload keeps the day it had');
      assert.deepEqual(await deliveryDeltas(siv.id), [6, -6]);
      const { rows: moves } = await db.query(
        `SELECT summary FROM activity_logs WHERE entity_type = 'delivery' AND entity_id = $1 AND action = 'moved' ORDER BY id`,
        [siv.id]
      );
      assert.deepEqual(moves.map((m) => m.summary.split('. ').at(-1)), [
        'Its cases were added to stock.', 'The stock it added was taken back.', 'Stock not changed.',
      ]);

      assert.equal((await api(`/incoming/${siv.id}`, { method: 'DELETE' })).status, 204);
      const refused = await api(`/incoming/${siv.id}/move`, { method: 'POST', body: { truckload_id: late.truckload_id } });
      assert.equal(refused.status, 400);
      assert.equal(await stockOf(p.id), 100, 'a voided SIV is not moved and moves nothing');
    });

    it('a truck day moved across the start costs as many queries for five SIVs as for one', async () => {
      const p = await createProduct(100);
      const q = await createProduct(100);
      const one = await enter('2026-12-06', 2, p.id);
      const five = [await enter('2026-12-06', 1, q.id)];
      for (let i = 0; i < 4; i += 1) five.push(await enter('2026-12-06', 1, q.id, { truckload_id: five[0].truckload_id }));
      const cost = async (truckloadId) => {
        const client = await db.connect();
        let queries = 0;
        const counted = { query: (...args) => { queries += 1; return client.query(...args); } };
        try {
          await client.query('BEGIN');
          await client.query("UPDATE supplier_truckloads SET received_at = '2026-12-07' WHERE id = $1", [truckloadId]);
          await syncTruckloadDay(counted, truckloadId, testUserId);
          await client.query('COMMIT');
        } catch (err) {
          await client.query('ROLLBACK');
          throw err;
        } finally {
          client.release();
        }
        return queries;
      };
      assert.equal(await cost(five[0].truckload_id), await cost(one.truckload_id));
      assert.equal(await stockOf(p.id), 102);
      assert.equal(await stockOf(q.id), 105);
      for (const siv of five) assert.deepEqual(await deliveryDeltas(siv.id), [1]);
      const { rows } = await db.query(
        'SELECT previous_value, new_value FROM inventory_audit_logs WHERE product_id = $1 ORDER BY id', [q.id]
      );
      assert.deepEqual(rows.map((r) => [Number(r.previous_value), Number(r.new_value)]),
        [[100, 101], [101, 102], [102, 103], [103, 104], [104, 105]]);
    });
  });

  describe('5. The settle arithmetic', () => {
    it('brings an order\'s history to its lines taken out, or to nothing', () => {
      const nets = new Map([[1, -500], [2, -250]]); // hundredths: −5 of 1, −2.5 of 2
      assert.deepEqual(settleDeltas(nets, [{ product_id: 1, quantity: 5 }, { product_id: 2, quantity: '2.50' }]), {});
      assert.deepEqual(settleDeltas(nets, [{ product_id: 1, quantity: 7 }, { product_id: 3, quantity: 0.5 }]), { 1: -2, 2: 2.5, 3: -0.5 });
      assert.deepEqual(settleDeltas(nets), { 1: 5, 2: 2.5 });
      assert.deepEqual(settleDeltas(new Map([[1, -30]]), [{ product_id: 1, quantity: 0.1 }, { product_id: 1, quantity: 0.2 }]), {}, 'no float dust');
      assert.deepEqual(settleDeltas(new Map(), [{ product_id: null, quantity: 3 }]), {});
    });
  });
});
