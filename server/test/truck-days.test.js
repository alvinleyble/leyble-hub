// The day the truck came, never asked (migration 060, lib/truckDays.js): a truckload
// papers by photo starts is dated by a first guess, the AR's Doc. Date replaces a guess
// when a reading is saved, a person's day is never replaced, and the app counts how
// often the guess was right.
//
// Every number, date and amount here is invented. Nothing comes from a real paper.
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const cookieParser = require('cookie-parser');
const jwt = require('jsonwebtoken');
const http = require('node:http');

process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgresql://localhost/leyble_hub';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret-key-32-chars-minimum!!';

const db = require('../src/db');
const incomingRoutes = require('../src/routes/incoming');
const pkRoutes = require('../src/routes/partnerkonnect');
const { errorHandler } = require('../src/middleware/errorHandler');
const { arDaysFor } = require('../src/lib/truckDays');
const { ownBillDocDates } = require('../src/lib/partnerKonnectCheck');

const MIGRATION = fs.readFileSync(path.join(__dirname, '../db/migrations/060_truckload_day_source.sql'), 'utf8');

describe('what a reading says about a guessed truckload — pure', () => {
  it('one Doc. Date across the SIVs it lists sets the day; two leave it; an SIV it does not list says nothing', () => {
    const dates = new Map([['812000001', '2026-12-07'], ['812000002', '2026-12-07'], ['812000003', '2026-12-08']]);
    const out = arDaysFor([
      { truckload_id: 1, delivery_no_key: '812000001' },
      { truckload_id: 1, delivery_no_key: '812000002' },
      { truckload_id: 1, delivery_no_key: '812000099' }, // not on this reading
      { truckload_id: 2, delivery_no_key: '812000001' },
      { truckload_id: 2, delivery_no_key: '812000003' },
      { truckload_id: 3, delivery_no_key: '812000098' },
    ], dates);
    assert.deepEqual(out.set, [{ id: 1, day: '2026-12-07' }]);
    assert.deepEqual(out.disagree, [{ id: 2, days: ['2026-12-07', '2026-12-08'] }]);
  });

  it('an SIV\'s Doc. Date is its own bill line\'s: a later credit and what an offset left do not count', () => {
    const dates = ownBillDocDates({
      documents: [
        { document_no: '5100000002', doc_date: '2026-12-09', assignment_no: '0812000001', invoice_amount: '-50.00' },
        { document_no: '5100000001', doc_date: '2026-12-07', assignment_no: '0812000001', invoice_amount: '1000.00' },
        { document_no: '5100000003', doc_date: '2026-12-10', assignment_no: '0812000002', invoice_amount: '400.00' },
        { document_no: '5100000004', doc_date: '2026-12-11', assignment_no: '0812000003', invoice_amount: '-10.00' },
      ],
      offsetting: [{ clearing_document_no: '1500000001', ara_remarks: 'rest under 5100000003' }],
    });
    assert.equal(dates.get('812000001'), '2026-12-07');
    assert.equal(dates.has('812000002'), false, 'only what an offset left of the bill');
    assert.equal(dates.has('812000003'), false, 'only a credit');
  });
});

describe('migration 060', () => {
  it('runs twice; a truckload made before it, or by a server that does not know it, is a person\'s', async () => {
    const client = await db.connect();
    try {
      await client.query('BEGIN');
      const { rows: [t] } = await client.query(
        'INSERT INTO supplier_truckloads (received_at) VALUES (\'2026-12-01\') RETURNING id'
      );
      await client.query(MIGRATION);
      await client.query(MIGRATION);
      const { rows: [r] } = await client.query(
        'SELECT day_source, day_guess, day_ar FROM supplier_truckloads WHERE id = $1', [t.id]
      );
      assert.deepEqual(r, { day_source: 'person', day_guess: null, day_ar: null });
      await assert.rejects(
        client.query("UPDATE supplier_truckloads SET day_source = 'guessed' WHERE id = $1", [t.id]),
        /day_source_check/
      );
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });
});

describe('the truck\'s day — routes', () => {
  let server;
  let baseUrl;
  let token;
  let productId;
  const deliveryIds = new Set();
  const truckloadIds = new Set();
  const readingIds = [];
  const stamp = String(Date.now() % 100_000).padStart(5, '0');
  let seq = 0;
  let sivSeq = 0;
  // A Delivery No. as the AR shows it in Assignment No.: 9 digits, and a leading zero there.
  const deliveryNo = () => `81${stamp}${String(++sivSeq).padStart(2, '0')}`;
  const loadNo = () => `0${stamp}${String(++seq).padStart(3, '0')}`;
  const docNo = () => `58${stamp}${String(++seq).padStart(3, '0')}`;

  before(async () => {
    const { rows: [u] } = await db.query(
      "SELECT id, email, full_name, role FROM users WHERE email = 'alvin@leyblestore.com' LIMIT 1"
    );
    token = jwt.sign({ id: u.id, email: u.email, role: u.role, full_name: u.full_name }, process.env.JWT_SECRET);
    const { rows: [p] } = await db.query(
      `INSERT INTO products (name, category, unit, sku, base_wholesale_price, deposit_fee, current_stock, is_active)
       VALUES ('TEST_DAY_A', 'Softdrinks', 'case', $1, 100, 0, 100, TRUE) RETURNING id`, [`TEST_DAY_${stamp}`]
    );
    productId = p.id;
    const app = express();
    app.use(express.json());
    app.use(cookieParser());
    app.use('/api/v1/incoming', incomingRoutes);
    app.use('/api/v1/partnerkonnect', pkRoutes);
    app.use(errorHandler);
    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, resolve));
    baseUrl = `http://localhost:${server.address().port}/api/v1`;
  });

  after(async () => {
    if (server) await new Promise((resolve) => server.close(resolve));
    const dIds = [...deliveryIds];
    const { rows } = await db.query('SELECT DISTINCT truckload_id FROM supplier_deliveries WHERE id = ANY($1::int[])', [dIds]);
    rows.forEach((r) => truckloadIds.add(r.truckload_id));
    const tIds = [...truckloadIds];
    await db.query('DELETE FROM inventory_audit_logs WHERE product_id = $1', [productId]);
    await db.query('DELETE FROM supplier_article_matches WHERE product_id = $1', [productId]);
    await db.query("DELETE FROM activity_logs WHERE entity_type = 'delivery' AND entity_id = ANY($1::int[])", [dIds]);
    await db.query("DELETE FROM activity_logs WHERE entity_type = 'truckload' AND entity_id = ANY($1::int[])", [tIds]);
    await db.query('DELETE FROM supplier_deliveries WHERE id = ANY($1::int[])', [dIds]);
    await db.query('DELETE FROM supplier_truckload_keys WHERE truckload_id = ANY($1::int[])', [tIds]);
    await db.query('DELETE FROM supplier_truckloads WHERE id = ANY($1::int[])', [tIds]);
    await db.query('DELETE FROM products WHERE id = $1', [productId]);
    await db.query(
      'DELETE FROM partnerkonnect_documents WHERE first_seen_reading_id = ANY($1::int[]) OR last_seen_reading_id = ANY($1::int[])',
      [readingIds]
    );
    await db.query('DELETE FROM partnerkonnect_readings WHERE id = ANY($1::int[])', [readingIds]);
  });

  async function call(p, { method = 'GET', body } = {}) {
    const res = await fetch(`${baseUrl}${p}`, {
      method,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: res.status === 204 ? null : await res.json() };
  }
  const postSiv = async (over) => {
    const r = await call('/incoming', {
      method: 'POST',
      body: {
        supplier_name: 'Coca-Cola', delivery_no: deliveryNo(), load_no: null, received_at: '2026-12-09',
        invoice_date: '2026-12-10', payment_terms_days: 7, containers_amount: '0.00',
        items: [{ product_id: productId, article_no: `9${stamp}1`, cases: 2, unit_price: '100.00' }],
        ...over,
      },
    });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    deliveryIds.add(r.body.id);
    truckloadIds.add(r.body.truckload_id);
    return r.body;
  };
  const truck = async (id) => (await db.query(
    `SELECT day_source, to_char(received_at, 'YYYY-MM-DD') AS day, to_char(day_guess, 'YYYY-MM-DD') AS guess,
            to_char(day_ar, 'YYYY-MM-DD') AS ar
       FROM supplier_truckloads WHERE id = $1`, [id]
  )).rows[0];
  const bill = (no, docDate, amount = '200.00') => ({
    kind: 'document', document_no: docNo(), doc_date: docDate, reference_no: '', assignment_no: `0${no}`,
    due_date: '12/31/26', invoice_amount: amount, amount_paid: '.00', offsetting_amount: '.00', open_amount: amount,
  });
  let readAt = Date.parse('2026-12-11T01:00:00Z');
  const read = async (rows) => {
    readAt += 60_000;
    const r = await call('/partnerkonnect/readings', {
      method: 'POST',
      body: { request_key: `day-${stamp}-${++seq}`, read_at: new Date(readAt).toISOString(), outcome: 'read',
              statement_as_of: '12/11/26', rows },
    });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    readingIds.push(r.body.reading.id);
    return r.body.reading;
  };
  const guesses = async () => (await call('/partnerkonnect/check')).body.guesses;

  it('papers by photo starts a truckload on a first guess; another SIV of it leaves the day alone; a typed one is a person\'s', async () => {
    const load = loadNo();
    const a = await postSiv({ load_no: load, received_at: '2026-12-09', day_source: 'guess' });
    assert.deepEqual(await truck(a.truckload_id), { day_source: 'guess', day: '2026-12-09', guess: '2026-12-09', ar: null });
    const b = await postSiv({ load_no: load, received_at: '2026-12-05', day_source: 'guess' });
    assert.equal(b.truckload_id, a.truckload_id, 'joined by its Load No');
    assert.deepEqual(await truck(a.truckload_id), { day_source: 'guess', day: '2026-12-09', guess: '2026-12-09', ar: null });

    const typed = await postSiv({ load_no: loadNo(), received_at: '2026-12-09' });
    assert.equal((await truck(typed.truckload_id)).day_source, 'person', 'an older app, or typing: a person\'s day');
    const odd = await postSiv({ load_no: loadNo(), received_at: '2026-12-09', day_source: 'ar' });
    assert.equal((await truck(odd.truckload_id)).day_source, 'person', 'a device cannot claim the AR');
  });

  it('a reading of the AR replaces a guessed day; the SIVs, the due date and the lists follow', async () => {
    const before = await guesses();
    const load = loadNo();
    const a = await postSiv({ load_no: load, received_at: '2026-12-09', day_source: 'guess' });
    const b = await postSiv({ load_no: load, received_at: '2026-12-09', day_source: 'guess' });
    await read([bill(a.delivery_no, '12/08/26'), bill(b.delivery_no, '12/08/26')]);

    assert.deepEqual(await truck(a.truckload_id), { day_source: 'ar', day: '2026-12-08', guess: '2026-12-09', ar: '2026-12-08' });
    const { rows: sivDays } = await db.query(
      "SELECT to_char(received_at, 'YYYY-MM-DD') AS day FROM supplier_deliveries WHERE id = ANY($1::int[])", [[a.id, b.id]]
    );
    assert.deepEqual(sivDays.map((r) => r.day), ['2026-12-08', '2026-12-08'], 'each SIV keeps the truckload\'s day');
    const { rows: [log] } = await db.query(
      "SELECT summary FROM activity_logs WHERE entity_type = 'truckload' AND entity_id = $1 AND action = 'edited' ORDER BY id DESC LIMIT 1",
      [a.truckload_id]
    );
    assert.match(log.summary, /2026-12-09.*2026-12-08/);

    // The normal download carries it: both lists every device reads.
    const sivs = (await call('/incoming/sivs')).body.filter((r) => r.id === a.id || r.id === b.id);
    assert.deepEqual(sivs.map((r) => r.truck_day), ['2026-12-08', '2026-12-08']);
    assert.deepEqual(sivs.map((r) => r.due_date), ['2026-12-15', '2026-12-15'], 'the due date counts from the AR\'s day');
    const row = (await call('/incoming/truckloads')).body.find((t) => t.id === a.truckload_id);
    assert.equal(row.day_source, 'ar');
    assert.equal(new Date(row.received_at).toISOString().slice(0, 10), '2026-12-08');

    const after = await guesses();
    assert.deepEqual(after, { right: before.right, answered: before.answered + 1 }, 'a guess the AR answered, wrong');
  });

  it('a guess the AR confirms counts as right, and the day does not move', async () => {
    const before = await guesses();
    const a = await postSiv({ load_no: loadNo(), received_at: '2026-12-09', day_source: 'guess' });
    await read([bill(a.delivery_no, '12/09/26')]);
    assert.deepEqual(await truck(a.truckload_id), { day_source: 'ar', day: '2026-12-09', guess: '2026-12-09', ar: '2026-12-09' });
    assert.deepEqual(await guesses(), { right: before.right + 1, answered: before.answered + 1 });
    // Its only SIV voided: no truckload on any screen, so no longer counted.
    assert.equal((await call(`/incoming/${a.id}`, { method: 'DELETE' })).status < 300, true);
    assert.deepEqual(await guesses(), before);
  });

  it('a day a person set is never replaced — typed, or changed on the truckload, even to the same day', async () => {
    const typed = await postSiv({ load_no: loadNo(), received_at: '2026-12-09' });
    const changed = await postSiv({ load_no: loadNo(), received_at: '2026-12-09', day_source: 'guess' });
    const r = await call(`/incoming/truckloads/${changed.truckload_id}`, { method: 'PATCH', body: { received_at: '2026-12-09' } });
    assert.equal(r.status, 200);
    assert.equal(r.body.day_source, 'person');
    await read([bill(typed.delivery_no, '12/01/26'), bill(changed.delivery_no, '12/01/26')]);
    assert.deepEqual(await truck(typed.truckload_id), { day_source: 'person', day: '2026-12-09', guess: null, ar: null });
    assert.deepEqual(await truck(changed.truckload_id), { day_source: 'person', day: '2026-12-09', guess: '2026-12-09', ar: null });
  });

  it('SIVs the reading dates differently leave the day as it is', async () => {
    const load = loadNo();
    const a = await postSiv({ load_no: load, received_at: '2026-12-09', day_source: 'guess' });
    const b = await postSiv({ load_no: load, received_at: '2026-12-09', day_source: 'guess' });
    await read([bill(a.delivery_no, '12/08/26'), bill(b.delivery_no, '12/07/26')]);
    assert.deepEqual(await truck(a.truckload_id), { day_source: 'guess', day: '2026-12-09', guess: '2026-12-09', ar: null });
  });

  it('a reading that does not list the truck leaves it a guess; a later one answers it; the AR\'s day is not set again', async () => {
    const a = await postSiv({ load_no: loadNo(), received_at: '2026-12-09', day_source: 'guess' });
    const other = await postSiv({ load_no: loadNo(), received_at: '2026-12-09' });
    await read([bill(other.delivery_no, '12/08/26')]);
    assert.equal((await truck(a.truckload_id)).day_source, 'guess');
    await read([bill(a.delivery_no, '12/08/26', '300.00')]);
    assert.equal((await truck(a.truckload_id)).day, '2026-12-08');
    await read([{ ...bill(a.delivery_no, '12/06/26', '1.00') }]);
    assert.equal((await truck(a.truckload_id)).day, '2026-12-08', 'once the AR has dated it, only a person changes it');
  });

  it('a reading resent with the same key changes nothing twice', async () => {
    const a = await postSiv({ load_no: loadNo(), received_at: '2026-12-09', day_source: 'guess' });
    const body = { request_key: `day-${stamp}-resend`, read_at: '2026-12-12T01:00:00Z', outcome: 'read',
                   statement_as_of: '12/12/26', rows: [bill(a.delivery_no, '12/08/26')] };
    const first = await call('/partnerkonnect/readings', { method: 'POST', body });
    readingIds.push(first.body.reading.id);
    await call(`/incoming/truckloads/${a.truckload_id}`, { method: 'PATCH', body: { received_at: '2026-12-03' } });
    const again = await call('/partnerkonnect/readings', { method: 'POST', body });
    assert.equal(again.status, 200);
    assert.deepEqual(await truck(a.truckload_id), { day_source: 'person', day: '2026-12-03', guess: '2026-12-09', ar: '2026-12-08' });
  });

  it('the AR moving a guessed day across 12am Dec 7, 2026 adds a live SIV\'s cases or takes them back; a voided one moves nothing', async () => {
    const stock = async () => Number((await db.query('SELECT current_stock FROM products WHERE id = $1', [productId])).rows[0].current_stock);
    const deltas = async (id) => (await db.query(
      'SELECT delta FROM inventory_audit_logs WHERE related_delivery_id = $1 ORDER BY id', [id]
    )).rows.map((r) => Number(r.delta));

    const start = await stock();
    const earlyLoad = loadNo();
    const early = await postSiv({ load_no: earlyLoad, received_at: '2026-12-06', day_source: 'guess' });
    const earlyVoided = await postSiv({ load_no: earlyLoad, received_at: '2026-12-06', day_source: 'guess' });
    const late = await postSiv({ load_no: loadNo(), received_at: '2026-12-08', day_source: 'guess' });
    assert.equal(earlyVoided.truckload_id, early.truckload_id);
    assert.equal(await stock(), start + 2, 'only the SIV from Dec 7 on added its 2 cases');
    assert.equal((await call(`/incoming/${earlyVoided.id}`, { method: 'DELETE' })).status, 204);
    assert.equal(await stock(), start + 2);

    await read([bill(early.delivery_no, '12/07/26'), bill(late.delivery_no, '12/06/26')]);
    assert.equal((await truck(early.truckload_id)).day, '2026-12-07');
    assert.equal((await truck(late.truckload_id)).day, '2026-12-06');
    assert.deepEqual(await deltas(early.id), [2], 'moved to the start: its cases are added');
    assert.deepEqual(await deltas(late.id), [2, -2], 'moved before the start: they are taken back');
    assert.deepEqual(await deltas(earlyVoided.id), [], 'voided: nothing');
    assert.equal(await stock(), start + 2);
  });
});
