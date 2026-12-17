// The truckload is the Incoming entry (migration 054): one truck, at most one load
// manifest, and its SIVs.
//
// Every number here is invented. Nothing comes from a real paper.
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const express = require('express');
const cookieParser = require('cookie-parser');
const jwt = require('jsonwebtoken');
const http = require('node:http');

process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgresql://localhost/leyble_hub';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret-key-32-chars-minimum!!';

const db = require('../src/db');
const incomingRoutes = require('../src/routes/incoming');
const { errorHandler } = require('../src/middleware/errorHandler');
const serverCheck = require('../src/lib/truckloadCheck');

const MIGRATION = fs.readFileSync(path.join(__dirname, '../db/migrations/054_truckloads.sql'), 'utf8');

// ── The papers check — pure, both mirrors ─────────────────────────────────────

async function clientCheck() {
  return import(pathToFileURL(path.join(__dirname, '../../client/src/utils/truckloadCheck.js')).href);
}

describe('the papers check — manifest against SIVs, both mirrors', () => {
  // The spec's own example: manifest 900001 ×120 and 900002 ×40; SIV A has 900001 ×120,
  // SIV B has 900002 ×30.
  const example = {
    manifest: { shipment_no: '51001', lines: [
      { article_no: '900001', description: 'Test cola 1L', cases: 120 },
      { article_no: '900002', description: 'Test lemon 1L', cases: 40 },
    ] },
    sivs: [
      { id: 1, delivery_no: 'A', load_no: '0051001', items: [{ article_no: '900001', cases: 120 }] },
      { id: 2, delivery_no: 'B', load_no: '51001', items: [{ article_no: '900002', cases: 30, bo_cases: 5 }] },
    ],
  };

  it('one product agrees, one is short — and the two mirrors say the same', async () => {
    const client = await clientCheck();
    for (const impl of [serverCheck, client]) {
      const c = impl.computeTruckloadCheck(example);
      assert.equal(c.rows[0].state, 'agree');
      assert.equal(impl.describeCheckRow(c.rows[0]), 'Manifest 120 · SIVs 120');
      assert.equal(c.rows[1].state, 'short');
      assert.equal(impl.describeCheckRow(c.rows[1]), 'Manifest 40 · SIVs 30 · 10 short');
      assert.deepEqual(c.extra, []);
      assert.deepEqual(c.loadNoDiffers, [], 'leading zeros are ignored');
      assert.equal(c.allAgree, false);
      assert.deepEqual(impl.describeGaps(c), ['900002: Manifest 40 · SIVs 30 · 10 short']);
    }
  });

  it('cases are the ones printed on the SIV, before BO and Cancelled; agreement ticks', async () => {
    const client = await clientCheck();
    for (const impl of [serverCheck, client]) {
      const c = impl.computeTruckloadCheck({
        ...example,
        sivs: [...example.sivs, { id: 3, delivery_no: 'C', items: [{ article_no: '0900002', cases: 10 }] }],
      });
      assert.equal(c.rows[1].sivs, 40);
      assert.equal(c.allAgree, true);
      assert.deepEqual(impl.describeGaps(c), []);
    }
  });

  it('lists an article on an SIV the manifest lacks, a Load No that differs, and no manifest', async () => {
    const client = await clientCheck();
    for (const impl of [serverCheck, client]) {
      const c = impl.computeTruckloadCheck({
        ...example,
        sivs: [...example.sivs, { id: 4, delivery_no: 'D', load_no: '51002', items: [{ article_no: '900003', cases: 12 }] }],
      });
      assert.equal(c.extra.length, 1);
      assert.equal(c.extra[0].article_no, '900003');
      assert.equal(c.loadNoDiffers.length, 1);
      const gaps = impl.describeGaps(c);
      assert.ok(gaps.includes('900003: on an SIV, not on the manifest (12 cases)'));
      assert.ok(gaps.includes('SIV D: Load No 51002 differs from the Shipment Number'));

      const none = impl.computeTruckloadCheck({ manifest: null, sivs: example.sivs });
      assert.equal(none.hasManifest, false);
      assert.ok(impl.describeGaps(none).includes('No load manifest'));
      assert.equal(impl.computeTruckloadCheck({ manifest: example.manifest, sivs: [{ id: 9, items: [{ article_no: '900001', cases: 1 }] }] })
        .extra.length, 0);
    }
  });
});

// ── Migration 054 on rows that already exist ──────────────────────────────────

describe('migration 054 on existing rows', () => {
  it('groups by Load No, keeps every other row alone, includes voided and pre-SIV rows, and runs twice', async () => {
    const client = await db.connect();
    const stamp = Date.now() % 1_000_000;
    try {
      await client.query('BEGIN');
      // Put the table back the way piece 1 left it for rows inserted here: no truckload.
      await client.query('ALTER TABLE supplier_deliveries DISABLE TRIGGER supplier_deliveries_place_in_truckload');
      await client.query('ALTER TABLE supplier_deliveries ALTER COLUMN truckload_id DROP NOT NULL');
      await client.query('ALTER TABLE supplier_deliveries DROP CONSTRAINT IF EXISTS supplier_deliveries_truckload_unless_deleted');
      const ins = async (deliveryNo, loadNo, receivedAt, voided = false) => {
        const { rows: [r] } = await client.query(
          `INSERT INTO supplier_deliveries (supplier_name, received_at, delivery_no, load_no, voided_at)
           VALUES ('Coca-Cola', $1, $2, $3, CASE WHEN $4 THEN NOW() END) RETURNING id`,
          [receivedAt, deliveryNo, loadNo, voided]
        );
        return r.id;
      };
      const a = await ins(`M${stamp}1`, `00${stamp}`, '2026-12-02');
      const b = await ins(`M${stamp}2`, `${stamp}`, '2026-12-01');
      const v = await ins(`M${stamp}3`, `${stamp}`, '2026-12-02', true);
      const alone = await ins(`M${stamp}4`, null, '2026-12-03');
      const preSiv = await ins(null, null, '2026-10-01');
      const allVoided = await ins(`M${stamp}5`, `9${stamp}`, '2026-12-04', true);

      await client.query(MIGRATION);
      const read = async () => (await client.query(
        `SELECT d.id, d.received_at::date::text AS siv_day, t.id AS t, t.status, t.received_at::date::text AS day
           FROM supplier_deliveries d JOIN supplier_truckloads t ON t.id = d.truckload_id
          WHERE d.id = ANY($1::int[])`,
        [[a, b, v, alone, preSiv, allVoided]]
      )).rows.reduce((m, r) => ({ ...m, [r.id]: r }), {});
      const first = await read();

      assert.equal(first[a].t, first[b].t, 'same Load No, leading zeros ignored: one truckload');
      assert.equal(first[v].t, first[a].t, 'a voided SIV stays with its truck');
      assert.equal(first[a].day, '2026-12-01', 'the truckload took the earliest day its SIVs said');
      assert.equal(first[a].siv_day, '2026-12-02', 'the stored SIV row keeps its own value');
      assert.equal(first[a].status, 'incomplete');
      assert.notEqual(first[alone].t, first[a].t);
      assert.notEqual(first[preSiv].t, first[alone].t, 'no Load No: a truckload of its own');
      assert.equal(first[allVoided].status, 'voided', 'a truck whose every SIV is voided is voided too');

      const { rows: [{ n: before }] } = await client.query('SELECT COUNT(*)::int AS n FROM supplier_truckloads');
      await client.query(MIGRATION);
      const { rows: [{ n: afterCount }] } = await client.query('SELECT COUNT(*)::int AS n FROM supplier_truckloads');
      assert.equal(afterCount, before, 'a second run adds nothing');
      assert.deepEqual(await read(), first, 'and moves nothing');
      const { rows: [col] } = await client.query(
        `SELECT is_nullable FROM information_schema.columns
          WHERE table_name = 'supplier_deliveries' AND column_name = 'truckload_id'`
      );
      assert.equal(col.is_nullable, 'NO', 'every SIV belongs to exactly one truckload');
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });
});

// ── The routes, against a real database ──────────────────────────────────────

describe('truckloads — routes', () => {
  let server;
  let baseUrl;
  let authToken;
  let userId;
  const productIds = [];
  const deliveryIds = new Set();
  const truckloadIds = new Set();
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
    for (const name of ['TEST_TL_A', 'TEST_TL_B']) {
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
    const { rows } = await db.query(
      'SELECT DISTINCT truckload_id FROM supplier_deliveries WHERE id = ANY($1::int[])', [dIds]
    );
    rows.forEach((r) => truckloadIds.add(r.truckload_id));
    const tIds = [...truckloadIds];
    await db.query('DELETE FROM supplier_article_matches WHERE product_id = ANY($1::int[])', [productIds]);
    await db.query('DELETE FROM inventory_audit_logs WHERE product_id = ANY($1::int[])', [productIds]);
    await db.query("DELETE FROM activity_logs WHERE entity_type = 'delivery' AND entity_id = ANY($1::int[])", [dIds]);
    await db.query("DELETE FROM activity_logs WHERE entity_type = 'truckload' AND entity_id = ANY($1::int[])", [tIds]);
    await db.query('DELETE FROM supplier_deliveries WHERE id = ANY($1::int[])', [dIds]);
    await db.query('DELETE FROM supplier_delivery_items WHERE product_id = ANY($1::int[])', [productIds]);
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
    if (r.body?.id && r.body.truckload_id !== undefined && r.body.delivery_no !== undefined) deliveryIds.add(r.body.id);
    if (r.body?.truckload_id) truckloadIds.add(r.body.truckload_id);
    return r;
  };
  const postSiv = async (body) => track(await call('/incoming', { method: 'POST', body }));
  const postManifest = async (body) => track(await call('/incoming/manifests', { method: 'POST', body }));
  const truckload = async (id) => (await call(`/incoming/truckloads/${id}`)).body;
  const stock = async (id) => Number((await db.query('SELECT current_stock FROM products WHERE id = $1', [id])).rows[0].current_stock);

  const siv = (over = {}) => ({
    supplier_name: 'Coca-Cola',
    delivery_no: nextNo('7'),
    load_no: null,
    received_at: '2026-12-09',
    containers_amount: '0.00',
    items: [{ product_id: productIds[0], article_no: over._art || '900001', cases: 10, unit_price: '100.00' }],
    ...over,
  });
  const manifest = (over = {}) => ({
    shipment_no: nextNo('5'),
    delivery_date: '2026-12-08',
    printed_total_cases: 160,
    lines: [
      { article_no: '900001', description: 'Test cola 1L', cases: 120 },
      { article_no: '900002', description: 'Test lemon 1L', cases: 40 },
    ],
    ...over,
  });

  // A truckload entered the way the screen does it: a manifest, then two SIVs into it.
  async function enterTruck({ second = 30 } = {}) {
    const ship = nextNo('5');
    const a1 = art();
    const a2 = art();
    const m = await postManifest(manifest({
      shipment_no: ship, received_at: '2026-12-09',
      lines: [{ article_no: a1, cases: 120 }, { article_no: a2, cases: 40 }],
    }));
    assert.equal(m.status, 201, JSON.stringify(m.body));
    const t = m.body.truckload_id;
    const s1 = await postSiv(siv({ truckload_id: t, load_no: `00${ship}`,
      items: [{ product_id: productIds[0], article_no: a1, cases: 120, unit_price: '100.00' }] }));
    const s2 = await postSiv(siv({ truckload_id: t, load_no: ship,
      items: [{ product_id: productIds[1], article_no: a2, cases: second, unit_price: '90.00' }] }));
    assert.equal(s1.status, 201, JSON.stringify(s1.body));
    assert.equal(s2.status, 201, JSON.stringify(s2.body));
    return { t, ship, a1, a2, manifestId: m.body.id, s1: s1.body, s2: s2.body };
  }

  async function confirm(t, accept = true) {
    return call(`/incoming/truckloads/${t}/confirm`, { method: 'POST', body: { accept_gaps: accept } });
  }
  const history = async (t) => (await truckload(t)).history;

  it('a truckload entered with a manifest and two SIVs, and its papers check', async () => {
    const before = [await stock(productIds[0]), await stock(productIds[1])];
    const { t, ship, a2 } = await enterTruck();
    const d = await truckload(t);
    assert.equal(d.status, 'incomplete');
    assert.equal(d.manifest.shipment_no, ship);
    assert.equal(d.manifest.printed_total_cases, 160);
    assert.equal(d.sivs.length, 2);
    assert.equal(dayOf(d.received_at), '2026-12-09');
    assert.ok(d.sivs.every((s) => dayOf(s.received_at) === '2026-12-09'), 'SIVs follow the truckload day');
    assert.equal(d.check.rows[0].state, 'agree');
    assert.equal(d.check.rows[1].state, 'short');
    assert.equal(d.check.rows[1].article_no, a2);
    assert.equal(await stock(productIds[0]), before[0] + 120, 'each SIV adds its stock at its own confirmation');
    assert.equal(await stock(productIds[1]), before[1] + 30);
    const actions = d.history.map((h) => h.action);
    assert.deepEqual(actions.slice(0, 2), ['created', 'manifest_added']);
    assert.equal(actions.filter((a) => a === 'siv_added').length, 2);

    const list = (await call(`/incoming/truckloads?q=${encodeURIComponent(d.sivs[0].delivery_no)}`)).body;
    assert.equal(list.length, 1, 'search by Delivery No finds the truckload');
    assert.equal(list[0].id, t);
    assert.equal(list[0].siv_count, 2);
    assert.equal(list[0].cases_total, 150);
    assert.equal(list[0].shipment_no, ship);
    const byLoad = (await call(`/incoming/truckloads?q=000${ship}`)).body;
    assert.ok(byLoad.some((r) => r.id === t), 'search by Load No, leading zeros ignored');
  });

  const dayOf = (v) => new Date(v).toISOString().slice(0, 10);

  it('confirming: gaps are shown and asked once more; confirmed with them kept in history', async () => {
    const { t } = await enterTruck();
    const asked = await confirm(t, false);
    assert.equal(asked.status, 409);
    assert.equal(asked.body.code, 'check_gaps');
    assert.equal(asked.body.gaps.length, 1);
    assert.match(asked.body.gaps[0], /Manifest 40 · SIVs 30 · 10 short/);

    const ok = await confirm(t, true);
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal(ok.body.status, 'complete');
    const h = ok.body.history.at(-1);
    assert.equal(h.action, 'confirmed');
    assert.match(h.summary, /differences accepted: .*10 short/);
  });

  it('confirming with no gaps needs no second answer', async () => {
    const { t } = await enterTruck({ second: 40 });
    const ok = await confirm(t, false);
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal(ok.body.status, 'complete');
    assert.match(ok.body.history.at(-1).summary, /agree/);
  });

  it('a change the check does not compare leaves it Complete: price, the day, notes, Shipment Number', async () => {
    const { t, s1, manifestId } = await enterTruck({ second: 40 });
    await confirm(t);
    const fix = await call(`/incoming/${s1.id}`, { method: 'PATCH', body: {
      ...siv(), delivery_no: s1.delivery_no, load_no: s1.load_no, notes: 'A note',
      items: [{ product_id: productIds[0], article_no: s1.items[0].article_no, cases: 120, unit_price: '101.00' }],
    } });
    assert.equal(fix.status, 200, JSON.stringify(fix.body));
    const day = await call(`/incoming/truckloads/${t}`, { method: 'PATCH', body: { received_at: '2026-12-10' } });
    assert.equal(day.status, 200, JSON.stringify(day.body));
    const ship = await call(`/incoming/manifests/${manifestId}`, { method: 'PATCH', body: { shipment_no: nextNo('5') } });
    assert.equal(ship.status, 200);
    const d = await truckload(t);
    assert.equal(d.status, 'complete');
    assert.ok(d.sivs.every((s) => dayOf(s.received_at) === '2026-12-10'), 'every SIV follows the new day');
    assert.ok(d.history.some((h) => h.action === 'edited' && /2026-12-09.*2026-12-10/.test(h.summary)));
    assert.ok(d.history.some((h) => h.action === 'manifest_edited' && /Shipment Number/.test(h.summary)));
  });

  it('each change the check compares puts a Complete truckload back, with the reason in history', async () => {
    const reset = async (t, pattern) => {
      const d = await truckload(t);
      assert.equal(d.status, 'incomplete');
      const h = d.history.filter((x) => x.action === 'papers_changed').at(-1);
      assert.ok(h, 'the reason is in the history');
      assert.match(h.summary, pattern);
    };

    // An SIV added.
    let x = await enterTruck({ second: 40 });
    await confirm(x.t);
    await postSiv(siv({ truckload_id: x.t, items: [{ product_id: productIds[0], article_no: art(), cases: 1, unit_price: '1' }] }));
    await reset(x.t, /added/);

    // An SIV's cases corrected.
    x = await enterTruck({ second: 40 });
    await confirm(x.t);
    await call(`/incoming/${x.s2.id}`, { method: 'PATCH', body: {
      ...siv(), delivery_no: x.s2.delivery_no,
      items: [{ product_id: productIds[1], article_no: x.a2, cases: 39, unit_price: '90.00' }],
    } });
    await reset(x.t, /corrected/);

    // An SIV voided.
    x = await enterTruck({ second: 40 });
    await confirm(x.t);
    await call(`/incoming/${x.s2.id}`, { method: 'DELETE' });
    await reset(x.t, /voided/);

    // An SIV moved away.
    x = await enterTruck({ second: 40 });
    await confirm(x.t);
    const moved = await call(`/incoming/${x.s2.id}/move`, { method: 'POST', body: { new_truckload: true } });
    truckloadIds.add(moved.body.to_truckload_id);
    await reset(x.t, /moved away/);

    // The manifest's rows changed.
    x = await enterTruck({ second: 40 });
    await confirm(x.t);
    await call(`/incoming/manifests/${x.manifestId}`, { method: 'PATCH', body: {
      lines: [{ article_no: x.a1, cases: 120 }, { article_no: x.a2, cases: 41 }],
    } });
    await reset(x.t, /rows changed/);

    // The manifest removed.
    x = await enterTruck({ second: 40 });
    await confirm(x.t);
    await call(`/incoming/manifests/${x.manifestId}`, { method: 'DELETE' });
    await reset(x.t, /removed/);

    // The manifest moved away.
    x = await enterTruck({ second: 40 });
    await confirm(x.t);
    const mv = await call(`/incoming/manifests/${x.manifestId}/move`, { method: 'POST', body: { new_truckload: true } });
    assert.equal(mv.status, 200, JSON.stringify(mv.body));
    truckloadIds.add(mv.body.to_truckload_id);
    await reset(x.t, /moved away/);
  });

  it('reopening by hand puts it back to Papers incomplete', async () => {
    const { t } = await enterTruck({ second: 40 });
    await confirm(t);
    const r = await call(`/incoming/truckloads/${t}/reopen`, { method: 'POST' });
    assert.equal(r.status, 200);
    assert.equal(r.body.status, 'incomplete');
    assert.equal(r.body.history.at(-1).action, 'reopened');
  });

  it('moving an SIV leaves stock unchanged and is kept in the SIV and both truckloads', async () => {
    const a = await enterTruck({ second: 40 });
    const b = await enterTruck({ second: 40 });
    const before = [await stock(productIds[0]), await stock(productIds[1])];
    const r = await call(`/incoming/${a.s2.id}/move`, { method: 'POST', body: { truckload_id: b.t } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.siv.truckload_id, b.t);
    assert.deepEqual([await stock(productIds[0]), await stock(productIds[1])], before, 'stock does not change');
    assert.ok(r.body.siv.history.some((h) => h.action === 'moved' && /Stock not changed\./.test(h.summary)));
    assert.ok((await history(a.t)).some((h) => h.action === 'siv_moved_out'));
    assert.ok((await history(b.t)).some((h) => h.action === 'siv_moved_in'));
    assert.equal((await truckload(a.t)).sivs.length, 1);
    assert.equal((await truckload(b.t)).sivs.length, 3);

    const same = await call(`/incoming/${a.s1.id}/move`, { method: 'POST', body: { truckload_id: a.t } });
    assert.equal(same.status, 400);
  });

  it('a manifest moves only to a truckload that has none; it can be removed; a second is refused', async () => {
    const a = await enterTruck({ second: 40 });
    const b = await enterTruck({ second: 40 });
    const refused = await call(`/incoming/manifests/${a.manifestId}/move`, { method: 'POST', body: { truckload_id: b.t } });
    assert.equal(refused.status, 409);
    assert.equal(refused.body.code, 'manifest_exists');
    assert.match(refused.body.error, /already has a load manifest/);

    const second = await postManifest(manifest({ truckload_id: a.t }));
    assert.equal(second.status, 409, 'a truckload refuses a second load manifest');
    assert.equal(second.body.code, 'manifest_exists');

    const removed = await call(`/incoming/manifests/${b.manifestId}`, { method: 'DELETE' });
    assert.equal(removed.status, 200);
    assert.equal(removed.body.manifest, null);
    assert.ok(removed.body.history.some((h) => h.action === 'manifest_removed'));

    const moved = await call(`/incoming/manifests/${a.manifestId}/move`, { method: 'POST', body: { truckload_id: b.t } });
    assert.equal(moved.status, 200, JSON.stringify(moved.body));
    assert.equal((await truckload(b.t)).manifest.id, a.manifestId);
    assert.equal((await truckload(a.t)).manifest, null);
    assert.ok((await history(a.t)).some((h) => h.action === 'manifest_moved_out'));
    assert.ok((await history(b.t)).some((h) => h.action === 'manifest_moved_in'));
  });

  it('only a truckload with no live SIV can be voided', async () => {
    const { t, s1, s2 } = await enterTruck({ second: 40 });
    const no = await call(`/incoming/truckloads/${t}/void`, { method: 'POST' });
    assert.equal(no.status, 409);
    assert.match(no.body.error, /still has 2 SIVs/);
    await call(`/incoming/${s1.id}`, { method: 'DELETE' });
    const moved = await call(`/incoming/${s2.id}/move`, { method: 'POST', body: { new_truckload: true } });
    truckloadIds.add(moved.body.to_truckload_id);
    const yes = await call(`/incoming/truckloads/${t}/void`, { method: 'POST' });
    assert.equal(yes.status, 200, JSON.stringify(yes.body));
    assert.equal(yes.body.status, 'voided');
    assert.equal(yes.body.history.at(-1).action, 'voided');
    const voidedList = (await call('/incoming/truckloads?status=voided')).body;
    assert.ok(voidedList.some((r) => r.id === t));
  });

  it('entered without a connection: a truckload started blind, its papers resent, syncs once', async () => {
    const key = `tl-blind-${stamp}`;
    const ship = nextNo('5');
    const a1 = art();
    const before = await stock(productIds[0]);
    const sivBody = siv({
      truckload_key: key, truckload_number: ship, load_no: ship, received_at: '2026-12-07',
      request_key: `siv-blind-${stamp}`, delivery_ref: `1A-DEL-${String(20000 + (stamp % 40000)).padStart(5, '0')}`,
      items: [{ product_id: productIds[0], article_no: a1, cases: 25, unit_price: '100.00' }],
    });
    const manifestBody = manifest({
      shipment_no: ship, truckload_key: key, truckload_number: ship, received_at: '2026-12-07',
      request_key: `man-blind-${stamp}`, lines: [{ article_no: a1, cases: 25 }],
    });
    const s = await postSiv(sivBody);
    const sAgain = await postSiv(sivBody);
    const m = await postManifest(manifestBody);
    const mAgain = await postManifest(manifestBody);
    assert.equal(s.status, 201);
    assert.equal(sAgain.status, 200, 'the resend is answered with the stored SIV');
    assert.equal(m.status, 201, JSON.stringify(m.body));
    assert.equal(mAgain.status, 200, 'the resend is answered with the stored manifest');
    assert.equal(m.body.id, mAgain.body.id);
    assert.equal(m.body.truckload_id, s.body.truckload_id, 'both papers in the one truckload');
    assert.equal(await stock(productIds[0]), before + 25, 'stock added once');
    const d = await truckload(s.body.truckload_id);
    assert.equal(dayOf(d.received_at), '2026-12-07');
    assert.ok(d.client_keys.includes(key));
    assert.equal(d.check.allAgree, true);
  });

  it('two devices entering the same truck blind end as one truckload, stock added once', async () => {
    const ship = nextNo('5');
    const a1 = art();
    const before = await stock(productIds[0]);
    // Device A: an SIV of this truck, in a truckload it started blind.
    const a = await postSiv(siv({
      truckload_key: `tl-dev-a-${stamp}`, truckload_number: `000${ship}`, load_no: `000${ship}`,
      request_key: `siv-dev-a2-${stamp}`, received_at: '2026-12-08',
      items: [{ product_id: productIds[0], article_no: a1, cases: 7, unit_price: '100.00' }],
    }));
    // Device B: the same truck's manifest, then the SAME SIV typed again, in its own blind truckload.
    const bManifest = await postManifest(manifest({
      shipment_no: ship, truckload_key: `tl-dev-b-${stamp}`, truckload_number: ship,
      request_key: `man-dev-b-${stamp}`, received_at: '2026-12-08', lines: [{ article_no: a1, cases: 7 }],
    }));
    const bSiv = await postSiv(siv({
      delivery_no: a.body.delivery_no, truckload_key: `tl-dev-b-${stamp}`, truckload_number: ship,
      load_no: ship, request_key: `siv-dev-b2-${stamp}`,
      items: [{ product_id: productIds[0], article_no: a1, cases: 7, unit_price: '100.00' }],
    }));
    assert.equal(a.status, 201);
    assert.equal(bManifest.status, 201);
    assert.equal(bManifest.body.truckload_id, a.body.truckload_id, 'joined by number, not a second truckload');
    assert.equal(bSiv.status, 409, 'the same Delivery No is refused as before');
    assert.equal(await stock(productIds[0]), before + 7, 'stock added once');
    const d = await truckload(a.body.truckload_id);
    assert.ok(d.history.some((h) => h.action === 'manifest_added' && /joined by its number/.test(h.summary)));

    // A second manifest for that truck, entered blind elsewhere: refused, never dropped
    // silently, never overwriting the first — the outbox parks it in Needs attention.
    const third = await postManifest(manifest({
      shipment_no: ship, truckload_key: `tl-dev-c-${stamp}`, request_key: `man-dev-c-${stamp}`,
    }));
    assert.equal(third.status, 409);
    assert.equal(third.body.code, 'manifest_exists');
    assert.equal((await truckload(a.body.truckload_id)).manifest.id, bManifest.body.id);
  });

  it("piece 1's body and the pre-SIV body are still accepted, placed by Load No or alone", async () => {
    const ship = nextNo('5');
    const m = await postManifest(manifest({ shipment_no: ship }));
    // Piece 1's body: no truckload fields at all.
    const p1 = await postSiv(siv({ load_no: `0${ship}` }));
    assert.equal(p1.status, 201);
    assert.equal(p1.body.truckload_id, m.body.truckload_id, 'placed by its Load No');
    const alone = await postSiv(siv({ load_no: null }));
    assert.notEqual(alone.body.truckload_id, m.body.truckload_id, 'no Load No: a truckload of its own');
    const before = await stock(productIds[1]);
    const old = await postSiv({
      supplier_name: 'TEST other supplier', received_at: '2026-12-08',
      items: [{ product_id: productIds[1], quantity_received: 2.5, unit_cost: 90 }],
    });
    assert.equal(old.status, 201);
    assert.ok(old.body.truckload_id);
    assert.equal(await stock(productIds[1]), before + 2.5);
  });

  it('a row written by an older server (no truckload) is placed by the database itself', async () => {
    const ship = nextNo('5');
    const m = await postManifest(manifest({ shipment_no: ship }));
    await confirm(m.body.truckload_id);
    const { rows: [row] } = await db.query(
      `INSERT INTO supplier_deliveries (supplier_name, received_at, delivery_no, load_no, created_by)
       VALUES ('Coca-Cola', '2026-12-20', $1, $2, $3) RETURNING id, truckload_id, received_at`,
      [nextNo('7'), `00${ship}`, userId]
    );
    deliveryIds.add(row.id);
    assert.equal(row.truckload_id, m.body.truckload_id);
    const d = await truckload(m.body.truckload_id);
    assert.equal(dayOf(row.received_at), dayOf(d.received_at), 'it follows the truckload day');
    assert.equal(d.status, 'incomplete', 'an SIV added puts a Complete truckload back');
    assert.equal(d.history.at(-1).action, 'papers_changed');
  });
});
