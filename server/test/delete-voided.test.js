// Deleting a voided SIV or a voided truckload for good (migrations 065, 073,
// lib/deleteForGood.js): only a voided record, everything still in it goes, stock and
// the stock history stay — every row untouched, still pointing at its SIV, whose header
// stays behind as a tombstone shown nowhere — one activity-log line is appended, the
// second reader's spending total does not move.
//
// Every number here is invented. Nothing comes from a real paper.
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const express = require('express');
const cookieParser = require('cookie-parser');
const jwt = require('jsonwebtoken');
const http = require('node:http');

process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgresql://localhost/leyble_hub';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret-key-32-chars-minimum!!';

const db = require('../src/db');
const incomingRoutes = require('../src/routes/incoming');
const { errorHandler } = require('../src/middleware/errorHandler');
const spending = require('../src/lib/secondReader/spending');

const migration = (f) => fs.readFileSync(path.join(__dirname, '../db/migrations', f), 'utf8');
const MIGRATION_065 = migration('065_delete_voided_for_good.sql');
const MIGRATION_073 = migration('073_keep_stock_history_links.sql');

describe('deleting a voided record for good', () => {
  let server;
  let baseUrl;
  let authToken;
  let userId;
  const productIds = [];
  const deliveryIds = new Set();
  const truckloadIds = new Set();
  const photoIds = new Set();
  const callIds = new Set();
  const stamp = Date.now() % 1_000_000_000;
  let seq = 0;
  const nextNo = (prefix) => `${prefix}${stamp}${String(++seq).padStart(3, '0')}`;
  const art = () => `8${stamp % 100000}${String(++seq).padStart(3, '0')}`;

  before(async () => {
    const { rows: [admin] } = await db.query(
      `SELECT id, email, full_name, role FROM users WHERE email = 'alvin@leyblestore.com' LIMIT 1`
    );
    userId = admin.id;
    authToken = jwt.sign(
      { id: admin.id, email: admin.email, role: admin.role, full_name: admin.full_name },
      process.env.JWT_SECRET
    );
    for (const name of ['TEST_DEL_A', 'TEST_DEL_B']) {
      const { rows: [p] } = await db.query(
        `INSERT INTO products (name, category, unit, sku, base_wholesale_price, deposit_fee, current_stock, is_active)
         VALUES ($1, 'Softdrinks', 'case', $2, 100, 0, 100, TRUE) RETURNING id`,
        [name, `${name}_${stamp}`]
      );
      productIds.push(p.id);
    }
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
    if (server) await new Promise((resolve) => server.close(resolve));
    const dIds = [...deliveryIds];
    const tIds = [...truckloadIds];
    await db.query('DELETE FROM second_reader_calls WHERE id = ANY($1::int[])', [[...callIds]]);
    await db.query('DELETE FROM paper_photos WHERE id = ANY($1::int[])', [[...photoIds]]);
    await db.query('DELETE FROM supplier_article_matches WHERE product_id = ANY($1::int[])', [productIds]);
    await db.query('DELETE FROM inventory_audit_logs WHERE product_id = ANY($1::int[])', [productIds]);
    await db.query("DELETE FROM activity_logs WHERE entity_type = 'delivery' AND entity_id = ANY($1::int[])", [dIds]);
    await db.query("DELETE FROM activity_logs WHERE entity_type = 'truckload' AND entity_id = ANY($1::int[])", [tIds]);
    await db.query('DELETE FROM supplier_deliveries WHERE id = ANY($1::int[])', [dIds]);
    await db.query('DELETE FROM supplier_load_manifests WHERE truckload_id = ANY($1::int[])', [tIds]);
    await db.query('DELETE FROM supplier_truckload_keys WHERE truckload_id = ANY($1::int[])', [tIds]);
    await db.query('DELETE FROM supplier_truckloads WHERE id = ANY($1::int[])', [tIds]);
    await db.query('DELETE FROM products WHERE id = ANY($1::int[])', [productIds]);
  });

  async function call(p, { method = 'GET', body } = {}) {
    const res = await fetch(`${baseUrl}${p}`, {
      method,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${authToken}` },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const json = res.status === 204 ? null : await res.json();
    return { status: res.status, body: json };
  }
  const track = (r) => {
    if (r.body?.id && r.body.delivery_no !== undefined) deliveryIds.add(r.body.id);
    if (r.body?.truckload_id) truckloadIds.add(r.body.truckload_id);
    return r;
  };
  const postSiv = async (body) => track(await call('/incoming', { method: 'POST', body }));
  const postManifest = async (body) => track(await call('/incoming/manifests', { method: 'POST', body }));
  const stock = async (id) => Number((await db.query('SELECT current_stock FROM products WHERE id = $1', [id])).rows[0].current_stock);
  const count = async (sql, params) => (await db.query(sql, params)).rows[0].n;

  const siv = (over = {}) => ({
    supplier_name: 'Coca-Cola',
    delivery_no: nextNo('7'),
    received_at: '2026-12-09',
    containers_amount: '0.00',
    ...over,
  });

  // A manifest and two SIVs on one truck, the way the screen enters them.
  async function enterTruck() {
    const ship = nextNo('5');
    const [a1, a2] = [art(), art()];
    const m = await postManifest({
      shipment_no: ship, delivery_date: '2026-12-08', printed_total_cases: 160, received_at: '2026-12-09',
      lines: [{ article_no: a1, cases: 120 }, { article_no: a2, cases: 40 }],
    });
    assert.equal(m.status, 201, JSON.stringify(m.body));
    const t = m.body.truckload_id;
    const s1 = await postSiv(siv({ truckload_id: t, load_no: ship,
      items: [{ product_id: productIds[0], article_no: a1, cases: 120, unit_price: '100.00' }] }));
    const s2 = await postSiv(siv({ truckload_id: t, load_no: ship,
      items: [{ product_id: productIds[1], article_no: a2, cases: 40, unit_price: '90.00' }] }));
    assert.equal(s1.status, 201, JSON.stringify(s1.body));
    assert.equal(s2.status, 201, JSON.stringify(s2.body));
    return { t, ship, manifestId: m.body.id, s1: s1.body, s2: s2.body };
  }

  // A photo kept on the server for an SIV page or a manifest page, with its bytes, and
  // one call to the second reader that cost something.
  async function keepPhoto({ deliveryId = null, truckloadId = null, kind = 'siv', cost = 0 }) {
    const bytes = crypto.randomBytes(64);
    const { rows: [p] } = await db.query(
      `INSERT INTO paper_photos (sha256, mime_type, size_bytes, kind, delivery_id, truckload_id, linked_at, created_by)
       VALUES ($1, 'image/jpeg', 64, $2, $3, $4, NOW(), $5) RETURNING id`,
      [crypto.createHash('sha256').update(bytes).digest('hex'), kind, deliveryId, truckloadId, userId]
    );
    photoIds.add(p.id);
    await db.query('INSERT INTO paper_photo_bytes (photo_id, bytes) VALUES ($1, $2)', [p.id, bytes]);
    if (cost) {
      const { rows: [c] } = await db.query(
        `INSERT INTO second_reader_calls (photo_id, reader, model, outcome, input_tokens, output_tokens, cost_usd, created_by)
         VALUES ($1, 'stand-in', 'test', 'read', 100, 50, $2, $3) RETURNING id`,
        [p.id, cost, userId]
      );
      callIds.add(c.id);
    }
    return p.id;
  }

  const voidSiv = async (id) => assert.equal((await call(`/incoming/${id}`, { method: 'DELETE' })).status, 204);
  const listRow = async (t) => (await call('/incoming/truckloads')).body.find((r) => r.id === t) || null;

  it('a voided truckload goes with its voided SIVs, their lines, photos and its manifest', async () => {
    const before = [await stock(productIds[0]), await stock(productIds[1])];
    const { t, ship, manifestId, s1, s2 } = await enterTruck();
    const sivPhoto = await keepPhoto({ deliveryId: s1.id, cost: 0.25 });
    const manifestPhoto = await keepPhoto({ truckloadId: t, kind: 'manifest', cost: 0.5 });
    await voidSiv(s1.id);
    await voidSiv(s2.id);
    const voided = await call(`/incoming/truckloads/${t}/void`, { method: 'POST' });
    assert.equal(voided.status, 200, JSON.stringify(voided.body));
    const afterVoid = [await stock(productIds[0]), await stock(productIds[1])];
    assert.deepEqual(afterVoid, before, 'voiding took the stock back');
    const stockRows = await count(
      'SELECT COUNT(*)::int AS n FROM inventory_audit_logs WHERE related_delivery_id = ANY($1::int[])', [[s1.id, s2.id]]);
    assert.ok(stockRows >= 4, 'each SIV added stock and its void took it back');
    const { rows: historyBefore } = await db.query(
      `SELECT id, related_delivery_id, reason, delta FROM inventory_audit_logs
        WHERE related_delivery_id = ANY($1::int[]) ORDER BY id`, [[s1.id, s2.id]]);
    const spent = await spending.spentThisMonth(db);

    const del = await call(`/incoming/truckloads/${t}`, { method: 'DELETE' });
    assert.equal(del.status, 200, JSON.stringify(del.body));
    assert.equal(del.body.deleted, true);
    assert.deepEqual(del.body.siv_ids, [s1.id, s2.id]);

    const gone = async (table, col, ids) => assert.equal(
      await count(`SELECT COUNT(*)::int AS n FROM ${table} WHERE ${col} = ANY($1::int[])`, [ids]), 0, `${table} emptied`);
    await gone('supplier_truckloads', 'id', [t]);
    await gone('supplier_delivery_items', 'delivery_id', [s1.id, s2.id]);
    const { rows: tombs } = await db.query(
      'SELECT id, truckload_id, deleted_at, deleted_by FROM supplier_deliveries WHERE id = ANY($1::int[]) ORDER BY id', [[s1.id, s2.id]]);
    assert.equal(tombs.length, 2, 'each SIV header stays behind as a tombstone');
    assert.ok(tombs.every((d) => d.truckload_id === null && d.deleted_at && d.deleted_by === userId));
    for (const s of [s1, s2]) assert.equal((await call(`/incoming/${s.id}`)).status, 404, 'shown nowhere');
    await gone('supplier_load_manifests', 'truckload_id', [t]);
    await gone('supplier_load_manifest_lines', 'manifest_id', [manifestId]);
    await gone('supplier_truckload_keys', 'truckload_id', [t]);
    await gone('paper_photos', 'id', [sivPhoto, manifestPhoto]);
    await gone('paper_photo_bytes', 'photo_id', [sivPhoto, manifestPhoto]);
    assert.equal((await call(`/incoming/truckloads/${t}`)).status, 404);
    assert.equal(await listRow(t), null, 'gone from the list every device reads');

    // Stock unchanged; the stock history kept, every row exactly as written, still
    // pointing at its SIV (inventory_audit_logs is append-only).
    assert.deepEqual([await stock(productIds[0]), await stock(productIds[1])], afterVoid);
    const { rows: kept } = await db.query(
      `SELECT id, related_delivery_id, reason, delta FROM inventory_audit_logs
        WHERE related_delivery_id = ANY($1::int[]) ORDER BY id`, [[s1.id, s2.id]]);
    assert.deepEqual(kept, historyBefore, 'no stock-history row removed or changed');
    assert.equal(kept.length, stockRows, 'every row still points at its SIV');

    // One activity-log line, naming it and who; the lines written before are kept.
    const { rows: logs } = await db.query(
      `SELECT action, summary, performed_by FROM activity_logs
        WHERE entity_type = 'truckload' AND entity_id = $1 ORDER BY id`, [t]);
    const last = logs.at(-1);
    assert.equal(last.action, 'deleted');
    assert.equal(last.performed_by, userId);
    assert.match(last.summary, new RegExp(`Load No ${ship}`));
    assert.match(last.summary, new RegExp(`SIV ${s1.delivery_no}`));
    assert.match(last.summary, new RegExp(`Shipment ${ship}`));
    assert.equal(logs.filter((l) => l.action === 'deleted').length, 1);
    assert.ok(logs.some((l) => l.action === 'voided'), 'what was written before stays');

    // The reader's calls keep their cost; only the photo link goes.
    const { rows: calls } = await db.query('SELECT photo_id, cost_usd FROM second_reader_calls WHERE id = ANY($1::int[])', [[...callIds]]);
    assert.equal(calls.length, 2);
    assert.ok(calls.every((c) => c.photo_id === null));
    assert.equal(await spending.spentThisMonth(db), spent, 'the monthly spending total is unchanged');
  });

  it('a voided SIV in a live truckload goes alone; the truckload keeps a line naming it', async () => {
    const { t, s1, s2 } = await enterTruck();
    const sivPhoto = await keepPhoto({ deliveryId: s1.id });
    const livePhoto = await keepPhoto({ deliveryId: s2.id });
    await voidSiv(s1.id);
    assert.deepEqual((await listRow(t)).voided_siv_ids, [s1.id]);
    const stockBefore = [await stock(productIds[0]), await stock(productIds[1])];

    const del = await call(`/incoming/sivs/${s1.id}`, { method: 'DELETE' });
    assert.equal(del.status, 200, JSON.stringify(del.body));
    assert.equal(del.body.truckload_id, t);

    assert.equal(await count('SELECT COUNT(*)::int AS n FROM supplier_delivery_items WHERE delivery_id = $1', [s1.id]), 0);
    assert.equal((await call(`/incoming/${s1.id}`)).status, 404, 'its tombstone is shown nowhere');
    assert.equal((await call(`/incoming/sivs/${s1.id}`, { method: 'DELETE' })).status, 404, 'deleted once only');
    assert.ok(await count('SELECT COUNT(*)::int AS n FROM inventory_audit_logs WHERE related_delivery_id = $1', [s1.id]) >= 2,
      'its stock history still points at it');
    assert.equal(await count('SELECT COUNT(*)::int AS n FROM paper_photos WHERE id = $1', [sivPhoto]), 0);
    assert.equal(await count('SELECT COUNT(*)::int AS n FROM paper_photos WHERE id = $1', [livePhoto]), 1, 'the live SIV keeps its photo');
    assert.deepEqual([await stock(productIds[0]), await stock(productIds[1])], stockBefore, 'stock unchanged');

    const d = (await call(`/incoming/truckloads/${t}`)).body;
    assert.equal(d.status, 'incomplete');
    assert.deepEqual(d.sivs.map((s) => s.id), [s2.id]);
    assert.deepEqual(d.voided_sivs, []);
    assert.ok(d.manifest, 'its manifest stays');
    assert.equal(d.history.at(-1).action, 'siv_deleted');
    assert.equal(d.history.at(-1).summary, `SIV ${s1.delivery_no} deleted for good`);
    assert.deepEqual((await listRow(t)).voided_siv_ids, [], 'the list no longer names it');
  });

  it('a live SIV or a live truckload is refused, and nothing changes', async () => {
    const { t, s1 } = await enterTruck();
    const sivNo = await call(`/incoming/sivs/${s1.id}`, { method: 'DELETE' });
    assert.equal(sivNo.status, 409);
    assert.equal(sivNo.body.code, 'not_voided');
    const tNo = await call(`/incoming/truckloads/${t}`, { method: 'DELETE' });
    assert.equal(tNo.status, 409);
    assert.equal(tNo.body.code, 'not_voided');
    const d = (await call(`/incoming/truckloads/${t}`)).body;
    assert.equal(d.sivs.length, 2);
    assert.ok(d.manifest);
    assert.ok(!d.history.some((h) => /deleted/.test(h.action)));
    assert.equal((await call('/incoming/sivs/999999999', { method: 'DELETE' })).status, 404);
    assert.equal((await call('/incoming/truckloads/999999999', { method: 'DELETE' })).status, 404);
  });

  it('a paper entered blind into a truckload deleted since is placed elsewhere, never refused', async () => {
    const { t, s1, s2 } = await enterTruck();
    await voidSiv(s1.id);
    await voidSiv(s2.id);
    await call(`/incoming/truckloads/${t}/void`, { method: 'POST' });
    assert.equal((await call(`/incoming/truckloads/${t}`, { method: 'DELETE' })).status, 200);
    const late = await postSiv(siv({ truckload_id: t, load_no: nextNo('4'),
      items: [{ product_id: productIds[0], article_no: art(), cases: 1, unit_price: '100.00' }] }));
    assert.equal(late.status, 201, JSON.stringify(late.body));
    assert.notEqual(late.body.truckload_id, t);
  });

  it('migrations 065 then 073 run twice and leave the stock history refusing a delete', async () => {
    await db.query(MIGRATION_065);
    await db.query(MIGRATION_073);
    await db.query(MIGRATION_073);
    const { rows: [fk] } = await db.query(
      `SELECT confdeltype FROM pg_constraint WHERE conname = 'inventory_audit_logs_related_delivery_id_fkey'`);
    assert.equal(fk.confdeltype, 'a', 'NO ACTION: the database never rewrites a stock-history row');
  });

  it('the database refuses to remove an SIV header the stock history points at', async () => {
    const { s1 } = await enterTruck();
    await voidSiv(s1.id);
    await assert.rejects(db.query('DELETE FROM supplier_deliveries WHERE id = $1', [s1.id]), { code: '23503' });
  });
});
