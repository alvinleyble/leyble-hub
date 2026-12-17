// What went back on the truck, and what PartnerKonnect should ask for each SIV
// (migration 055, lib/sivReturns.js ⇄ client/src/utils/sivReturns.js).
//
// Every number here is invented. Nothing comes from a real paper or from PartnerKonnect.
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
const serverRule = require('../src/lib/sivReturns');

const MIGRATION = fs.readFileSync(path.join(__dirname, '../db/migrations/055_siv_returns.sql'), 'utf8');
const clientRule = () => import(pathToFileURL(path.join(__dirname, '../../client/src/utils/sivReturns.js')).href);

// Both mirrors, every case: they must say the same thing.
async function both(fn) {
  const client = await clientRule();
  for (const impl of [serverRule, client]) await fn(impl);
}

// ── An invented SIV ───────────────────────────────────────────────────────────
//
// Item 1: 40 cases at 300.00 less 10.00, in glass (EMPTIES line DEL 40 at 150.00).
// Item 2: 10 cases at 500.00 less 20.00, in plastic (on no EMPTIES line).
//   Products 17,000.00; Discount 600.00; net 16,400.00; Containers 6,000.00
//   plain 22,400.00; 1% = round_half_up(1,640,000 / 112) = 14,643 → 22,253.57
const LINES = [
  { article_no: '900001', description: 'Glass 1L x12', cases: 40, unit_price: '300.00', discount_per_case: '10.00' },
  { article_no: '900002', description: 'Plastic 2L x6', cases: 10, unit_price: '500.00', discount_per_case: '20.00' },
];
const EMPTIES = [{ code: '901', description: 'GLASS 1L SHELL', delivered: 40, returned: 0, net: 40, deposit_per_case: '150.00', amount: '6000.00' }];
const ONE_PCT = { printed_total: '22,253.57', containers_amount: '6,000.00', empties: EMPTIES };
const PLAIN = { printed_total: '22,400.00', containers_amount: '6,000.00', empties: EMPTIES };
const lines = (over = []) => LINES.map((l, i) => ({ ...l, ...(over[i] || {}) }));

describe('what PartnerKonnect should ask — the rule, both mirrors', () => {
  it('no returns: the printed Total as it is', () => both((r) => {
    const out = r.computeAmountToPay({ ...ONE_PCT, lines: lines() });
    assert.equal(out.rule, 'one_percent');
    assert.equal(out.takenOff, 0);
    assert.equal(out.amount, 2225357);
    assert.deepEqual(out.missing, []);
  }));

  it('empties only: cases times each size\'s deposit, on any SIV', () => both((r) => {
    const out = r.computeAmountToPay({
      ...ONE_PCT, lines: lines(),
      returned_empties: [
        { size_name: 'Kasalo', cases: 30, deposit_per_case: '150.00' },
        { size_name: '8z', cases: 12, deposit_per_case: '75.50' },
      ],
    });
    assert.equal(out.emptiesTotal, 30 * 15000 + 12 * 7550);
    assert.equal(out.amount, 2225357 - 450000 - 90600);
  }));

  it('one BO of a glass item: goods after discount, less the 1%, and its container from the EMPTIES block', () => both((r) => {
    const out = r.computeAmountToPay({ ...ONE_PCT, lines: lines([{ bo_cases: 1 }]) });
    // goods 290.00 → 29,000 / 112 = 258.93 → 259
    assert.equal(out.goodsAmount, 29000);
    assert.equal(out.onePercentCut, 259);
    assert.equal(out.goodsTotal, 28741);
    assert.equal(out.deposits[0].deposit, 15000);
    assert.equal(out.deposits[0].source, 'empties');
    assert.equal(out.amount, 2225357 - 28741 - 15000);
  }));

  it('several BO cases of several items: the 1% is taken once on the whole goods amount', () => both((r) => {
    // 3 × 290.00 + 1 × 480.00 = 1,350.00 → 135,000 / 112 = 1,205.36 → 1,205
    // case by case it would be 3 × 259 + 429 = 1,206: one centavo apart.
    const out = r.computeAmountToPay({ ...ONE_PCT, lines: lines([{ bo_cases: 3 }, { bo_cases: 1, return_deposit_per_case: '0' }]) });
    assert.equal(out.goodsAmount, 135000);
    assert.equal(out.onePercentCut, 1205);
    assert.equal(3 * 259 + 429, 1206, 'the case-by-case way differs');
    assert.equal(out.depositsTotal, 3 * 15000);
    assert.equal(out.amount, 2225357 - (135000 - 1205) - 45000);
  }));

  it('a BO of a plastic item has no container deposit when the EMPTIES block says so', () => both((r) => {
    const out = r.computeAmountToPay({ ...ONE_PCT, lines: lines([{}, { bo_cases: 2 }]) });
    assert.equal(out.deposits[0].deposit, 0);
    assert.equal(out.deposits[0].source, 'not_in_empties');
    assert.equal(out.amount, 2225357 - (96000 - 857));
  }));

  it('an SIV that carries no container deposit at all credits none back', () => both((r) => {
    const out = r.computeAmountToPay({
      printed_total: '4,800.00', containers_amount: '0.00',
      lines: [{ cases: 10, unit_price: '500.00', discount_per_case: '20.00', bo_cases: 1 }],
    });
    assert.equal(out.rule, 'plain');
    assert.equal(out.deposits[0].source, 'no_containers');
    assert.equal(out.onePercentCut, 0, 'a plain Total: no 1% cut on the goods');
    assert.equal(out.amount, 480000 - 48000);
  }));

  it('a Cancelled case is taken off the same way as a BO case (the one assumption)', () => both((r) => {
    assert.equal(r.CANCELLED_TAKEN_OFF_LIKE_BO, true);
    const bo = r.computeAmountToPay({ ...ONE_PCT, lines: lines([{ bo_cases: 1 }]) });
    const cancelled = r.computeAmountToPay({ ...ONE_PCT, lines: lines([{ cancelled_cases: 1, cancel_reason: 'other' }]) });
    assert.equal(cancelled.amount, bo.amount);
  }));

  it('the plain and the one_percent Total treat the same BO differently', () => both((r) => {
    const plain = r.computeAmountToPay({ ...PLAIN, lines: lines([{ bo_cases: 1 }]) });
    assert.equal(plain.rule, 'plain');
    assert.equal(plain.onePercentCut, 0);
    assert.equal(plain.amount, 2240000 - 29000 - 15000);
  }));

  it('no printed Total: no amount, and it says the Total is needed', () => both((r) => {
    const out = r.computeAmountToPay({ containers_amount: '6000', empties: EMPTIES, lines: lines([{ bo_cases: 1 }]) });
    assert.equal(out.amount, null);
    assert.deepEqual(out.missing.map((m) => m.type), ['printed_total']);
  }));

  it('a deposit it cannot tell is asked for, never taken as zero', () => both((r) => {
    // Containers charged but the EMPTIES block not entered.
    const out = r.computeAmountToPay({ printed_total: '22,253.57', containers_amount: '6000.00', lines: lines([{ bo_cases: 1 }]) });
    assert.equal(out.amount, null);
    assert.equal(out.missing[0].type, 'deposit');
    assert.equal(out.missing[0].article_no, '900001');
    // Two items that could each be on the one EMPTIES line: asked.
    const twin = r.computeAmountToPay({
      printed_total: '100.00', containers_amount: '300.00',
      lines: [{ cases: 2, unit_price: '10', bo_cases: 1 }, { cases: 2, unit_price: '10' }],
      empties: [{ delivered: 2, deposit_per_case: '150.00' }],
    });
    assert.equal(twin.missing.some((m) => m.type === 'deposit'), true);
    // Typed, it is used.
    const typed = r.computeAmountToPay({ printed_total: '22,253.57', containers_amount: '6000.00', lines: lines([{ bo_cases: 1, return_deposit_per_case: '150.00' }]) });
    assert.equal(typed.amount, 2225357 - 28741 - 15000);
    assert.equal(typed.deposits[0].source, 'typed');
  }));

  it('a Total that matches neither rule leaves the 1% on a BO unknown', () => both((r) => {
    const out = r.computeAmountToPay({ ...ONE_PCT, printed_total: '22,000.00', lines: lines([{ bo_cases: 1 }]) });
    assert.equal(out.amount, null);
    assert.ok(out.missing.some((m) => m.type === 'rule'));
    const noBo = r.computeAmountToPay({ ...ONE_PCT, printed_total: '22,000.00', lines: lines() });
    assert.equal(noBo.amount, 2200000, 'with nothing full going back, the rule does not matter');
  }));

  it('the amount can be below zero, shown as it is', () => both((r) => {
    const out = r.computeAmountToPay({
      printed_total: '980.00', containers_amount: '0', lines: [{ cases: 2, unit_price: '500.00', discount_per_case: '10.00' }],
      returned_empties: [{ size_name: 'Kasalo', cases: 20, deposit_per_case: '150.00' }],
    });
    assert.equal(out.amount, 98000 - 300000);
  }));

  it('the due date: the day the truck came plus the terms, in calendar days', () => both((r) => {
    assert.equal(r.dueDate('2026-12-03', 7), '2026-12-10');
    assert.equal(r.dueDate('2026-11-27', 7), '2026-12-04', 'across a month end');
    assert.equal(r.dueDate('2026-12-28', 15), '2027-01-12', 'across a year end');
    assert.equal(r.dueDate('2028-02-25', 7), '2028-03-03', 'a leap February');
    assert.equal(r.dueDate('2026-12-03', null), null, 'no terms, no due date');
    assert.equal(r.dueDate('2026-12-03', ''), null);
  }));

  it('the list row: what went back and the amount', () => both((r) => {
    const row = r.sivSummary({
      ...ONE_PCT, payment_terms_days: 7, lines: lines([{ bo_cases: 1 }]),
      returned_empties: [{ size_name: 'Kasalo', cases: 30, deposit_per_case: '150.00' }],
    }, '2026-12-30');
    assert.equal(row.due_date, '2027-01-06');
    assert.equal(row.bo_cases, 1);
    assert.equal(row.empties_back_cases, 30);
    assert.equal(row.amount, 2225357 - 28741 - 15000 - 450000);
  }));
});

// ── Migration 055 ─────────────────────────────────────────────────────────────

describe('migration 055', () => {
  it('lands on a database that already holds truckloads and SIVs, keeps them, and runs twice', async () => {
    const client = await db.connect();
    const stamp = Date.now() % 1_000_000;
    try {
      await client.query('BEGIN');
      // The database as piece 3 left it.
      await client.query('DROP TABLE IF EXISTS supplier_delivery_returned_empties');
      await client.query('DROP TABLE IF EXISTS supplier_empty_sizes');
      await client.query('ALTER TABLE supplier_delivery_items DROP COLUMN IF EXISTS return_deposit_per_case');
      const { rows: [p] } = await client.query(
        `INSERT INTO products (name, category, unit, sku, base_wholesale_price, current_stock)
         VALUES ('TEST_MIG55', 'Softdrinks', 'case', $1, 100, 0) RETURNING id`, [`MIG55_${stamp}`]
      );
      const { rows: [d] } = await client.query(
        `INSERT INTO supplier_deliveries (supplier_name, received_at, delivery_no, load_no, printed_total)
         VALUES ('Coca-Cola', '2026-12-01', $1, $2, 1000) RETURNING id, truckload_id`, [`M55${stamp}`, `L55${stamp}`]
      );
      await client.query(
        `INSERT INTO supplier_delivery_items (delivery_id, product_id, quantity_received, unit_cost, cases, bo_cases)
         VALUES ($1, $2, 9, 100, 10, 1)`, [d.id, p.id]
      );

      await client.query(MIGRATION);
      const read = async () => (await client.query(
        `SELECT d.id, d.truckload_id, d.printed_total, i.cases, i.bo_cases, i.quantity_received, i.return_deposit_per_case
           FROM supplier_deliveries d JOIN supplier_delivery_items i ON i.delivery_id = d.id WHERE d.id = $1`, [d.id]
      )).rows;
      const first = await read();
      assert.equal(first.length, 1);
      assert.equal(first[0].truckload_id, d.truckload_id);
      assert.equal(first[0].return_deposit_per_case, null, 'an existing item has no typed deposit');

      await client.query(
        `INSERT INTO supplier_delivery_returned_empties (delivery_id, size_name, cases, deposit_per_case)
         VALUES ($1, 'Test size', 5, 100)`, [d.id]
      );
      await client.query(MIGRATION);
      assert.deepEqual(await read(), first, 'a second run changes nothing');
      const { rows: [{ n }] } = await client.query(
        'SELECT COUNT(*)::int AS n FROM supplier_delivery_returned_empties WHERE delivery_id = $1', [d.id]
      );
      assert.equal(n, 1, 'and keeps what was entered');

      // A server still on the previous code writes items without the new column.
      await client.query(
        `INSERT INTO supplier_delivery_items (delivery_id, product_id, quantity_received, unit_cost, cases)
         VALUES ($1, $2, 3, 100, 3)`, [d.id, p.id]
      );
      await assert.rejects(client.query(
        `INSERT INTO supplier_delivery_returned_empties (delivery_id, size_name, cases, deposit_per_case)
         VALUES ($1, ' ', 1, 1)`, [d.id]
      ), /supplier_delivery_returned_empties_values/);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });
});

// ── The routes ────────────────────────────────────────────────────────────────

describe('what went back — routes', () => {
  let server;
  let baseUrl;
  let authToken;
  const productIds = [];
  const deliveryIds = [];
  const truckloadIds = new Set();
  const sizeKeys = new Set();
  const stamp = Date.now() % 1_000_000_000;
  let seq = 0;
  const deliveryNo = () => `8${stamp}${String(++seq).padStart(3, '0')}`;
  const sizeName = (s) => { const n = `T${stamp % 100000} ${s}`; sizeKeys.add(n.toLowerCase()); return n; };

  before(async () => {
    const { rows: [admin] } = await db.query(
      `SELECT id, email, full_name, role FROM users WHERE email = 'alvin@leyblestore.com' LIMIT 1`
    );
    authToken = jwt.sign({ id: admin.id, email: admin.email, role: admin.role, full_name: admin.full_name }, process.env.JWT_SECRET);
    for (const name of ['TEST_RET_GLASS', 'TEST_RET_PLASTIC']) {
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
    app.use((req, _res, next) => { next(); });
    app.use('/api/v1/incoming', incomingRoutes);
    app.use(errorHandler);
    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, resolve));
    baseUrl = `http://localhost:${server.address().port}/api/v1`;
  });

  after(async () => {
    if (server) await new Promise((resolve) => server.close(resolve));
    await db.query('DELETE FROM supplier_empty_sizes WHERE name_key = ANY($1::text[])', [[...sizeKeys]]);
    await db.query('DELETE FROM inventory_audit_logs WHERE product_id = ANY($1::int[])', [productIds]);
    if (deliveryIds.length) {
      const { rows } = await db.query('SELECT DISTINCT truckload_id FROM supplier_deliveries WHERE id = ANY($1::int[])', [deliveryIds]);
      rows.forEach((r) => truckloadIds.add(r.truckload_id));
      await db.query("DELETE FROM activity_logs WHERE entity_type = 'delivery' AND entity_id = ANY($1::int[])", [deliveryIds]);
      await db.query('DELETE FROM supplier_deliveries WHERE id = ANY($1::int[])', [deliveryIds]);
    }
    if (truckloadIds.size) {
      await db.query("DELETE FROM activity_logs WHERE entity_type = 'truckload' AND entity_id = ANY($1::int[])", [[...truckloadIds]]);
      await db.query('DELETE FROM supplier_truckload_keys WHERE truckload_id = ANY($1::int[])', [[...truckloadIds]]);
      await db.query('DELETE FROM supplier_truckloads WHERE id = ANY($1::int[])', [[...truckloadIds]]);
    }
    await db.query('DELETE FROM supplier_article_matches WHERE product_id = ANY($1::int[])', [productIds]);
    await db.query('DELETE FROM products WHERE id = ANY($1::int[])', [productIds]);
  });

  const call = (p, options = {}) => fetch(`${baseUrl}${p}`, {
    ...options,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${authToken}`, ...(options.headers || {}) },
  });
  const send = async (method, p, body) => {
    const res = await call(p, { method, body: body === undefined ? undefined : JSON.stringify(body) });
    const json = res.status === 204 ? null : await res.json();
    if (method === 'POST' && json?.id && !deliveryIds.includes(json.id)) deliveryIds.push(json.id);
    return { status: res.status, body: json };
  };
  const stock = async (id) => Number((await db.query('SELECT current_stock FROM products WHERE id = $1', [id])).rows[0].current_stock);

  const siv = (over = {}) => ({
    supplier_name: 'Coca-Cola',
    delivery_no: deliveryNo(),
    load_no: `RL${stamp}`,
    received_at: '2026-12-03',
    payment_terms_days: 7,
    containers_amount: '6000.00',
    printed_total: '22253.57',
    items: [
      { product_id: productIds[0], article_no: `9${stamp}1`, cases: 40, unit_price: '300.00', discount_per_case: '10.00', bo_cases: 1 },
      { product_id: productIds[1], article_no: `9${stamp}2`, cases: 10, unit_price: '500.00', discount_per_case: '20.00' },
    ],
    empties: [{ code: '901', description: 'GLASS 1L SHELL', delivered: 40, net: 40, deposit_per_case: '150.00', amount: '6000.00' }],
    ...over,
  });

  it('saves what went back with the SIV, remembers a new size, and empties do not move stock', async () => {
    const glass = await stock(productIds[0]);
    const kasalo = sizeName('Kasalo');
    const { status, body: d } = await send('POST', '/incoming', siv({
      // A truck on or after the start of stock counting (ADR 0028), so the SIV adds its
      // stock: its own Load No, so it does not join (and redate) the Dec 3 truck below.
      load_no: `RL${stamp}S`, received_at: '2026-12-08',
      returned_empties: [{ size_name: kasalo, cases: 30, deposit_per_case: '150.00' }],
    }));
    assert.equal(status, 201, JSON.stringify(d));
    assert.equal(d.returned_empties.length, 1);
    assert.equal(d.returned_empties[0].size_name, kasalo);
    assert.equal(Number(d.returned_empties[0].deposit_per_case), 150);
    assert.equal(await stock(productIds[0]), glass + 39, 'only cases − BO went in; empties moved nothing');
    assert.match(d.history.find((h) => h.action === 'created').summary, /Empties back: .*Kasalo 30 @ 150\.00/);

    const sizes = await (await call('/incoming/empty-sizes')).json();
    const s = sizes.find((x) => x.name === kasalo);
    assert.ok(s, 'remembered for every device');
    assert.equal(Number(s.deposit_per_case), 150);
  });

  it('a remembered deposit can be corrected; an SIV keeps the rate it was entered with', async () => {
    const eightz = sizeName('8z');
    const { body: first } = await send('POST', '/incoming', siv({ returned_empties: [{ size_name: eightz, cases: 10, deposit_per_case: '80.00' }] }));
    // A blind answer for the same size from another device does not overwrite it.
    const { body: blind } = await send('POST', '/incoming', siv({ returned_empties: [{ size_name: ` ${eightz.toUpperCase()} `, cases: 2, deposit_per_case: '99.00' }] }));
    let sizes = await (await call('/incoming/empty-sizes')).json();
    assert.equal(Number(sizes.find((x) => x.name_key === eightz.toLowerCase()).deposit_per_case), 80);
    assert.equal(Number(blind.returned_empties[0].deposit_per_case), 99, 'that SIV keeps what it was entered with');

    const put = await send('PUT', `/incoming/empty-sizes/${encodeURIComponent(eightz)}`, { deposit_per_case: '85.00' });
    assert.equal(put.status, 200);
    sizes = await (await call('/incoming/empty-sizes')).json();
    assert.equal(Number(sizes.find((x) => x.name_key === eightz.toLowerCase()).deposit_per_case), 85);
    const again = await (await call(`/incoming/${first.id}`)).json();
    assert.equal(Number(again.returned_empties[0].deposit_per_case), 80, 'already entered: unchanged');
  });

  it('correcting what went back is kept in the SIV\'s history', async () => {
    const kasalo = sizeName('Kasalo');
    const { body: d } = await send('POST', '/incoming', siv({ returned_empties: [{ size_name: kasalo, cases: 30, deposit_per_case: '150.00' }] }));
    const before = await stock(productIds[0]);
    const body = siv({ delivery_no: d.delivery_no, returned_empties: [{ size_name: kasalo, cases: 25, deposit_per_case: '150.00' }] });
    body.items[0].return_deposit_per_case = '140.00';
    const { status, body: fixed } = await send('PATCH', `/incoming/${d.id}`, body);
    assert.equal(status, 200, JSON.stringify(fixed));
    assert.equal(fixed.returned_empties[0].cases, 25);
    assert.equal(Number(fixed.items[0].return_deposit_per_case), 140);
    assert.equal(await stock(productIds[0]), before, 'nothing about stock changed');
    const edit = fixed.history.find((h) => h.action === 'edited');
    assert.match(edit.summary, /Empties back were: .*30 @ 150\.00\. Now: .*25 @ 150\.00/);
    assert.match(edit.summary, /deposit 140\.00\/cs/);
  });

  it('an older app\'s body is still accepted, and its correction keeps what went back', async () => {
    const kasalo = sizeName('Kasalo');
    const old = siv();
    delete old.empties;
    const { status, body: d } = await send('POST', '/incoming', old);
    assert.equal(status, 201);
    assert.deepEqual(d.returned_empties, []);

    // Typed from the new app…
    const typed = siv({ delivery_no: d.delivery_no, returned_empties: [{ size_name: kasalo, cases: 4, deposit_per_case: '150.00' }] });
    typed.items[0].return_deposit_per_case = '150.00';
    await send('PATCH', `/incoming/${d.id}`, typed);
    // …then corrected from an older app: no returned_empties, no deposit key on its lines.
    const older = siv({ delivery_no: d.delivery_no, printed_total: '22253.57' });
    delete older.returned_empties;
    const { status: s2, body: after } = await send('PATCH', `/incoming/${d.id}`, older);
    assert.equal(s2, 200, JSON.stringify(after));
    assert.equal(after.returned_empties.length, 1, 'what went back is left as it was');
    assert.equal(Number(after.items[0].return_deposit_per_case), 150, 'the typed deposit is carried over');
  });

  it('refuses an Empties row without a size, cases or deposit', async () => {
    for (const bad of [
      { size_name: '', cases: 1, deposit_per_case: '1.00' },
      { size_name: 'X', cases: 0, deposit_per_case: '1.00' },
      { size_name: 'X', cases: 1 },
      { size_name: 'X', cases: 1, deposit_per_case: '-1.00' },
    ]) {
      const { status } = await send('POST', '/incoming', siv({ returned_empties: [bad] }));
      assert.equal(status, 400, JSON.stringify(bad));
    }
  });

  it('the list by SIV: one row per live SIV with the amount and due date, voided left out', async () => {
    const kasalo = sizeName('Kasalo');
    const { body: d } = await send('POST', '/incoming', siv({ returned_empties: [{ size_name: kasalo, cases: 30, deposit_per_case: '150.00' }] }));
    const { body: gone } = await send('POST', '/incoming', siv());
    await send('DELETE', `/incoming/${gone.id}`);

    const rows = await (await call('/incoming/sivs')).json();
    const row = rows.find((r) => r.id === d.id);
    assert.ok(row);
    assert.equal(row.truck_day, '2026-12-03');
    assert.equal(row.due_date, '2026-12-10');
    assert.equal(row.printed, 2225357);
    assert.equal(row.bo_cases, 1);
    assert.equal(row.empties_back_cases, 30);
    // 22,253.57 − 30 × 150.00 − (290.00 − 2.59) − 150.00
    assert.equal(row.amount, 2225357 - 450000 - 28741 - 15000);
    assert.equal(rows.some((r) => r.id === gone.id), false, 'a voided SIV is left out');

    // The server's row is the same as the rule worked out from the SIV in full.
    const client = await clientRule();
    const full = await (await call(`/incoming/${d.id}`)).json();
    const mine = client.sivSummary({
      printed_total: full.printed_total, containers_amount: full.containers_amount,
      payment_terms_days: full.payment_terms_days,
      lines: full.items.map((it) => ({ ...it, unit_price: it.unit_cost })),
      empties: full.empties, returned_empties: full.returned_empties,
    }, '2026-12-03');
    assert.equal(mine.amount, row.amount);
    assert.equal(mine.due_date, row.due_date);
  });
});
