// ADR 0027 piece 3 — entering SIVs from "To enter" on the website, the server's side:
// an SIV with no device reference is taken and reads right wherever its reference is
// listed; the website holds a set under its own id like any device and closes it for
// every device; a page already read is answered from the reading kept, never paid for
// twice; and the one new rule, the website saying which paper a page is (rekind), which
// only the website can use.
//
// No real reader is ever called: a stand-in adapter answers. Every number and every
// "photo" here is invented.
const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const express = require('express');
const cookieParser = require('cookie-parser');
const jwt = require('jsonwebtoken');
const http = require('node:http');

process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgresql://localhost/leyble_hub';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret-key-32-chars-minimum!!';

const db = require('../src/db');
const incomingRoutes = require('../src/routes/incoming');
const paperPhotoRoutes = require('../src/routes/paperPhotos');
const photoSetRoutes = require('../src/routes/photoSets');
const truckloadRoutes = require('../src/routes/truckloads');
const { errorHandler } = require('../src/middleware/errorHandler');
const secondReader = require('../src/lib/secondReader');
const { WEBSITE_CLIENT_HEADER, WEBSITE_CLIENT_VALUE } = require('../src/lib/websiteClient');

const SIV_ANSWER = {
  delivery_no: '809000777', order_no: '1100000777', load_no: '0051777', date: '12/09/2026',
  payment_terms_days: '7', page_number: '1', page_count: '1',
  items: [{ article_no: '900001', description: 'TEST COLA 1L', cases: '10', unit_price: '100.00', amount: '1,000.00',
    cash_discount_per_case: '', cash_discount_amount: '' }],
  sub_total_cases: '10', empties: [], empties_total_count: '', empties_total_amount: '',
  has_transaction_summary: true, products: '1,000.00', discount: '', containers: '0.00', total: '1,000.00',
  concluded: [], returns: [],
};
const MANIFEST_ANSWER = {
  shipment_no: '0051777', delivery_date: '10.12.2026', page_number: '1', page_count: '1',
  rows: [{ kind: 'article', article_no: '900001', description: 'TEST COLA 1L', cases: '10' }],
  total_delivered: '10', concluded: [],
};

const fakePhoto = () => {
  const b = crypto.randomBytes(1024);
  b[0] = 0xff; b[1] = 0xd8; b[2] = 0xff;
  return b;
};

describe('ADR 0027 piece 3 — the website enters SIVs from "To enter"', () => {
  let server;
  let baseUrl;
  let token;
  let userId;
  const productIds = [];
  const photoIds = new Set();
  const setIds = new Set();
  const deliveryIds = new Set();
  const truckloadIds = new Set();
  const stamp = Date.now() % 1_000_000;
  let n = 0;
  const nextNo = () => `8${String(stamp).padStart(6, '0')}${String(++n).padStart(2, '0')}`;
  let adapterCalls;
  let answerFor;
  const standIn = {
    name: 'stand-in', prices: { input: 4, output: 20 },
    read: async (input) => {
      adapterCalls.push(input);
      return { answer: answerFor(input), usage: { input_tokens: 1000, output_tokens: 500 }, model: 'stand-in' };
    },
  };
  // Which paper the reader was asked to read: its instruction names it.
  const askedAs = (input) => (/Load Manifest/.test(input.instruction) ? 'manifest' : 'siv');

  before(async () => {
    const { rows: [admin] } = await db.query(`SELECT id, email, full_name, role FROM users WHERE is_active ORDER BY id LIMIT 1`);
    userId = admin.id;
    token = jwt.sign({ id: admin.id, email: admin.email, role: admin.role, full_name: admin.full_name }, process.env.JWT_SECRET);
    const { rows: [p] } = await db.query(
      `INSERT INTO products (name, category, unit, sku, base_wholesale_price, deposit_fee, current_stock, is_active)
       VALUES ('TEST_WEBSIV_A', 'Softdrinks', 'case', $1, 100, 0, 100, TRUE) RETURNING id`, [`TEST_WEBSIV_${stamp}`]);
    productIds.push(p.id);
    const app = express();
    app.use(express.json({ limit: '10mb' }));
    app.use(cookieParser());
    app.use('/api/v1/incoming/photos', paperPhotoRoutes);
    app.use('/api/v1/incoming/photo-sets', photoSetRoutes);
    app.use('/api/v1/incoming/truckloads', truckloadRoutes);
    app.use('/api/v1/incoming', incomingRoutes);
    app.use(errorHandler);
    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, resolve));
    baseUrl = `http://localhost:${server.address().port}/api/v1`;
  });

  beforeEach(() => {
    adapterCalls = [];
    answerFor = (input) => (askedAs(input) === 'manifest' ? MANIFEST_ANSWER : SIV_ANSWER);
    secondReader.__setAdapter(standIn);
  });

  after(async () => {
    secondReader.__setAdapter(null);
    if (server) await new Promise((resolve) => server.close(resolve));
    const ids = [...photoIds];
    await db.query('DELETE FROM second_reader_calls WHERE photo_id = ANY($1::int[])', [ids]);
    await db.query('DELETE FROM paper_photo_sets WHERE id = ANY($1::int[])', [[...setIds]]);
    const dIds = [...deliveryIds];
    const { rows } = await db.query('SELECT DISTINCT truckload_id FROM supplier_deliveries WHERE id = ANY($1::int[])', [dIds]);
    rows.forEach((r) => truckloadIds.add(r.truckload_id));
    const tIds = [...truckloadIds].filter(Boolean);
    await db.query('DELETE FROM paper_photos WHERE id = ANY($1::int[])', [ids]);
    await db.query('DELETE FROM inventory_audit_logs WHERE product_id = ANY($1::int[])', [productIds]);
    await db.query("DELETE FROM activity_logs WHERE entity_type = 'delivery' AND entity_id = ANY($1::int[])", [dIds]);
    await db.query("DELETE FROM activity_logs WHERE entity_type = 'truckload' AND entity_id = ANY($1::int[])", [tIds]);
    await db.query('DELETE FROM supplier_deliveries WHERE id = ANY($1::int[])', [dIds]);
    await db.query('DELETE FROM supplier_delivery_items WHERE product_id = ANY($1::int[])', [productIds]);
    await db.query('DELETE FROM supplier_truckload_keys WHERE truckload_id = ANY($1::int[])', [tIds]);
    await db.query('DELETE FROM supplier_truckloads WHERE id = ANY($1::int[])', [tIds]);
    await db.query('DELETE FROM supplier_article_matches WHERE product_id = ANY($1::int[])', [productIds]);
    await db.query('DELETE FROM products WHERE id = ANY($1::int[])', [productIds]);
  });

  // The website: marked by the forwarder, signed in by the cookie alone, never a Bearer.
  // The tablet: a Bearer token, never the mark.
  const WEBSITE = { [WEBSITE_CLIENT_HEADER]: WEBSITE_CLIENT_VALUE };
  async function call(p, { method = 'GET', body, raw, as = 'website' } = {}) {
    const auth = as === 'website' ? { ...WEBSITE, Cookie: `jwt=${token}` } : { Authorization: `Bearer ${token}` };
    const res = await fetch(`${baseUrl}${p}`, {
      method,
      headers: { 'Content-Type': raw ? 'image/jpeg' : 'application/json', ...auth },
      body: raw || (body === undefined ? undefined : JSON.stringify(body)),
    });
    const ct = res.headers.get('content-type') || '';
    return { status: res.status, body: ct.includes('application/json') ? await res.json() : Buffer.from(await res.arrayBuffer()) };
  }
  // A tablet takes the photos: a set, its photos as unread pages.
  const takenSet = async (count) => {
    const key = `set-${crypto.randomUUID()}`;
    const { body: { set } } = await call('/incoming/photo-sets', { method: 'POST', as: 'tablet', body: { client_key: key, taken_at: new Date().toISOString(), photo_count: count } });
    setIds.add(set.id);
    const ids = [];
    for (let i = 0; i < count; i += 1) {
      const r = await call(`/incoming/photos?kind=page&set_id=${set.id}&set_order=${i + 1}`, { method: 'POST', raw: fakePhoto(), as: 'tablet' });
      photoIds.add(r.body.id);
      ids.push(r.body.id);
    }
    return { set, key, ids };
  };
  const row = async (id) => (await db.query('SELECT * FROM paper_photos WHERE id = $1', [id])).rows[0];
  const siv = (over = {}) => ({
    supplier_name: 'Coca-Cola', delivery_no: nextNo(), load_no: null, received_at: '2026-12-09', containers_amount: '0.00',
    items: [{ product_id: productIds[0], article_no: '900001', cases: 10, unit_price: '100.00' }],
    ...over,
  });
  const postSiv = async (body, opts) => {
    const r = await call('/incoming', { method: 'POST', body, ...opts });
    if (r.body?.id) deliveryIds.add(r.body.id);
    if (r.body?.truckload_id) truckloadIds.add(r.body.truckload_id);
    return r;
  };

  it('an SIV from the website carries no device reference: it is entered, stock goes up, and it lists with none', async () => {
    const before0 = (await db.query('SELECT current_stock FROM products WHERE id = $1', [productIds[0]])).rows[0].current_stock;
    const body = siv({ request_key: `rk-${crypto.randomUUID()}` });
    const made = await postSiv(body);
    assert.equal(made.status, 201);
    assert.equal(made.body.delivery_ref, null, 'no reference is invented for it');
    const stock = (await db.query('SELECT current_stock FROM products WHERE id = $1', [productIds[0]])).rows[0].current_stock;
    assert.equal(Number(stock), Number(before0) + 10);
    const { rows: [kept] } = await db.query('SELECT receipt_station, receipt_device, receipt_sequence, delivery_ref FROM supplier_deliveries WHERE id = $1', [made.body.id]);
    assert.deepEqual(kept, { receipt_station: null, receipt_device: null, receipt_sequence: null, delivery_ref: null });

    // Where an SIV's reference is listed: each still answers, with none.
    const sivs = await call('/incoming/sivs');
    const listed = sivs.body.find((s) => s.id === made.body.id);
    assert.ok(listed, 'on the list by SIV');
    assert.equal(listed.delivery_ref, null);
    assert.equal(listed.delivery_no, body.delivery_no);
    const trucks = await call('/incoming/truckloads');
    const truck = trucks.body.find((t) => t.id === made.body.truckload_id);
    assert.equal(truck.sivs.find((s) => s.id === made.body.id).delivery_ref, null, 'in its truckload');
    assert.equal((await call(`/incoming/${made.body.id}`)).body.delivery_no, body.delivery_no, 'and opened');

    // Sent again with the same retry key (a save that got no answer): the same SIV, once.
    const again = await postSiv(body);
    assert.equal(again.status, 200);
    assert.equal(again.body.id, made.body.id);
    // The same Delivery No as a new save is refused, as on a tablet.
    const dup = await postSiv({ ...body, request_key: `rk-${crypto.randomUUID()}` });
    assert.equal(dup.status, 409);
    assert.equal(dup.body.code, 'duplicate_delivery_no');
  });

  it('two SIVs from the website, both with no reference, never collide on it', async () => {
    const a = await postSiv(siv());
    const b = await postSiv(siv());
    assert.deepEqual([a.status, b.status], [201, 201]);
    assert.notEqual(a.body.id, b.body.id);
  });

  it('the website holds a set under its own id; a tablet sees it held, and by whom; closing it takes it off every list', async () => {
    const { set, ids } = await takenSet(2);
    const browser = `dev-${crypto.randomUUID()}`;
    const held = await call(`/incoming/photo-sets/${set.id}/hold`, { method: 'POST', body: { device_key: browser } });
    assert.equal(held.status, 200);
    assert.deepEqual(held.body.set.photos.map((p) => p.kind), ['page', 'page'], 'each photo says what the server knows it to be');

    const tabletList = await call('/incoming/photo-sets', { as: 'tablet' });
    const seen = tabletList.body.sets.find((s) => s.id === set.id);
    assert.equal(seen.holder.device, browser);
    assert.equal(seen.holder.by, userId);
    assert.ok(seen.holder.by_name, 'and by whom');
    const refused = await call(`/incoming/photo-sets/${set.id}/hold`, { method: 'POST', as: 'tablet', body: { device_key: 'device-tablet-0001' } });
    assert.equal(refused.status, 409);
    assert.equal(refused.body.code, 'held');

    // Confirm on the website: the SIV with its photo, then the set closed with the other photo thrown away.
    const made = await postSiv(siv({ photo_ids: [ids[0]] }));
    assert.equal(made.status, 201);
    assert.equal((await row(ids[0])).delivery_id, made.body.id, 'the photo is kept with its SIV');
    assert.equal((await row(ids[0])).kind, 'siv');
    const closed = await call(`/incoming/photo-sets/${set.id}/close`, { method: 'POST', body: { device_key: browser, how: 'entered', discard: ids } });
    assert.equal(closed.status, 200);
    assert.equal(closed.body.discarded, 1, 'only the photo no SIV holds goes');
    assert.ok(await row(ids[0]), 'the entered SIV keeps its photo whatever the list said');
    assert.equal(await row(ids[1]), undefined);
    const after0 = await call('/incoming/photo-sets', { as: 'tablet' });
    assert.equal(after0.body.sets.some((s) => s.id === set.id), false, 'gone from "To enter" on the tablet');
  });

  it('a page a tablet already read is answered to the website from the reading kept: the reader is not paid twice', async () => {
    const { ids } = await takenSet(1);
    const first = await call(`/incoming/photos/${ids[0]}/reading`, { method: 'POST', as: 'tablet', body: { kind: 'siv', page_n: 1, page_of: 1, ahead: true } });
    assert.equal(first.body.reading.header.delivery_no, '809000777');
    assert.equal(adapterCalls.length, 1);
    const web = await call(`/incoming/photos/${ids[0]}/reading`, { method: 'POST', body: { kind: 'siv' } });
    assert.equal(web.status, 200);
    assert.deepEqual(web.body.reading, first.body.reading);
    assert.equal(adapterCalls.length, 1, 'answered from what was kept');
    const { rows: [calls] } = await db.query('SELECT count(*)::int AS n FROM second_reader_calls WHERE photo_id = $1', [ids[0]]);
    assert.equal(calls.n, 1);
  });

  it('a page nobody read yet is read once for the website as its guess, kept for the next ask, and stays unread', async () => {
    const { ids } = await takenSet(1);
    const a = await call(`/incoming/photos/${ids[0]}/reading`, { method: 'POST', body: { kind: 'siv', guess: true } });
    const b = await call(`/incoming/photos/${ids[0]}/reading`, { method: 'POST', body: { kind: 'siv', guess: true } });
    assert.equal(a.body.reading.kind, 'siv');
    assert.deepEqual(b.body.reading, a.body.reading);
    assert.equal(adapterCalls.length, 1);
    assert.equal((await row(ids[0])).kind, 'page', 'a guess teaches the server nothing');
    // Guessed the other way, it is read as that paper, never answered with the first guess's reading.
    const m = await call(`/incoming/photos/${ids[0]}/reading`, { method: 'POST', body: { kind: 'manifest', guess: true } });
    assert.equal(m.body.reading.kind, 'manifest');
    assert.equal((await row(ids[0])).kind, 'page');
    // Entered, the SIV's photo is an SIV page from then on.
    const made = await postSiv(siv({ photo_ids: [ids[0]] }));
    assert.equal(made.status, 201);
    assert.equal((await row(ids[0])).kind, 'siv');
    // A tablet asking for it now is answered from the SIV reading kept, at no cost.
    const t = await call(`/incoming/photos/${ids[0]}/reading`, { method: 'POST', as: 'tablet', body: { kind: 'siv' } });
    assert.deepEqual(t.body.reading, a.body.reading);
    assert.equal(adapterCalls.length, 2);
  });

  it('only the website can guess: a tablet naming a page still teaches the server, as before', async () => {
    const { ids } = await takenSet(1);
    const r = await call(`/incoming/photos/${ids[0]}/reading`, { method: 'POST', as: 'tablet', body: { kind: 'siv', guess: true, page_n: 1, page_of: 2 } });
    assert.equal(r.body.reading.kind, 'siv');
    const kept = await row(ids[0]);
    assert.deepEqual([kept.kind, kept.page_n, kept.page_of], ['siv', 1, 2]);
  });

  it('the website\'s person says an unread page is a load manifest: it becomes one', async () => {
    const { ids } = await takenSet(1);
    await call(`/incoming/photos/${ids[0]}/reading`, { method: 'POST', body: { kind: 'siv', guess: true } });
    const said = await call(`/incoming/photos/${ids[0]}/reading`, { method: 'POST', body: { kind: 'manifest', rekind: true } });
    assert.equal(said.body.reading.kind, 'manifest');
    assert.equal((await row(ids[0])).kind, 'manifest');
  });

  it('with the reader off the website is told so, and nothing is read', async () => {
    const { ids } = await takenSet(1);
    secondReader.__setAdapter(null);
    const saved = process.env.SECOND_READER;
    process.env.SECOND_READER = 'off';
    try {
      const r = await call(`/incoming/photos/${ids[0]}/reading`, { method: 'POST', body: { kind: 'siv' } });
      assert.deepEqual([r.status, r.body.reading, r.body.no_reading], [200, null, 'off']);
    } finally {
      if (saved === undefined) delete process.env.SECOND_READER; else process.env.SECOND_READER = saved;
    }
  });

  it('the website says a page it took for an SIV is a load manifest: it becomes one, read as one, and back', async () => {
    const { ids } = await takenSet(1);
    const id = ids[0];
    const asSiv = await call(`/incoming/photos/${id}/reading`, { method: 'POST', body: { kind: 'siv' } });
    assert.equal(asSiv.body.reading.kind, 'siv');

    const asManifest = await call(`/incoming/photos/${id}/reading`, { method: 'POST', body: { kind: 'manifest', rekind: true } });
    assert.equal(asManifest.status, 200);
    assert.equal(asManifest.body.reading.kind, 'manifest', 'never the SIV reading kept from before');
    assert.equal(asManifest.body.reading.shipment_no, '0051777');
    assert.equal((await row(id)).kind, 'manifest');
    assert.deepEqual(adapterCalls.map(askedAs), ['siv', 'manifest']);

    // Asked again as each paper: answered from the reading kept of that paper.
    const again = await call(`/incoming/photos/${id}/reading`, { method: 'POST', body: { kind: 'manifest' } });
    assert.equal(again.body.reading.kind, 'manifest');
    const back = await call(`/incoming/photos/${id}/reading`, { method: 'POST', body: { kind: 'siv', rekind: true } });
    assert.equal(back.body.reading.kind, 'siv');
    assert.equal((await row(id)).kind, 'siv');
    assert.equal(adapterCalls.length, 2, 'neither paper is paid for twice');
  });

  it('only the website can say so: a tablet\'s request leaves the page what it is', async () => {
    const { ids } = await takenSet(1);
    const id = ids[0];
    await call(`/incoming/photos/${id}/reading`, { method: 'POST', as: 'tablet', body: { kind: 'siv' } });
    const r = await call(`/incoming/photos/${id}/reading`, { method: 'POST', as: 'tablet', body: { kind: 'manifest', rekind: true } });
    assert.equal(r.body.reading.kind, 'siv', 'the kept reading, as before');
    assert.equal((await row(id)).kind, 'siv');
    assert.equal(adapterCalls.length, 1);
  });

  it('a page an SIV already holds is never made another paper', async () => {
    const { ids } = await takenSet(1);
    const id = ids[0];
    await call(`/incoming/photos/${id}/reading`, { method: 'POST', body: { kind: 'siv' } });
    const made = await postSiv(siv({ photo_ids: [id] }));
    assert.equal(made.status, 201);
    const r = await call(`/incoming/photos/${id}/reading`, { method: 'POST', body: { kind: 'manifest', rekind: true } });
    assert.equal(r.body.reading.kind, 'siv');
    assert.equal((await row(id)).kind, 'siv');
  });

  it('a photo removed on the website leaves its set, and the count comes down in the same call', async () => {
    const { set, key, ids } = await takenSet(2);
    const browser = `dev-${crypto.randomUUID()}`;
    await call(`/incoming/photo-sets/${set.id}/hold`, { method: 'POST', body: { device_key: browser } });
    const gone = await call(`/incoming/photos/${ids[1]}?set_count=lower`, { method: 'DELETE' });
    assert.equal(gone.body.discarded, true);
    let listed = (await call('/incoming/photo-sets', { as: 'tablet' })).body.sets.find((s) => s.id === set.id);
    assert.equal(listed.photo_count, 1, 'one photo fewer, with nothing else sent');
    assert.equal(listed.arriving, false, 'never read as still arriving for want of it');
    assert.equal(listed.holder.device, browser, 'removing a photo never moves the hold');
    // An older website build still says the count after: it says what is already there.
    await call('/incoming/photo-sets', { method: 'POST', body: { client_key: key, photo_count: 1 } });
    listed = (await call('/incoming/photo-sets', { as: 'tablet' })).body.sets.find((s) => s.id === set.id);
    assert.equal(listed.photo_count, 1);
    assert.equal(listed.arriving, false);
    assert.equal(listed.holder.device, browser, 'saying the count never moves the hold');
  });
});
