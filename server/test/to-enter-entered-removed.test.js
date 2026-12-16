// "To enter": the papers already entered taken out of a set without asking (migration 075,
// lib/photoSets.js dropEntered, lib/enteredDuplicate.js), and the second reading asked for
// by two devices at once sent to the reader only once (routes/paperPhotos.js).
//
// A device reading a set ahead says which papers are SIVs already entered with nothing in
// doubt; the server checks each again — a live SIV holds the Delivery No, the second
// reader read that Delivery No on every photo, every figure is the SIV's own — and keeps
// any it cannot prove. No real reader: a stand-in adapter answers made-up readings. Every
// number is invented.
const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const express = require('express');
const cookieParser = require('cookie-parser');
const jwt = require('jsonwebtoken');

process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgresql://localhost/leyble_hub';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret-key-32-chars-minimum!!';

const db = require('../src/db');
const incomingRoutes = require('../src/routes/incoming');
const paperPhotoRoutes = require('../src/routes/paperPhotos');
const photoSetRoutes = require('../src/routes/photoSets');
const { errorHandler } = require('../src/middleware/errorHandler');
const secondReader = require('../src/lib/secondReader');
const spending = require('../src/lib/secondReader/spending');
const { firstDifference } = require('../src/lib/enteredDuplicate');

const MIGRATION = fs.readFileSync(path.join(__dirname, '../db/migrations/075_photo_set_entered_removed.sql'), 'utf8');

const fakePhoto = () => {
  const b = crypto.randomBytes(1024);
  b[0] = 0xff; b[1] = 0xd8; b[2] = 0xff;
  return b;
};

describe('migration 075', () => {
  it('runs twice and changes nothing the second time', async () => {
    await db.query(MIGRATION);
    await db.query(MIGRATION);
    const { rows } = await db.query(
      `SELECT column_default, is_nullable FROM information_schema.columns
        WHERE table_name = 'paper_photo_sets' AND column_name = 'entered_removed'`);
    assert.deepEqual(rows, [{ column_default: '0', is_nullable: 'NO' }]);
  });
});

describe('the figures of a paper against the SIV entered', () => {
  const siv = {
    delivery_no: '801234567', order_no: '4400001', load_no: '5550001', invoice_date: '2026-12-03', payment_terms_days: 7,
    printed_total: '3500.00', containers_amount: '0.00',
    items: [{ article_no: '900103', cases: 4, unit_price: '480.00', discount_per_case: null },
      { article_no: '900104', cases: 8, unit_price: '200.00', discount_per_case: '2.50' }],
    empties: [{ code: '501', delivered: 42, returned: 40, deposit_per_case: '60.00' }],
  };
  const paper = {
    delivery_no: '801234567', order_no: '4400001', load_no: '0005550001', invoice_date: '2026-12-03', payment_terms_days: 7,
    printed_total: '3,500.00', containers_amount: '0', // as the form holds them
    items: [{ article_no: '900 103', cases: 4, unit_price: '480', discount_per_case: null },
      { article_no: '900104', cases: '8', unit_price: '200.00', discount_per_case: '-2.50' }],
    empties: [{ code: '501', delivered: 42, returned: 40, deposit_per_case: '60.00' }],
  };

  it('the same in every figure, compared as values', () => {
    assert.equal(firstDifference(paper, siv), null);
  });

  it('one figure different, a row more or less, or a value unread: never the same', () => {
    assert.equal(firstDifference({ ...paper, items: [paper.items[0], { ...paper.items[1], cases: 9 }] }, siv), 'item 2');
    assert.equal(firstDifference({ ...paper, printed_total: '3500.01' }, siv), 'printed_total');
    assert.equal(firstDifference({ ...paper, invoice_date: '2026-12-04' }, siv), 'invoice_date');
    assert.equal(firstDifference({ ...paper, items: [paper.items[0]] }, siv), 'items');
    assert.equal(firstDifference({ ...paper, empties: [] }, siv), 'empties');
    assert.equal(firstDifference({ ...paper, empties: [{ ...paper.empties[0], returned: 41 }] }, siv), 'empties row 1');
    assert.equal(firstDifference({ ...paper, order_no: null }, siv), 'order_no', 'unread is not the same as read');
    assert.equal(firstDifference({ ...paper, payment_terms_days: 'seven' }, siv), 'payment_terms_days');
    assert.equal(firstDifference(null, siv), 'missing');
  });
});

describe('papers already entered taken out of a "To enter" set (routes)', () => {
  let server;
  let baseUrl;
  let token;
  let userId;
  let productId;
  const photoIds = new Set();
  const setIds = new Set();
  const deliveryIds = new Set();
  const truckloadIds = new Set();
  const stamp = String(Date.now() % 100_000).padStart(5, '0');
  let n = 0;
  const nextNo = () => `8${stamp}${String(++n).padStart(3, '0')}`;
  // What the stand-in reader answers for each photo, by its bytes' SHA-256.
  const answers = new Map();
  let adapterCalls;
  let delayMs;
  const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
  const standIn = {
    name: 'stand-in', prices: { input: 4, output: 20 },
    read: async ({ bytes }) => {
      adapterCalls.push(sha(bytes));
      if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
      return { answer: answers.get(sha(bytes)), usage: { input_tokens: 1000, output_tokens: 500 }, model: 'stand-in' };
    },
  };

  before(async () => {
    const { rows: [admin] } = await db.query(`SELECT id, email, full_name, role FROM users WHERE email = 'alvin@leyblestore.com'`);
    userId = admin.id;
    token = jwt.sign({ id: admin.id, email: admin.email, role: admin.role, full_name: admin.full_name }, process.env.JWT_SECRET);
    const { rows: [p] } = await db.query(
      `INSERT INTO products (name, category, unit, sku, base_wholesale_price, deposit_fee, current_stock, is_active)
       VALUES ('TEST_ENTERED_A', 'Softdrinks', 'case', $1, 100, 0, 100, TRUE) RETURNING id`, [`TEST_ENTERED_${stamp}`]);
    productId = p.id;
    const app = express();
    app.use(express.json({ limit: '10mb' }));
    app.use(cookieParser());
    app.use('/api/v1/incoming/photos', paperPhotoRoutes);
    app.use('/api/v1/incoming/photo-sets', photoSetRoutes);
    app.use('/api/v1/incoming', incomingRoutes);
    app.use(errorHandler);
    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, resolve));
    baseUrl = `http://localhost:${server.address().port}/api/v1`;
  });

  beforeEach(() => {
    adapterCalls = [];
    delayMs = 0;
    secondReader.__setAdapter(standIn);
  });

  after(async () => {
    secondReader.__setAdapter(null);
    if (server) await new Promise((resolve) => server.close(resolve));
    const ids = [...photoIds];
    await db.query('DELETE FROM second_reader_calls WHERE photo_id = ANY($1::int[]) OR created_by = $2', [ids, userId]);
    await db.query('DELETE FROM paper_photo_sets WHERE id = ANY($1::int[])', [[...setIds]]);
    await db.query('DELETE FROM paper_photos WHERE id = ANY($1::int[])', [ids]);
    const dIds = [...deliveryIds];
    const { rows } = await db.query('SELECT DISTINCT truckload_id FROM supplier_deliveries WHERE id = ANY($1::int[])', [dIds]);
    rows.forEach((r) => truckloadIds.add(r.truckload_id));
    const tIds = [...truckloadIds];
    await db.query('DELETE FROM supplier_article_matches WHERE product_id = $1', [productId]);
    await db.query('DELETE FROM inventory_audit_logs WHERE product_id = $1', [productId]);
    await db.query("DELETE FROM activity_logs WHERE entity_type = 'delivery' AND entity_id = ANY($1::int[])", [dIds]);
    await db.query("DELETE FROM activity_logs WHERE entity_type = 'truckload' AND entity_id = ANY($1::int[])", [tIds]);
    await db.query('DELETE FROM supplier_deliveries WHERE id = ANY($1::int[])', [dIds]);
    await db.query('DELETE FROM supplier_delivery_items WHERE product_id = $1', [productId]);
    await db.query('DELETE FROM supplier_truckload_keys WHERE truckload_id = ANY($1::int[])', [tIds]);
    await db.query('DELETE FROM supplier_truckloads WHERE id = ANY($1::int[])', [tIds]);
    await db.query('DELETE FROM products WHERE id = $1', [productId]);
  });

  async function call(p, { method = 'GET', body, raw } = {}) {
    const res = await fetch(`${baseUrl}${p}`, {
      method,
      headers: { 'Content-Type': raw ? 'image/jpeg' : 'application/json', Authorization: `Bearer ${token}` },
      body: raw || (body === undefined ? undefined : JSON.stringify(body)),
    });
    const ct = res.headers.get('content-type') || '';
    return { status: res.status, body: ct.includes('application/json') ? await res.json() : null };
  }

  /** An SIV entered, as the review would have entered it. */
  async function enter(deliveryNo, over = {}) {
    const r = await call('/incoming', {
      method: 'POST',
      body: {
        supplier_name: 'Coca-Cola', delivery_no: deliveryNo, order_no: '4400001', load_no: `55${stamp}`,
        invoice_date: '2026-12-03', payment_terms_days: 7, received_at: '2026-12-02', containers_amount: '0.00',
        printed_total: '960.00',
        items: [{ product_id: productId, article_no: '900103', cases: 2, unit_price: '480.00' }],
        ...over,
      },
    });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    deliveryIds.add(r.body.id);
    return r.body;
  }
  /** The paper read off the photo, as the device sends it. */
  const figures = (deliveryNo, over = {}) => ({
    delivery_no: deliveryNo, order_no: '4400001', load_no: `55${stamp}`, invoice_date: '2026-12-03',
    payment_terms_days: 7, printed_total: '960.00', containers_amount: '0.00',
    items: [{ article_no: '900103', cases: 2, unit_price: '480.00', discount_per_case: null }], empties: [], ...over,
  });
  /** What a careful reader answers for that paper. */
  const answerFor = (deliveryNo) => ({
    delivery_no: deliveryNo, order_no: '4400001', load_no: `55${stamp}`, date: '12/03/2026', payment_terms_days: '7',
    page_number: '1', page_count: '1',
    items: [{ article_no: '900103', description: 'SAMPLE LEMON', cases: '2', unit_price: '480.00', amount: '960.00', cash_discount_per_case: '', cash_discount_amount: '' }],
    sub_total_cases: '2', empties: [], empties_total_count: '', empties_total_amount: '', has_transaction_summary: true,
    products: '960.00', discount: '0.00', containers: '0.00', total: '960.00', concluded: [], returns: [],
  });
  /** A set of photos, each of the paper with that Delivery No, all in; each read a second time unless told not to. */
  async function setOf(deliveryNos, { read = true, readAs = {}, count = deliveryNos.length } = {}) {
    const s = await call('/incoming/photo-sets', {
      method: 'POST', body: { client_key: `set-${crypto.randomUUID()}`, taken_at: new Date().toISOString(), photo_count: count ?? undefined },
    });
    setIds.add(s.body.set.id);
    const ids = [];
    for (const [i, no] of deliveryNos.entries()) {
      const bytes = fakePhoto();
      answers.set(sha(bytes), answerFor(readAs[i] || no));
      const up = await call(`/incoming/photos?kind=page&set_id=${s.body.set.id}&set_order=${i + 1}`, { method: 'POST', raw: bytes });
      photoIds.add(up.body.id);
      ids.push(up.body.id);
      if (read) {
        const r = await call(`/incoming/photos/${up.body.id}/reading`, { method: 'POST', body: { kind: 'siv', page_n: 1, page_of: 1 } });
        assert.ok(r.body.reading, 'read');
      }
    }
    return { id: s.body.set.id, photos: ids };
  }
  const drop = (setId, papers, device = 'dev-reading-ahead-1') => call(`/incoming/photo-sets/${setId}/drop-entered`, {
    method: 'POST', body: { device_key: device, papers },
  });
  const listed = async (setId) => (await call('/incoming/photo-sets')).body.sets.find((s) => s.id === setId) || null;

  it('a mixed set: the paper already entered goes, its photo with it; the new paper stays, and the set says how many went', async () => {
    const dup = nextNo();
    const fresh = nextNo();
    const entered = await enter(dup);
    const set = await setOf([fresh, dup]);
    const r = await drop(set.id, [{ photo_ids: [set.photos[1]], figures: figures(dup) }]);
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.removed, [set.photos[1]]);
    assert.deepEqual(r.body.papers, [{ delivery_no: dup, removed: true }]);
    assert.equal(r.body.closed, false);
    const s = await listed(set.id);
    assert.deepEqual(s.photos.map((p) => p.id), [set.photos[0]], 'the new paper stays');
    assert.equal(s.entered_removed, 1);
    assert.equal(s.photo_count, 1, 'the count comes down with it');
    assert.equal(s.arriving, false, 'never "still arriving" for want of the photo taken out');
    assert.equal((await call(`/incoming/photos/${set.photos[1]}`)).status, 404, 'thrown away like a thrown-away set\'s photo');
    const { rows: [still] } = await db.query('SELECT id, voided_at FROM supplier_deliveries WHERE id = $1', [entered.id]);
    assert.equal(still.voided_at, null, 'the SIV entered is untouched');
  });

  it('a set of nothing but papers already entered closes as thrown away and leaves "To enter"; the SIV keeps its own photo', async () => {
    const dup = nextNo();
    const set = await setOf([dup]);
    // The photo the SIV was entered with is the same photo: it stays with the SIV.
    const entered = await enter(dup, { photo_ids: [set.photos[0]] });
    const r = await drop(set.id, [{ photo_ids: set.photos, figures: figures(dup) }]);
    assert.equal(r.body.closed, true);
    assert.equal(await listed(set.id), null, 'gone from "To enter"');
    const { rows: [s] } = await db.query('SELECT closed_how, entered_removed FROM paper_photo_sets WHERE id = $1', [set.id]);
    assert.deepEqual(s, { closed_how: 'thrown', entered_removed: 1 });
    const kept = await call(`/incoming/photos?delivery_id=${entered.id}`);
    assert.deepEqual(kept.body.map((p) => p.id), set.photos, 'the entered SIV keeps its own photos');
  });

  it('one figure different: the paper stays', async () => {
    const dup = nextNo();
    await enter(dup);
    const set = await setOf([dup]);
    const r = await drop(set.id, [{ photo_ids: set.photos, figures: figures(dup, { items: [{ article_no: '900103', cases: 3, unit_price: '480.00' }] }) }]);
    assert.deepEqual(r.body.papers, [{ delivery_no: dup, removed: false, why: 'figures_differ', differs: 'item 1' }],
      'which figure, by name only');
    assert.deepEqual(r.body.removed, []);
    assert.equal((await listed(set.id)).photos.length, 1);
    assert.equal((await listed(set.id)).entered_removed, 0);
  });

  it('the second reader read another Delivery No, or did not read it at all (its limit reached): the paper stays', async () => {
    const dup = nextNo();
    await enter(dup);
    const differ = await setOf([dup], { readAs: { 0: dup.replace(/.$/, (d) => String((Number(d) + 1) % 10)) } });
    assert.equal((await drop(differ.id, [{ photo_ids: differ.photos, figures: figures(dup) }])).body.papers[0].why, 'readers_differ');
    const unread = await setOf([dup], { read: false });
    assert.equal((await drop(unread.id, [{ photo_ids: unread.photos, figures: figures(dup) }])).body.papers[0].why, 'readers_differ');
    assert.equal((await listed(unread.id)).photos.length, 1);
  });

  it('not entered, or entered and voided: the paper stays', async () => {
    const no = nextNo();
    const set = await setOf([no]);
    assert.equal((await drop(set.id, [{ photo_ids: set.photos, figures: figures(no) }])).body.papers[0].why, 'not_entered');
    const voided = await enter(no);
    await db.query('UPDATE supplier_deliveries SET voided_at = NOW() WHERE id = $1', [voided.id]);
    assert.equal((await drop(set.id, [{ photo_ids: set.photos, figures: figures(no) }])).body.papers[0].why, 'not_entered');
  });

  it('a photo not in the set is never taken out of it; a set held by another device or closed is refused', async () => {
    const dup = nextNo();
    await enter(dup);
    const set = await setOf([dup]);
    const other = await setOf([nextNo()]);
    assert.equal((await drop(set.id, [{ photo_ids: other.photos, figures: figures(dup) }])).body.papers[0].why, 'not_in_set');
    await call(`/incoming/photo-sets/${set.id}/hold`, { method: 'POST', body: { device_key: 'dev-entering-it-2' } });
    const held = await drop(set.id, [{ photo_ids: set.photos, figures: figures(dup) }]);
    assert.equal(held.status, 409);
    assert.equal(held.body.code, 'held');
    // The device holding it may: it read it itself.
    assert.equal((await drop(set.id, [{ photo_ids: set.photos, figures: figures(dup) }], 'dev-entering-it-2')).body.closed, true);
    const closed = await drop(set.id, [{ photo_ids: set.photos, figures: figures(dup) }], 'dev-entering-it-2');
    assert.equal(closed.status, 409);
    assert.equal(closed.body.code, 'set_closed');
    assert.equal((await drop(set.id, 'nope')).status, 400);
  });

  // ── A set is only ever emptied once its photos are all in ──────────────────

  it('a set with a photo still to come is left alone: nothing is taken out, it stays open, and the photo still to come lands', async () => {
    const dup = nextNo();
    await enter(dup);
    // Two photos said, one in so far — and that one is a paper already entered.
    const set = await setOf([dup], { count: 2 });
    const r = await drop(set.id, [{ photo_ids: set.photos, figures: figures(dup) }]);
    assert.equal(r.status, 409, 'refused while its photos are still arriving');
    assert.equal(r.body.code, 'arriving');
    const s = await listed(set.id);
    assert.ok(s, 'still in "To enter"');
    assert.deepEqual(s.photos.map((p) => p.id), set.photos, 'nothing taken out');
    assert.equal(s.photo_count, 2);
    const late = await call(`/incoming/photos?kind=page&set_id=${set.id}&set_order=2`, { method: 'POST', raw: fakePhoto() });
    assert.equal(late.status, 201, 'the photo still to come is taken');
    photoIds.add(late.body.id);
    assert.equal((await listed(set.id)).photos.length, 2);
  });

  it('a set whose photo count was never said (an older app) is never emptied and closed: a photo sent later still lands', async () => {
    const dup = nextNo();
    await enter(dup);
    const set = await setOf([dup], { count: null });
    const r = await drop(set.id, [{ photo_ids: set.photos, figures: figures(dup) }]);
    assert.equal(r.status, 409);
    assert.equal(r.body.code, 'arriving', 'the server cannot know its photos are all in');
    assert.equal((await listed(set.id)).photos.length, 1, 'nothing taken out');
    const late = await call(`/incoming/photos?kind=page&set_id=${set.id}&set_order=2`, { method: 'POST', raw: fakePhoto() });
    assert.equal(late.status, 201, 'the older app\'s next photo is taken');
    photoIds.add(late.body.id);
  });

  // ── One trip to the database however many papers ───────────────────────────

  it('taking papers out costs the same number of queries for eight papers as for one', async () => {
    const photoSets = require('../src/lib/photoSets');
    const counted = async (howMany) => {
      const nos = Array.from({ length: howMany }, () => nextNo());
      for (const no of nos) await enter(no);
      const set = await setOf([...nos, nextNo()]); // one new paper stays, so the set stays open
      const client = await db.connect();
      const real = client.query;
      let queries = 0;
      try {
        await real.call(client, 'BEGIN');
        client.query = (...a) => { queries += 1; return real.apply(client, a); };
        const out = await photoSets.dropEntered(client, set.id, {
          device: 'dev-reading-ahead-1', userId,
          papers: nos.map((no, i) => ({ photo_ids: [set.photos[i]], figures: figures(no) })),
        });
        client.query = real;
        await real.call(client, 'COMMIT');
        assert.equal(out.removed.length, howMany, 'every paper already entered went');
        assert.equal(out.closed, false);
      } finally {
        client.query = real;
        client.release();
      }
      return queries;
    };
    const one = await counted(1);
    const eight = await counted(8);
    assert.equal(eight, one, `one paper took ${one} queries, eight took ${eight}`);
    assert.ok(one <= 14, `${one} queries for a take-out`);
  });

  // ── A page the paid reader could not use is not paid for by every device ───

  it('a page the reader answered but could not be used: a second device reading ahead is answered from that, the reader is not paid again', async () => {
    const set = await setOf([nextNo()], { read: false });
    const { rows: [ph] } = await db.query('SELECT sha256 FROM paper_photos WHERE id = $1', [set.photos[0]]);
    answers.set(ph.sha256, null); // the reader answers, and its answer has not the shape of a reading
    const ahead = () => call(`/incoming/photos/${set.photos[0]}/reading`, { method: 'POST', body: { kind: 'siv', page_n: 1, page_of: 1, ahead: true } });
    const first = await ahead();
    assert.equal(first.body.no_reading, 'unusable');
    assert.equal(adapterCalls.length, 1);
    const second = await ahead();
    assert.equal(second.body.no_reading, 'unusable', 'the same answer');
    assert.equal(adapterCalls.length, 1, 'the reader is not called again for a device reading ahead');
    const { rows } = await db.query('SELECT count(*)::int AS n FROM second_reader_calls WHERE photo_id = $1', [set.photos[0]]);
    assert.equal(rows[0].n, 1, 'one call against the monthly limit');
    // The device that opened the set, asking by itself or on Try again: the reader is asked again.
    answers.set(ph.sha256, answerFor(nextNo()));
    const open = await call(`/incoming/photos/${set.photos[0]}/reading`, { method: 'POST', body: { kind: 'siv', page_n: 1, page_of: 1 } });
    assert.ok(open.body.reading, 'read this time');
    assert.equal(adapterCalls.length, 2);
    assert.ok((await ahead()).body.reading, 'and a device reading ahead now gets the reading kept');
    assert.equal(adapterCalls.length, 2);
  });

  it('two devices asking for the same page\'s second reading at once: it is sent to the reader once, and both get it', async () => {
    const set = await setOf([nextNo()], { read: false });
    delayMs = 150;
    const ask = () => call(`/incoming/photos/${set.photos[0]}/reading`, { method: 'POST', body: { kind: 'siv', page_n: 1, page_of: 1 } });
    const [a, b] = await Promise.all([ask(), ask()]);
    assert.equal(adapterCalls.length, 1, 'one call to the reader');
    assert.deepEqual(a.body.reading, b.body.reading);
    const { rows } = await db.query('SELECT count(*)::int AS n FROM second_reader_calls WHERE photo_id = $1', [set.photos[0]]);
    assert.equal(rows[0].n, 1, 'one call recorded against the monthly limit');
    // Asked again later: answered from what was kept, at no cost.
    await ask();
    assert.equal(adapterCalls.length, 1);
  });

  it('the monthly limit reached: a page read ahead is not read, and nothing is spent', async () => {
    const real = spending.limitReached;
    spending.limitReached = async () => true;
    try {
      const set = await setOf([nextNo()], { read: false });
      const r = await call(`/incoming/photos/${set.photos[0]}/reading`, { method: 'POST', body: { kind: 'siv', page_n: 1, page_of: 1 } });
      assert.equal(r.body.no_reading, 'limit');
      assert.equal(adapterCalls.length, 0);
    } finally {
      spending.limitReached = real;
    }
  });
});
