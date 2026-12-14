// The load manifest's papers check, silent (migration 063, lib/manifestCheck.js): a
// manifest page read by the device and by the second reader, the two put together, and
// the truckload's one line — "All papers in", or the article and the cases short —
// worked out on every read of the truckload.
//
// No real reader is ever called: the second reader here is the stand-in
// (secondReader/standIn.js), answering made-up readings from a file keyed by each fake
// photo's SHA-256. Every number, article and "photo" is invented.
const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { pathToFileURL } = require('node:url');
const express = require('express');
const cookieParser = require('cookie-parser');
const jwt = require('jsonwebtoken');
const http = require('node:http');

process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgresql://localhost/leyble_hub';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret-key-32-chars-minimum!!';

const db = require('../src/db');
const incomingRoutes = require('../src/routes/incoming');
const paperPhotoRoutes = require('../src/routes/paperPhotos');
const { errorHandler } = require('../src/middleware/errorHandler');
const secondReader = require('../src/lib/secondReader');
const standIn = require('../src/lib/secondReader/standIn');
const spending = require('../src/lib/secondReader/spending');
const mc = require('../src/lib/manifestCheck');
const serverCheck = require('../src/lib/truckloadCheck');

const MIGRATION = fs.readFileSync(path.join(__dirname, '../db/migrations/063_manifest_device_reading.sql'), 'utf8');
const clientCheck = () => import(pathToFileURL(path.join(__dirname, '../../client/src/utils/truckloadCheck.js')).href);

const fakePhoto = () => {
  const b = crypto.randomBytes(1536);
  b[0] = 0xff; b[1] = 0xd8;
  return b;
};
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');

// A reading the device places a manifest page into (manifestRead.js placeManifestPage).
const deviceReading = (products, { shipment = '51001', page = { n: 1, of: 1 } } = {}) => ({
  kind: 'manifest', shipment_no: shipment, page,
  products: products.map(([article_no, cases]) => ({ article_no, cases })),
});
// A reader's answer for the same page: every value as text, as MANIFEST_SCHEMA asks.
const readerAnswer = (products, { shipment = '51001', n = '1', of = '1' } = {}) => ({
  shipment_no: shipment, delivery_date: '09.12.2026', page_number: n, page_count: of,
  rows: [
    ...products.map(([article_no, cases]) => ({ kind: 'article', article_no, description: 'TEST DRINK', cases: cases === null ? null : String(cases) })),
    { kind: 'sub_total', article_no: null, description: null, cases: String(products.reduce((s, [, c]) => s + (c || 0), 0)) },
  ],
  total_delivered: String(products.reduce((s, [, c]) => s + (c || 0), 0)),
});

describe('putting the two readings of a manifest page together', () => {
  it('both read the same: every line is read', () => {
    const r = mc.combineManifestReadings(deviceReading([['900001', 10], ['900002', 5]]),
      secondReader.toManifestReading(readerAnswer([['900001', 10], ['900002', 5]])));
    assert.deepEqual(r.lines, [{ article_no: '900001', cases: 10 }, { article_no: '900002', cases: 5 }]);
    assert.equal(r.unread, 0);
    assert.equal(r.shipment_no, '51001');
  });

  it('they disagree on a line: that line is unread, the rest stands', () => {
    const r = mc.combineManifestReadings(deviceReading([['900001', 10], ['900002', 5]]),
      deviceReading([['900001', 10], ['900002', 6]]));
    assert.deepEqual(r.lines, [{ article_no: '900001', cases: 10 }]);
    assert.equal(r.unread, 1);
  });

  it('an article only one of them names, or a row with its cases unread, is unread', () => {
    const r = mc.combineManifestReadings(deviceReading([['900001', 10], ['900003', 2]]),
      deviceReading([['900001', 10], ['900004', 2]]));
    assert.deepEqual(r.lines, [{ article_no: '900001', cases: 10 }]);
    assert.equal(r.unread, 2);
    const s = mc.combineManifestReadings(deviceReading([['900001', null], ['900002', 4]]), null);
    assert.deepEqual(s.lines, [{ article_no: '900002', cases: 4 }]);
    assert.equal(s.unread, 1);
  });

  it('one reader missing: the other one\'s reading', () => {
    assert.deepEqual(mc.combineManifestReadings(deviceReading([['900001', 10]]), null).lines,
      [{ article_no: '900001', cases: 10 }]);
    assert.deepEqual(mc.combineManifestReadings(null, secondReader.toManifestReading(readerAnswer([['900002', 3]]))).lines,
      [{ article_no: '900002', cases: 3 }]);
    assert.equal(mc.combineManifestReadings(null, null), null);
    assert.equal(mc.combineManifestReadings({ kind: 'siv', header: {} }, 'nonsense'), null, 'not a manifest reading');
  });

  it('the same article twice on one page is added before the two are compared', () => {
    const r = mc.combineManifestReadings(deviceReading([['900001', 4], ['900001', 6]]), deviceReading([['900001', 10]]));
    assert.deepEqual(r.lines, [{ article_no: '900001', cases: 10 }]);
  });

  it('pages and manifests of one truck are added together; the same page kept twice counts once', () => {
    const page = (products, opts) => ({ device_reading: deviceReading(products, opts), second_reading: null });
    const two = mc.manifestLinesOf([page([['900001', 5]], { shipment: '51001' }), page([['900001', 5]], { shipment: '51002' })]);
    assert.deepEqual(two.lines, [{ article_no: '900001', cases: 5 }, { article_no: '900001', cases: 5 }]);
    const twice = mc.manifestLinesOf([page([['900001', 5]]), page([['900001', 5]])]);
    assert.deepEqual(twice.lines, [{ article_no: '900001', cases: 5 }], 'same Shipment Number and page: once');
    const pages = mc.manifestLinesOf([page([['900001', 5]], { page: { n: 1, of: 2 } }), page([['900002', 1]], { page: { n: 2, of: 2 } })]);
    assert.equal(pages.lines.length, 2);
    assert.equal(mc.manifestLinesOf([page([[null, 5]])]), null, 'no usable line: nothing');
    assert.equal(mc.manifestLinesOf([]), null);
  });

  it('the device\'s reading is kept cut down to what a manifest reading holds', () => {
    const kept = mc.deviceReadingToKeep({ ...deviceReading([['900001', 10]]), seq: [1, 2], secret: 'x', products: [{ article_no: '900001', cases: 10, description: 'D' }] });
    assert.deepEqual(kept, { kind: 'manifest', shipment_no: '51001', page: { n: 1, of: 1 }, products: [{ article_no: '900001', cases: 10 }] });
    assert.equal(mc.deviceReadingToKeep('nonsense'), null);
    assert.equal(mc.deviceReadingToKeep([1, 2]), null);
    assert.deepEqual(mc.deviceReadingToKeep({ products: [{ article_no: '9x', cases: -1 }] }).products, [{ article_no: null, cases: null }]);
  });
});

describe('the server reads a manifest page into the device\'s shape', () => {
  it('rows in printed order: articles, their cases, the Sub-Totals; numbers made from text here', () => {
    const r = secondReader.toManifestReading({
      shipment_no: ' 0051001 ', delivery_date: '09.12.2026', page_number: '1', page_count: '2',
      rows: [
        { kind: 'article', article_no: '900001', description: 'TEST DRINK 1L', cases: '10' },
        { kind: 'article', article_no: '9OO002', description: null, cases: 'ten' },
        { kind: 'sub_total', article_no: null, description: null, cases: '10' },
      ],
      total_delivered: '10',
    });
    assert.deepEqual(r, {
      kind: 'manifest', shipment_no: '0051001', delivery_date: '09.12.2026', page: { n: 1, of: 2 },
      products: [
        { article_no: '900001', description: 'TEST DRINK 1L', cases: 10 },
        { article_no: null, description: null, cases: null },
      ],
      seq: [{ kind: 'art', cases: 10 }, { kind: 'art', cases: null }, { kind: 'sub', cases: 10 }],
      subtotals: [10],
      total_delivered: 10,
      found: { products: true },
      concluded: [],
    });
    assert.throws(() => secondReader.toManifestReading('nonsense'));
  });

  it('a Delivery Date printed with slashes is month first and kept in the dotted form', () => {
    const dotted = secondReader.toManifestReading(readerAnswer([['900001', 10]]));
    assert.equal(dotted.delivery_date, '09.12.2026', 'the dotted form is unchanged');
    const withDate = (delivery_date) => secondReader.toManifestReading({ ...readerAnswer([['900001', 10]]), delivery_date });
    assert.deepEqual(withDate('12/13/2026'), { ...dotted, delivery_date: '13.12.2026' }, 'nothing else changes');
    assert.equal(withDate(' 12 / 13 / 2026 ').delivery_date, '13.12.2026');
    assert.equal(withDate('1/5/2026').delivery_date, '05.01.2026', 'single digits, as the SIV header allows');
    assert.equal(withDate('01/05/2026').delivery_date, '05.01.2026');
    assert.equal(withDate('02/29/2028').delivery_date, '29.02.2028');
    for (const bad of ['13/01/2026', '01/32/2026', '02/30/2026', '02/29/2027', '00/10/2026', '12/13/26', '', null]) {
      assert.deepEqual(withDate(bad), { ...dotted, delivery_date: null }, `${bad} is nothing read`);
    }
  });

  it('the device and the server keep the same date rule', async () => {
    const { manifestDate } = await import('../../client/src/pages/incoming/photo/manifestRead.js');
    for (const v of ['09.12.2026', '12/13/2026', '1/5/2026', '01/05/2026', '02/29/2028', '13/01/2026', '02/30/2026', '12/13/26', '']) {
      assert.equal(secondReader.manifestDate(v), manifestDate(v), v);
    }
  });
});

describe('the device and the server work the line out the same way', () => {
  const sivs = (...lists) => lists.map((items, i) => ({ id: i + 1, delivery_no: `80900000${i}`, load_no: '51001',
    items: items.map(([article_no, cases]) => ({ article_no, cases })) }));
  const CASES = [
    { name: 'all in', lines: [['900001', 10], ['900002', 5]], sivs: sivs([['900001', 10]], [['900002', 5]]) },
    { name: 'one short', lines: [['900001', 10], ['900002', 5]], sivs: sivs([['900001', 10]]) },
    { name: 'several short', lines: [['900001', 10], ['900002', 5], ['900003', 2]], sivs: sivs([['900001', 7]]) },
    { name: 'over', lines: [['900001', 10]], sivs: sivs([['900001', 12]]) },
    { name: 'two manifests added', lines: [['900001', 5], ['900001', 5]], sivs: sivs([['900001', 10]]) },
    { name: 'an SIV article no read line names', lines: [['900001', 10]], sivs: sivs([['900001', 10], ['900009', 3]]) },
    { name: 'leading zeros', lines: [['0900001', 10]], sivs: sivs([['900001', 10]]) },
    { name: 'unread lines only', lines: [[null, 10], ['900001', null]], sivs: sivs([['900001', 10]]) },
    { name: 'nothing', lines: [], sivs: sivs([['900001', 10]]) },
    { name: 'no SIVs', lines: [['900001', 10]], sivs: [] },
  ];
  for (const c of CASES) {
    it(c.name, async () => {
      const client = await clientCheck();
      const lines = c.lines.map(([article_no, cases]) => ({ article_no, cases }));
      const a = serverCheck.manifestLine({ lines, sivs: c.sivs });
      const b = client.manifestLine({ lines, sivs: c.sivs });
      assert.deepEqual(b, a);
    });
  }
  it('says what each case is', () => {
    const run = (c) => serverCheck.manifestLine({ lines: c.lines.map(([article_no, cases]) => ({ article_no, cases })), sivs: c.sivs });
    const byName = Object.fromEntries(CASES.map((c) => [c.name, run(c)]));
    assert.deepEqual(byName['all in'], { all_in: true, short: [], over: [] });
    assert.deepEqual(byName['one short'], { all_in: false, short: [{ article_no: '900002', cases: 5 }], over: [] });
    assert.deepEqual(byName['several short'].short, [
      { article_no: '900001', cases: 3 }, { article_no: '900002', cases: 5 }, { article_no: '900003', cases: 2 }]);
    assert.deepEqual(byName.over, { all_in: false, short: [], over: [{ article_no: '900001', cases: 2 }] });
    assert.equal(byName['two manifests added'].all_in, true);
    assert.equal(byName['an SIV article no read line names'].all_in, true, 'a partly read manifest says nothing of the rest');
    assert.equal(byName['leading zeros'].all_in, true);
    assert.equal(byName['unread lines only'], null);
    assert.equal(byName.nothing, null);
    assert.deepEqual(byName['no SIVs'].short, [{ article_no: '900001', cases: 10 }]);
  });
});

describe('migration 063', () => {
  it('runs again as a no-op', async () => {
    await db.query(MIGRATION);
    await db.query(MIGRATION);
    const { rows } = await db.query(
      "SELECT data_type FROM information_schema.columns WHERE table_name = 'paper_photos' AND column_name = 'device_reading'");
    assert.deepEqual(rows, [{ data_type: 'jsonb' }]);
  });
});

describe('the line on the truckload (routes)', () => {
  let server;
  let baseUrl;
  let authToken;
  let userId;
  let productId;
  const photoIds = new Set();
  const deliveryIds = new Set();
  const truckloadIds = new Set();
  const stamp = Date.now() % 1_000_000;
  let n = 0;
  const nextNo = () => `8${stamp}${String(++n).padStart(3, '0')}`;
  let answers;
  let answersFile;
  const writeAnswers = () => fs.writeFileSync(answersFile, JSON.stringify(answers));
  let savedFile;

  before(async () => {
    const { rows: [admin] } = await db.query(`SELECT id, email, full_name, role FROM users WHERE email = 'alvin@leyblestore.com'`);
    userId = admin.id;
    authToken = jwt.sign({ id: admin.id, email: admin.email, role: admin.role, full_name: admin.full_name }, process.env.JWT_SECRET);
    const { rows: [p] } = await db.query(
      `INSERT INTO products (name, category, unit, sku, base_wholesale_price, deposit_fee, current_stock, is_active)
       VALUES ('TEST_MANIFEST_A', 'Softdrinks', 'case', $1, 100, 0, 100, TRUE) RETURNING id`, [`TEST_MAN_${stamp}`]);
    productId = p.id;
    answersFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mc-')), 'stand-in.json');
    savedFile = process.env.SECOND_READER_STAND_IN_FILE;
    process.env.SECOND_READER_STAND_IN_FILE = answersFile;
    const app = express();
    app.use(express.json({ limit: '10mb' }));
    app.use(cookieParser());
    app.use('/api/v1/incoming/photos', paperPhotoRoutes);
    app.use('/api/v1/incoming', incomingRoutes);
    app.use(errorHandler);
    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, resolve));
    baseUrl = `http://localhost:${server.address().port}/api/v1`;
  });

  beforeEach(() => {
    answers = {};
    writeAnswers();
    secondReader.__setAdapter(standIn);
  });

  after(async () => {
    secondReader.__setAdapter(null);
    if (savedFile === undefined) delete process.env.SECOND_READER_STAND_IN_FILE; else process.env.SECOND_READER_STAND_IN_FILE = savedFile;
    if (server) await new Promise((resolve) => server.close(resolve));
    const ids = [...photoIds];
    await db.query('DELETE FROM second_reader_calls WHERE photo_id = ANY($1::int[]) OR created_by = $2', [ids, userId]);
    await db.query('DELETE FROM paper_photos WHERE id = ANY($1::int[])', [ids]);
    const dIds = [...deliveryIds];
    const tIds = [...truckloadIds];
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
      headers: { 'Content-Type': raw ? 'image/jpeg' : 'application/json', Authorization: `Bearer ${authToken}` },
      body: raw || (body === undefined ? undefined : JSON.stringify(body)),
    });
    const ct = res.headers.get('content-type') || '';
    return { status: res.status, body: ct.includes('application/json') ? await res.json() : null };
  }

  /** A manifest photo kept on the server; the stand-in answers `answer` for it (or fails). */
  async function manifestPhoto(answer) {
    const bytes = fakePhoto();
    if (answer) { answers[sha(bytes)] = answer; writeAnswers(); }
    const r = await call('/incoming/photos?kind=manifest', { method: 'POST', raw: bytes });
    assert.equal(r.status, 201);
    photoIds.add(r.body.id);
    return r.body.id;
  }
  const askReading = (photoId, device) => call(`/incoming/photos/${photoId}/reading`, {
    method: 'POST', body: device === undefined ? {} : { device_reading: device },
  });

  /** An SIV of truck `loadNo` with these [article, cases] lines; it carries the manifest photos given. */
  async function postSiv(loadNo, lines, { manifestPhotoIds, truckloadId } = {}) {
    const r = await call('/incoming', {
      method: 'POST',
      body: {
        supplier_name: 'Coca-Cola', delivery_no: nextNo(), load_no: loadNo, received_at: '2026-12-09',
        containers_amount: '0.00', truckload_id: truckloadId,
        items: lines.map(([article_no, cases]) => ({ product_id: productId, article_no, cases, unit_price: '100.00' })),
        ...(manifestPhotoIds ? { manifest_photo_ids: manifestPhotoIds } : {}),
      },
    });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    deliveryIds.add(r.body.id);
    truckloadIds.add(r.body.truckload_id);
    return r.body;
  }
  const lineOf = async (truckloadId) => {
    const r = await call(`/incoming/truckloads/${truckloadId}`);
    assert.equal(r.status, 200);
    return r.body.manifest_check;
  };
  const truckNo = () => `5${stamp}${String(++n).padStart(3, '0')}`;

  it('the server reads a manifest page through the stand-in, and keeps the device\'s reading', async () => {
    const id = await manifestPhoto(readerAnswer([['900001', 10], ['900002', 5]]));
    const r = await askReading(id, deviceReading([['900001', 10], ['900002', 5]]));
    assert.equal(r.status, 200);
    assert.equal(r.body.reading.kind, 'manifest');
    assert.deepEqual(r.body.reading.products.map((p) => [p.article_no, p.cases]), [['900001', 10], ['900002', 5]]);
    const { rows: [p] } = await db.query('SELECT device_reading FROM paper_photos WHERE id = $1', [id]);
    assert.deepEqual(p.device_reading.products, [{ article_no: '900001', cases: 10 }, { article_no: '900002', cases: 5 }]);
    const { rows } = await db.query('SELECT outcome, cost_usd::float8 AS cost FROM second_reader_calls WHERE photo_id = $1', [id]);
    assert.deepEqual(rows, [{ outcome: 'read', cost: 0.014 }], 'counted like an SIV page');
  });

  it('All papers in: every article on the manifest matched by its SIVs\' cases', async () => {
    const load = truckNo();
    const products = [['900001', 10], ['900002', 5]];
    const m = await manifestPhoto(readerAnswer(products, { shipment: load }));
    await askReading(m, deviceReading(products, { shipment: load }));
    const a = await postSiv(load, [['900001', 10]], { manifestPhotoIds: [m] });
    await postSiv(load, [['900002', 5]], { truckloadId: a.truckload_id });
    const check = await lineOf(a.truckload_id);
    assert.deepEqual(check.line, { all_in: true, short: [], over: [] });
    assert.deepEqual(check.lines, [{ article_no: '900001', cases: 10 }, { article_no: '900002', cases: 5 }]);
  });

  it('one article short, then an SIV entered later: the line changes with nothing else', async () => {
    const load = truckNo();
    const products = [['900001', 10], ['900002', 5]];
    const m = await manifestPhoto(readerAnswer(products, { shipment: load }));
    await askReading(m, deviceReading(products, { shipment: load }));
    const a = await postSiv(load, [['900001', 10]], { manifestPhotoIds: [m] });
    assert.deepEqual((await lineOf(a.truckload_id)).line, { all_in: false, short: [{ article_no: '900002', cases: 5 }], over: [] });
    const { rows: [before] } = await db.query('SELECT status, updated_at FROM supplier_truckloads WHERE id = $1', [a.truckload_id]);
    await postSiv(load, [['900002', 5]], { truckloadId: a.truckload_id });
    assert.equal((await lineOf(a.truckload_id)).line.all_in, true);
    const { rows: [t] } = await db.query('SELECT status FROM supplier_truckloads WHERE id = $1', [a.truckload_id]);
    assert.equal(t.status, before.status, 'the line never changes a truckload\'s status');
  });

  it('several articles short, each named with its cases', async () => {
    const load = truckNo();
    const products = [['900001', 10], ['900002', 5], ['900003', 2]];
    const m = await manifestPhoto(readerAnswer(products, { shipment: load }));
    await askReading(m, deviceReading(products, { shipment: load }));
    const a = await postSiv(load, [['900001', 7]], { manifestPhotoIds: [m] });
    assert.deepEqual((await lineOf(a.truckload_id)).line.short, [
      { article_no: '900001', cases: 3 }, { article_no: '900002', cases: 5 }, { article_no: '900003', cases: 2 }]);
  });

  it('two manifests on one truck are added together', async () => {
    const load = truckNo();
    const m1 = await manifestPhoto(readerAnswer([['900001', 5]], { shipment: `${load}1` }));
    const m2 = await manifestPhoto(readerAnswer([['900001', 5], ['900002', 1]], { shipment: `${load}2` }));
    await askReading(m1, deviceReading([['900001', 5]], { shipment: `${load}1` }));
    await askReading(m2, deviceReading([['900001', 5], ['900002', 1]], { shipment: `${load}2` }));
    const a = await postSiv(load, [['900001', 10], ['900002', 1]], { manifestPhotoIds: [m1, m2] });
    assert.deepEqual((await lineOf(a.truckload_id)).line, { all_in: true, short: [], over: [] });
  });

  it('no manifest photo: no line at all', async () => {
    const a = await postSiv(truckNo(), [['900001', 10]]);
    assert.equal(await lineOf(a.truckload_id), null);
  });

  it('a manifest nobody could read: no line at all', async () => {
    const load = truckNo();
    const m = await manifestPhoto({ fail: 'unusable' });
    const r = await askReading(m, deviceReading([[null, 10], ['900001', null]], { shipment: load }));
    assert.equal(r.body.no_reading, 'unusable');
    const a = await postSiv(load, [['900001', 10]], { manifestPhotoIds: [m] });
    assert.equal(await lineOf(a.truckload_id), null);
  });

  it('partly unread: compares only the lines read and says nothing of the rest', async () => {
    const load = truckNo();
    const m = await manifestPhoto(readerAnswer([['900001', 10], ['900002', 6]], { shipment: load }));
    await askReading(m, deviceReading([['900001', 10], ['900002', 5]], { shipment: load }));
    // 900002 is on no SIV and 900009 on no read manifest line: neither is named.
    const a = await postSiv(load, [['900001', 10], ['900009', 4]], { manifestPhotoIds: [m] });
    const check = await lineOf(a.truckload_id);
    assert.deepEqual(check.lines, [{ article_no: '900001', cases: 10 }]);
    assert.equal(check.unread, 1);
    assert.deepEqual(check.line, { all_in: true, short: [], over: [] });
  });

  it('the second reader off or at its limit: the device\'s reading alone, and the call costs nothing', async () => {
    const load = truckNo();
    const m = await manifestPhoto(readerAnswer([['900001', 99]], { shipment: load }));
    const spent = await spending.spentThisMonth(db);
    process.env.SECOND_READER_MONTHLY_LIMIT_USD = String(spent);
    try {
      const r = await askReading(m, deviceReading([['900001', 10], ['900002', 5]], { shipment: load }));
      assert.equal(r.body.no_reading, 'limit');
    } finally {
      delete process.env.SECOND_READER_MONTHLY_LIMIT_USD;
    }
    const { rows } = await db.query('SELECT 1 FROM second_reader_calls WHERE photo_id = $1', [m]);
    assert.equal(rows.length, 0, 'over the limit, the reader is not called');
    const a = await postSiv(load, [['900001', 10]], { manifestPhotoIds: [m] });
    assert.deepEqual((await lineOf(a.truckload_id)).line.short, [{ article_no: '900002', cases: 5 }]);
  });

  it('an older app: a manifest photo it kept without a reading, and an SIV with none, read as before', async () => {
    const load = truckNo();
    const m = await manifestPhoto(null);
    const a = await postSiv(load, [['900001', 10]], { manifestPhotoIds: [m] });
    const r = await call(`/incoming/truckloads/${a.truckload_id}`);
    assert.equal(r.status, 200);
    assert.equal(r.body.manifest_check, null);
    assert.equal(r.body.sivs.length, 1);
    assert.ok('check' in r.body && 'history' in r.body, 'every field an older app reads is still there');
    const { rows: [p] } = await db.query('SELECT truckload_id, device_reading FROM paper_photos WHERE id = $1', [m]);
    assert.deepEqual(p, { truckload_id: a.truckload_id, device_reading: null });
    // Its reading asked for with no device reading (as an older device would never do, but
    // a page sent before an update might): the second reader's alone.
    answers = { };
    const bytes = fakePhoto();
    answers[sha(bytes)] = readerAnswer([['900001', 10]], { shipment: load });
    writeAnswers();
    const up = await call('/incoming/photos?kind=manifest', { method: 'POST', raw: bytes });
    photoIds.add(up.body.id);
    const read = await askReading(up.body.id);
    assert.equal(read.status, 200);
    const b = await postSiv(truckNo(), [['900001', 10]], { manifestPhotoIds: [up.body.id] });
    assert.equal((await lineOf(b.truckload_id)).line.all_in, true);
  });

  it('a device reading that is not one is not kept', async () => {
    const m = await manifestPhoto(null);
    await askReading(m, 'nonsense');
    await askReading(m, { kind: 'siv', header: { delivery_no: '1' } });
    const { rows: [p] } = await db.query('SELECT device_reading FROM paper_photos WHERE id = $1', [m]);
    assert.equal(p.device_reading, null);
  });

  it('an SIV page is read exactly as before', async () => {
    const bytes = fakePhoto();
    answers[sha(bytes)] = { delivery_no: '809000777', items: [] };
    writeAnswers();
    const up = await call('/incoming/photos?kind=siv', { method: 'POST', raw: bytes });
    photoIds.add(up.body.id);
    const r = await askReading(up.body.id, deviceReading([['900001', 1]]));
    assert.equal(r.body.reading.kind, 'siv');
    assert.equal(r.body.reading.header.delivery_no, '809000777');
    const { rows: [p] } = await db.query('SELECT device_reading FROM paper_photos WHERE id = $1', [up.body.id]);
    assert.equal(p.device_reading, null, 'an SIV page keeps no device reading');
  });
});
