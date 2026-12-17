// The one-time stock recount (server/scripts/recount-stock.js, ADR 0028): every product's
// count becomes 500 + the cases of every live SIV delivered since 12am Dec 7, 2026 (Manila)
// − the stock of every real, uncancelled order saved since, with a stock-history row per
// product at the start and one per order and SIV since, never counting an order or SIV
// twice; a report-only run writes nothing; a second run changes nothing; the list it writes
// undoes it; and afterwards cancelling an order or voiding an SIV moves exactly its own
// stock.
//
// The recount works on the whole database it is pointed at — here the test database, whose
// other rows it also recounts. The checks below are on this file's own products, plus
// whole-database checks that hold whatever else is there (a second run adds nothing).
// Every name and number is invented.
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const cookieParser = require('cookie-parser');
const jwt = require('jsonwebtoken');
const http = require('node:http');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgresql://localhost/leyble_hub';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret-key-32-chars-minimum!!';

const db = require('../src/db');
const recount = require('../scripts/recount-stock');
const orderRoutes = require('../src/routes/orders');
const incomingRoutes = require('../src/routes/incoming');
const { errorHandler } = require('../src/middleware/errorHandler');

const SCRIPT = path.join(__dirname, '../scripts/recount-stock.js');

describe('the one-time stock recount (ADR 0028)', () => {
  let server;
  let base;
  let token;
  let userId;
  let customerId;
  const tag = `${Date.now() % 1000000}`;
  const P = {};   // products
  const O = {};   // orders
  const S = {};   // SIVs
  let list1;

  const stockOf = async (id) => Number(
    (await db.query('SELECT current_stock FROM products WHERE id = $1', [id])).rows[0].current_stock
  );
  const netOf = async (column, id, productId) => Number((await db.query(
    `SELECT COALESCE(SUM(delta), 0) AS n FROM inventory_audit_logs WHERE ${column} = $1 AND product_id = $2`,
    [id, productId]
  )).rows[0].n);
  const auditCount = async () => Number((await db.query('SELECT COUNT(*) AS n FROM inventory_audit_logs')).rows[0].n);
  const stockSignature = async () => (await db.query(
    `SELECT COALESCE(string_agg(id || ':' || current_stock::text, ',' ORDER BY id), '') AS s FROM products`
  )).rows[0].s;

  async function api(endpoint, { method = 'GET', body } = {}) {
    const res = await fetch(`${base}${endpoint}`, {
      method,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  }

  async function product(name, stock) {
    const { rows: [p] } = await db.query(
      `INSERT INTO products (name, category, unit, sku, base_wholesale_price, current_stock)
       VALUES ($1, 'Test', 'case', $2, 100, $3) RETURNING id`,
      [`TEST_RECOUNT ${name} ${tag}`, `RC-${tag}-${name}`, stock]
    );
    return p.id;
  }

  // An order as the table holds it, moving no stock (what the old rule left behind).
  async function order(createdAt, status, lines) {
    const { rows: [o] } = await db.query(
      `INSERT INTO orders (customer_id, status, order_type, total_amount, created_at, created_by)
       VALUES ($1, $2, 'delivery', 0, $3::timestamptz, $4) RETURNING id`,
      [customerId, status, createdAt, userId]
    );
    for (const [productId, qty] of lines) {
      await db.query(
        'INSERT INTO order_items (order_id, product_id, quantity, unit_price) VALUES ($1, $2, $3, 100)',
        [o.id, productId, qty]
      );
    }
    return o.id;
  }

  // An SIV as the table holds it, adding no stock (the staging copies of Dec 16).
  async function siv(receivedAt, lines, { voided = false } = {}) {
    const { rows: [d] } = await db.query(
      `INSERT INTO supplier_deliveries (supplier_name, received_at, voided_at)
       VALUES ('TEST_RECOUNT supplier', $1::timestamptz, $2) RETURNING id`,
      [receivedAt, voided ? new Date() : null]
    );
    for (const [productId, qty] of lines) {
      await db.query(
        'INSERT INTO supplier_delivery_items (delivery_id, product_id, quantity_received) VALUES ($1, $2, $3)',
        [d.id, productId, qty]
      );
    }
    return d.id;
  }

  // A movement already logged against an order or an SIV, with the count moved to match.
  async function moved(productId, { orderId = null, deliveryId = null, delta }) {
    await db.query('UPDATE products SET current_stock = current_stock + $2 WHERE id = $1', [productId, delta]);
    await db.query(
      `INSERT INTO inventory_audit_logs
         (product_id, action_type, field_changed, previous_value, new_value, delta, reason,
          performed_by, related_order_id, related_delivery_id)
       VALUES ($1, $2, 'current_stock', '0', '0', $3, 'TEST earlier movement', $4, $5, $6)`,
      [productId, deliveryId ? 'restock' : 'order_fulfillment', delta, userId, orderId, deliveryId]
    );
  }

  async function run(opts) {
    const client = await recount.connect(process.env.DATABASE_URL);
    try {
      return await recount.runRecount({ client, ...opts });
    } finally {
      await client.end();
    }
  }
  async function undo(list, write) {
    const client = await recount.connect(process.env.DATABASE_URL);
    try {
      return await recount.runUndo({ client, list, write });
    } finally {
      await client.end();
    }
  }

  before(async () => {
    const { rows: [u] } = await db.query(
      `SELECT id, email, full_name, role FROM users WHERE role = 'admin' AND is_active = TRUE LIMIT 1`
    );
    userId = u.id;
    token = jwt.sign({ id: u.id, email: u.email, role: u.role, full_name: u.full_name }, process.env.JWT_SECRET);
    ({ rows: [{ id: customerId }] } = await db.query(
      `INSERT INTO customers (name, customer_type) VALUES ($1, 'regular') RETURNING id`, [`TEST_RECOUNT ${tag}`]
    ));

    const app = express();
    app.use(express.json());
    app.use(cookieParser());
    app.use('/api/v1/orders', orderRoutes);
    app.use('/api/v1/incoming', incomingRoutes);
    app.use(errorHandler);
    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, resolve));
    base = `http://localhost:${server.address().port}/api/v1`;

    // Counts that mean nothing any more: the recount sets them from the start.
    P.a = await product('A', 777);
    P.b = await product('B', 12.5);
    P.c = await product('C', -3);
    P.d = await product('D', 0); // nothing since the start touches it

    // Before the start: a November SIV entered on production (it added stock), and an
    // order dispatched under ADR 0012. Neither counts, whatever history they hold.
    S.nov = await siv('2026-11-27T00:00:00Z', [[P.a, 10]]);
    await moved(P.a, { deliveryId: S.nov, delta: 10 });
    O.early = await order('2026-12-06T23:59:59+08:00', 'in_transit', [[P.a, 4]]);
    await moved(P.a, { orderId: O.early, delta: -4 });

    // Since the start.
    S.copied = await siv('2026-12-07T00:00:00+08:00', [[P.a, 20], [P.b, 5.5]]);  // no history (staging copy)
    S.entered = await siv('2026-12-09T00:00:00Z', [[P.a, 7]]);                   // entered on production: has history
    await moved(P.a, { deliveryId: S.entered, delta: 7 });
    S.voided = await siv('2026-12-10T00:00:00Z', [[P.a, 40]], { voided: true }); // voided: adds nothing
    await moved(P.a, { deliveryId: S.voided, delta: 40 });
    await moved(P.a, { deliveryId: S.voided, delta: -40 });

    O.pending = await order('2026-12-08T09:00:00+08:00', 'pending', [[P.a, 3], [P.b, 1.5]]); // no history
    O.dispatched = await order('2026-12-08T10:00:00+08:00', 'in_transit', [[P.a, 2]]);       // has history
    await moved(P.a, { orderId: O.dispatched, delta: -2 });
    O.partial = await order('2026-12-11T10:00:00+08:00', 'pending', [[P.b, 10]]);            // history short of it
    await moved(P.b, { orderId: O.partial, delta: -4 });
    O.cancelled = await order('2026-12-09T10:00:00+08:00', 'cancelled', [[P.a, 50]]);
    O.draft = await order('2026-12-10T10:00:00+08:00', 'draft', [[P.a, 100]]);

    // An order saved through the route under the new rule (already took its stock).
    const saved = await api('/orders', { method: 'POST', body: {
      customer_id: customerId, items: [{ product_id: P.c, quantity: 6, unit_price: 100 }],
    } });
    assert.equal(saved.status, 201);
    O.saved = saved.body.id;
  });

  after(async () => {
    if (server) await new Promise((resolve) => server.close(resolve));
  });

  // 500 + in − out, worked out by hand from the fixtures above.
  const EXPECTED = () => ({
    [P.a]: 500 + (20 + 7) - (3 + 2),
    [P.b]: 500 + 5.5 - (1.5 + 10),
    [P.c]: 500 - 6,
    [P.d]: 500,
  });

  it('a report-only run reports every count and its parts, and writes nothing', async () => {
    const rows = await auditCount();
    const sig = await stockSignature();
    const out = await run({ write: false });
    assert.equal(out.written, false);
    assert.equal(await auditCount(), rows);
    assert.equal(await stockSignature(), sig);

    const byId = new Map(out.plan.products.map((p) => [p.id, p]));
    assert.deepEqual(
      [byId.get(P.a).final, byId.get(P.a).cases_in, byId.get(P.a).stock_out, byId.get(P.a).before],
      ['522', '27', '5', String(777 + 10 - 4 + 7 - 2)]
    );
    assert.deepEqual([byId.get(P.b).final, byId.get(P.b).cases_in, byId.get(P.b).stock_out], ['494', '5.5', '11.5']);
    assert.deepEqual([byId.get(P.c).final, byId.get(P.c).stock_out], ['494', '6']);
    assert.equal(byId.get(P.d).final, '500');
    const text = recount.report(out.plan);
    assert.match(text, /count = 500 \+ cases in - stock out/);
    assert.match(text, /Totals: \d+ products/);
  });

  it('the write sets every count to 500 + in − out, with rows linked to their order or SIV', async () => {
    let written = null;
    const out = await run({ write: true, onList: async (l) => { written = l; } });
    assert.equal(out.written, true);
    list1 = written;
    assert.equal(list1.tool, 'recount-stock');
    assert.equal(list1.committed, true);

    for (const [id, want] of Object.entries(EXPECTED())) assert.equal(await stockOf(Number(id)), want, `product ${id}`);

    // Every product in the database, checked by an independent query: 500 + in − out.
    const { rows: wrong } = await db.query(
      `WITH ins AS (
         SELECT i.product_id, SUM(i.quantity_received) AS q FROM supplier_delivery_items i
           JOIN supplier_deliveries d ON d.id = i.delivery_id
          WHERE d.received_at >= '2026-12-07T00:00:00+08:00' AND d.voided_at IS NULL GROUP BY 1),
       outs AS (
         SELECT oi.product_id, SUM(oi.quantity) AS q FROM order_items oi
           JOIN orders o ON o.id = oi.order_id
          WHERE o.created_at >= '2026-12-07T00:00:00+08:00' AND o.status NOT IN ('draft', 'cancelled') GROUP BY 1)
       SELECT p.id FROM products p LEFT JOIN ins ON ins.product_id = p.id LEFT JOIN outs ON outs.product_id = p.id
        WHERE p.current_stock <> 500 + COALESCE(ins.q, 0) - COALESCE(outs.q, 0)`
    );
    assert.deepEqual(wrong, [], 'every product is 500 + in − out');

    // The rows: one at the start per product, one per order/SIV still short of its stock.
    const added = (pid) => list1.rows_added.filter((r) => r.product_id === pid);
    const startRow = (pid) => added(pid).find((r) => !r.related_order_id && !r.related_delivery_id);
    for (const pid of [P.a, P.b, P.c, P.d]) {
      assert.ok(startRow(pid), `a start row for ${pid}`);
      assert.equal(new Date(startRow(pid).created_at).toISOString(), '2026-12-06T16:00:00.000Z');
    }
    const linked = (pid) => added(pid).filter((r) => r.related_order_id || r.related_delivery_id)
      .map((r) => [r.related_order_id || `siv${r.related_delivery_id}`, Number(r.delta)])
      .sort((x, y) => String(x[0]).localeCompare(String(y[0])));
    assert.deepEqual(linked(P.a), [[O.pending, -3], [`siv${S.copied}`, 20]].sort((x, y) => String(x[0]).localeCompare(String(y[0]))),
      'the entered SIV and the dispatched order already moved their stock: not counted twice');
    assert.deepEqual(linked(P.b).sort(), [[O.partial, -6], [O.pending, -1.5], [`siv${S.copied}`, 5.5]].sort());
    assert.deepEqual(linked(P.c), [], 'the order saved under the new rule needs nothing');
    const { rows: [pendingRow] } = await db.query(
      `SELECT created_at, action_type FROM inventory_audit_logs WHERE id = $1`,
      [added(P.a).find((r) => r.related_order_id === O.pending).id]
    );
    assert.equal(pendingRow.created_at.toISOString(), '2026-12-08T01:00:00.000Z', 'at the order\'s own date');
    assert.equal(pendingRow.action_type, 'order_fulfillment');

    // Each order's and SIV's own history now adds up to exactly its stock.
    assert.equal(await netOf('related_order_id', O.pending, P.a), -3);
    assert.equal(await netOf('related_order_id', O.partial, P.b), -10);
    assert.equal(await netOf('related_delivery_id', S.copied, P.b), 5.5);
    assert.equal(await netOf('related_delivery_id', S.voided, P.a), 0);
    assert.equal(await netOf('related_order_id', O.cancelled, P.a), 0);

    // The list names every count it changed, with the count before.
    const changed = list1.counts_changed.find((c) => c.product_id === P.a);
    assert.deepEqual(changed, { product_id: P.a, before: String(777 + 10 - 4 + 7 - 2), after: '522' });
  });

  it('a second run changes nothing', async () => {
    const rows = await auditCount();
    const sig = await stockSignature();
    let list = null;
    const out = await run({ write: true, onList: async (l) => { list = l; } });
    assert.deepEqual(list.rows_added, []);
    assert.deepEqual(list.counts_changed, []);
    assert.equal(out.plan.totals.rows, 0);
    assert.equal(await auditCount(), rows);
    assert.equal(await stockSignature(), sig);
  });

  it('the list undoes the run, once, and the recount can then be written again', async () => {
    const preview = await undo(list1, false);
    assert.equal(preview.written, false);
    assert.equal((await undo(list1, true)).written, true);
    const before = Object.fromEntries(list1.counts_changed.map((c) => [c.product_id, Number(c.before)]));
    assert.equal(await stockOf(P.a), before[P.a]);
    assert.equal(await stockOf(P.b), before[P.b]);
    assert.equal(await netOf('related_order_id', O.pending, P.a), 0, 'its own history is back to what it was');
    assert.equal(await netOf('related_order_id', O.partial, P.b), -4);

    const again = await undo(list1, true);
    assert.equal(again.rows, 0, 'a row already undone is skipped');
    assert.equal(await stockOf(P.a), before[P.a]);

    const rewritten = await run({ write: true, onList: async () => {} });
    assert.equal(rewritten.written, true);
    for (const [id, want] of Object.entries(EXPECTED())) assert.equal(await stockOf(Number(id)), want, `product ${id}`);
  });

  it('after the recount, cancelling an order and voiding an SIV move exactly their own stock', async () => {
    assert.equal((await api(`/orders/${O.pending}/status`, { method: 'POST', body: { status: 'cancelled' } })).status, 200);
    assert.deepEqual([await stockOf(P.a), await stockOf(P.b)], [522 + 3, 494 + 1.5]);

    assert.equal((await api(`/orders/${O.dispatched}/status`, { method: 'POST', body: { status: 'cancelled' } })).status, 200);
    assert.equal(await stockOf(P.a), 525 + 2);

    assert.equal((await api(`/incoming/${S.copied}`, { method: 'DELETE' })).status, 204);
    assert.deepEqual([await stockOf(P.a), await stockOf(P.b)], [527 - 20, 495.5 - 5.5]);

    // Before the start: nothing, whatever history they hold.
    assert.equal((await api(`/incoming/${S.nov}`, { method: 'DELETE' })).status, 204);
    assert.equal((await api(`/orders/${O.early}/status`, { method: 'POST', body: { status: 'cancelled' } })).status, 200);
    assert.equal(await stockOf(P.a), 507);
  });

  it('the write waits for an order being saved at the same moment, and counts it', async () => {
    const pid = await product('E', 1);
    const saver = await db.connect();
    let done = false;
    try {
      await saver.query('BEGIN');
      const { rows: [o] } = await saver.query(
        `INSERT INTO orders (customer_id, status, order_type, total_amount, created_by)
         VALUES ($1, 'pending', 'delivery', 0, $2) RETURNING id`, [customerId, userId]
      );
      await saver.query(
        'INSERT INTO order_items (order_id, product_id, quantity, unit_price) VALUES ($1, $2, 4, 100)', [o.id, pid]
      );
      const pending = run({ write: true, onList: async () => {} }).then((r) => { done = true; return r; });
      await new Promise((r) => setTimeout(r, 400));
      assert.equal(done, false, 'the recount waits for the open save');
      await saver.query('COMMIT');
      await pending;
    } finally {
      saver.release();
    }
    assert.equal(await stockOf(pid), 496, 'the order saved meanwhile is counted');
  });

  it('a cancel and an edit that start while the write holds its locks wait, then work from the history it wrote', async () => {
    // Both orders were saved since the start with no history (the old rule moved none).
    // By the rule, 500 − every uncancelled order's stock: the cancelled one counts for
    // nothing and the edited one for its new 5, so 495, with each order's own history at
    // what it now takes (0 and −5).
    const pid = await product('F', 1);
    const cancelled = await order('2026-12-08T03:00:00Z', 'pending', [[pid, 3]]);
    const edited = await order('2026-12-08T04:00:00Z', 'pending', [[pid, 2]]);
    const client = await recount.connect(process.env.DATABASE_URL);
    let during = null;
    const pausedAfterLocking = {
      query: async (...args) => {
        const out = await client.query(...args);
        if (!during && /^\s*LOCK TABLE/i.test(String(args[0]))) {
          during = [
            api(`/orders/${cancelled}/status`, { method: 'POST', body: { status: 'cancelled' } }),
            api(`/orders/${edited}`, { method: 'PATCH', body: { items: [{ product_id: pid, quantity: 5, unit_price: 100 }] } }),
          ];
          await new Promise((r) => setTimeout(r, 400));
        }
        return out;
      },
    };
    try {
      await recount.runRecount({ client: pausedAfterLocking, write: true, onList: async () => {} });
    } finally {
      await client.end();
    }
    assert.ok(during, 'the cancel and the edit started while the write held its locks');
    const [cancel, edit] = await Promise.all(during);
    assert.equal(cancel.status, 200, JSON.stringify(cancel.body));
    assert.equal(edit.status, 200, JSON.stringify(edit.body));
    assert.equal(await netOf('related_order_id', cancelled, pid), 0);
    assert.equal(await netOf('related_order_id', edited, pid), -5);
    assert.equal(await stockOf(pid), 495);
  });

  it('the command line needs the address, never prints it, and writes only with a list', () => {
    const env = { ...process.env, TARGET_DATABASE_URL: '' };
    assert.throws(() => execFileSync('node', [SCRIPT], { env, stdio: 'pipe' }), /TARGET_DATABASE_URL is required/);
    env.TARGET_DATABASE_URL = process.env.DATABASE_URL;
    assert.throws(() => execFileSync('node', [SCRIPT, '--write'], { env, stdio: 'pipe' }), /--write needs --list/);
    const out = execFileSync('node', [SCRIPT], { env, stdio: 'pipe' }).toString();
    assert.match(out, /Nothing was written/);
    assert.equal(out.includes(process.env.DATABASE_URL), false);
    assert.equal(out.includes(new URL(process.env.DATABASE_URL).host), false);
  });

  it('exact decimals: no float dust in a sum', () => {
    const { dec, text } = recount;
    assert.equal(text(dec('0.1') + dec('0.2')), '0.3');
    assert.equal(text(dec('-0.30000000000000004') + dec('0.3')), '-0.00000000000000004');
    assert.equal(text(dec('500') - dec('12.50')), '487.5');
  });
});
