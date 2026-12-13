// Photos of the supplier's papers kept on the server, and the second reader
// (migration 059, routes/paperPhotos.js, lib/paperPhotos.js, lib/secondReader/).
//
// No real reader is ever called: the Claude adapter is driven through a fake SDK client,
// and the routes through a stand-in adapter. ANTHROPIC_API_KEY stays unset throughout.
// Every number and every "photo" here is invented.
const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const express = require('express');
const cookieParser = require('cookie-parser');
const jwt = require('jsonwebtoken');
const http = require('node:http');
const Anthropic = require('@anthropic-ai/sdk');

process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgresql://localhost/leyble_hub';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret-key-32-chars-minimum!!';

const db = require('../src/db');
const incomingRoutes = require('../src/routes/incoming');
const paperPhotoRoutes = require('../src/routes/paperPhotos');
const productRoutes = require('../src/routes/products');
const { errorHandler } = require('../src/middleware/errorHandler');
const secondReader = require('../src/lib/secondReader');
const { ReaderError } = require('../src/lib/secondReader/errors');
const claude = require('../src/lib/secondReader/claude');
const spending = require('../src/lib/secondReader/spending');
const photos = require('../src/lib/paperPhotos');
const store = require('../src/lib/paperPhotoStore');

const MIGRATION = fs.readFileSync(path.join(__dirname, '../db/migrations/059_paper_photos.sql'), 'utf8');

// A made-up SIV page answer, every value as text, the way a reader returns it.
const ANSWER = {
  delivery_no: '809 000 001', order_no: '1100000001', load_no: '0051001', date: '12/09/2026',
  payment_terms_days: '7', page_number: '1', page_count: '1',
  items: [
    { article_no: '900001', description: 'TEST COLA 1L', cases: '10', unit_price: '1,000.00', amount: '10,000.00',
      cash_discount_per_case: '-10.00', cash_discount_amount: '(100.00)' },
    { article_no: '900002', description: null, cases: 'ten', unit_price: '641', amount: null,
      cash_discount_per_case: null, cash_discount_amount: null },
  ],
  sub_total_cases: '>>20<<',
  empties: [{ code: '101', del: '5', ret: '0', net: '5', deposit: '50.00', amount: '250.00' }],
  empties_total_count: '5', empties_total_amount: '250.00',
  has_transaction_summary: true,
  products: '10,000.00', discount: '-100.00', containers: '250.00', total: '10,150.00',
};

let seq = 0;
const fakePhoto = (size = 2048) => {
  const b = crypto.randomBytes(size);
  b[0] = 0xff; b[1] = 0xd8; seq += 1; // looks like the start of a JPEG; the rest is noise
  return b;
};

describe('the seam: a reader\'s answer becomes our reading', () => {
  it('turns the printed text into the tablet reader\'s own shape, never guessing', () => {
    const r = secondReader.toSivReading(ANSWER);
    assert.equal(r.kind, 'siv');
    assert.deepEqual(r.header, {
      delivery_no: '809000001', order_no: '1100000001', load_no: '0051001', date: '12/09/2026',
      terms_days: 7, page: { n: 1, of: 1 },
    });
    assert.equal(r.items[0].unit_price, 100000, 'money in centavos');
    assert.equal(r.items[0].amount, 1000000);
    assert.equal(r.items[0].disc_case, 1000, 'a discount is kept as its size');
    assert.equal(r.items[0].disc_amount, 10000, 'a bracketed amount is negative, kept as its size');
    assert.equal(r.items[1].cases, null, '"ten" is not a count');
    assert.equal(r.items[1].unit_price, null, '"641" with no centavos is not read as money');
    assert.equal(r.sub_total_cases, 20);
    assert.deepEqual(r.empties.rows[0], { code: '101', del: 5, ret: 0, net: 5, deposit: 5000, amount: 25000 });
    assert.deepEqual(r.summary, { products: 1000000, discount: 10000, containers: 25000, total: 1015000 });
    assert.deepEqual(r.found, { items: true, empties: true, summary: true });
  });

  it('refuses an answer that is not one', () => {
    for (const bad of [null, 'text', [1, 2], 7]) {
      assert.throws(() => secondReader.toSivReading(bad), (e) => e instanceof ReaderError && e.kind === 'unusable');
    }
  });

  it('asks for a fixed schema of text, every object closed', () => {
    const walk = (s) => {
      if (s?.type === 'object') {
        assert.equal(s.additionalProperties, false);
        assert.deepEqual(s.required.sort(), Object.keys(s.properties).sort());
        Object.values(s.properties).forEach(walk);
      }
      if (s?.type === 'array') walk(s.items);
    };
    walk(secondReader.SIV_SCHEMA);
    assert.match(secondReader.SIV_INSTRUCTION, /exactly as it is printed/);
    assert.match(secondReader.SIV_INSTRUCTION, /never guess/);
  });

  it('picks the reader from the setting; with no key it is off; the stand-in never in production', () => {
    assert.equal(secondReader.currentAdapter({}), null, 'no key: off');
    assert.equal(secondReader.currentAdapter({ SECOND_READER: 'off', ANTHROPIC_API_KEY: 'x' }), null);
    assert.equal(secondReader.currentAdapter({ SECOND_READER: 'claude', ANTHROPIC_API_KEY: ' ' }), null);
    assert.equal(secondReader.currentAdapter({ ANTHROPIC_API_KEY: 'not-a-real-key' }).name, 'claude');
    assert.equal(secondReader.currentAdapter({ SECOND_READER: 'gemini', ANTHROPIC_API_KEY: 'x' }), null, 'no such adapter');
    assert.equal(secondReader.currentAdapter({ SECOND_READER: 'stand-in', NODE_ENV: 'production' }), null);
    assert.equal(secondReader.currentAdapter({ SECOND_READER: 'stand-in', NODE_ENV: 'test' }).name, 'stand-in');
    assert.equal(process.env.ANTHROPIC_API_KEY, undefined, 'no key on this machine');
  });

  it('answers off without calling anything when there is no adapter', async () => {
    assert.deepEqual(await secondReader.readSivPage({ bytes: fakePhoto(), mimeType: 'image/jpeg' }, { adapter: null }),
      { ok: false, kind: 'off' });
  });
});

describe('the Claude adapter, through a fake SDK client', () => {
  let sent;
  let reply;
  beforeEach(() => {
    sent = [];
    reply = async () => ({
      stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify(ANSWER) }],
      usage: { input_tokens: 1500, output_tokens: 800, cache_read_input_tokens: 0 },
    });
    claude.__setClient({ messages: { create: async (body) => { sent.push(body); return reply(body); } } });
  });
  after(() => claude.__setClient(null));

  const read = (bytes = Buffer.from('photo bytes'), mimeType = 'image/png') => secondReader.readSivPage(
    { bytes, mimeType }, { adapter: claude });

  it('sends the photo once, as it came, with our schema as the answer\'s format', async () => {
    const bytes = fakePhoto(512);
    const out = await read(bytes, 'image/png');
    assert.equal(out.ok, true);
    assert.equal(out.reading.header.delivery_no, '809000001');
    assert.deepEqual(out.usage, { input_tokens: 1500, output_tokens: 800 });
    assert.equal(sent.length, 1);
    const [body] = sent;
    assert.equal(body.model, 'claude-opus-5-5');
    assert.deepEqual(body.output_config.format, { type: 'json_schema', schema: secondReader.SIV_SCHEMA });
    const [image, text] = body.messages[0].content;
    assert.equal(image.type, 'image');
    assert.deepEqual(image.source, { type: 'base64', media_type: 'image/png', data: bytes.toString('base64') });
    assert.equal(text.text, secondReader.SIV_INSTRUCTION);
    assert.equal(body.thinking, undefined, 'thinking is not turned off (this model refuses that)');
  });

  it('takes the model from SECOND_READER_MODEL', async () => {
    process.env.SECOND_READER_MODEL = 'claude-sonnet-5-5';
    try { await read(); } finally { delete process.env.SECOND_READER_MODEL; }
    assert.equal(sent[0].model, 'claude-sonnet-5-5');
  });

  it('a refusal, a cut-off answer or broken JSON is an answer that could not be used, and still costs', async () => {
    for (const r of [
      { stop_reason: 'refusal', content: [] },
      { stop_reason: 'max_tokens', content: [{ type: 'text', text: '{"delivery_no":' }] },
      { stop_reason: 'end_turn', content: [{ type: 'text', text: 'not json' }] },
    ]) {
      reply = async () => ({ ...r, usage: { input_tokens: 10, output_tokens: 5 } });
      const out = await read();
      assert.equal(out.ok, false);
      assert.equal(out.kind, 'unusable');
      assert.deepEqual(out.usage, { input_tokens: 10, output_tokens: 5 });
    }
  });

  it('each SDK error becomes its own kind', async () => {
    const h = new Headers();
    const cases = [
      [new Anthropic.AuthenticationError(401, {}, 'no', h), 'key_refused'],
      [new Anthropic.PermissionDeniedError(403, {}, 'no', h), 'key_refused'],
      [new Anthropic.PaymentRequiredError(402, {}, 'no', h), 'key_refused'],
      [new Anthropic.APIConnectionTimeoutError(), 'unreachable'],
      [new Anthropic.APIConnectionError({ message: 'down' }), 'unreachable'],
      [new Anthropic.RateLimitError(429, {}, 'slow', h), 'unreachable'],
      [new Anthropic.OverloadedError(529, {}, 'busy', h), 'unreachable'],
      [new Anthropic.InternalServerError(500, {}, 'oops', h), 'unreachable'],
      [new Anthropic.BadRequestError(400, {}, 'bad', h), 'unusable'],
    ];
    for (const [err, kind] of cases) {
      reply = async () => { throw err; };
      const out = await read();
      assert.equal(out.kind, kind, `${err.constructor.name} → ${kind}`);
    }
  });
});

describe('the spending guard', () => {
  it('works out a call\'s cost from the price setting, defaulting to the adapter\'s price', () => {
    const p = spending.pricesFor({ prices: { input: 4, output: 20 } }, {});
    assert.deepEqual(p, { input: 4, output: 20 });
    assert.equal(spending.costUsd({ input_tokens: 1500, output_tokens: 800 }, p), 0.022);
    assert.deepEqual(spending.pricesFor({ prices: { input: 4, output: 20 } },
      { SECOND_READER_INPUT_USD_PER_MTOK: '1', SECOND_READER_OUTPUT_USD_PER_MTOK: '2.5' }), { input: 1, output: 2.5 });
    assert.equal(spending.limitUsd({}), 10);
    assert.equal(spending.limitUsd({ SECOND_READER_MONTHLY_LIMIT_USD: '3.5' }), 3.5);
    assert.equal(spending.limitUsd({ SECOND_READER_MONTHLY_LIMIT_USD: 'lots' }), 10);
  });
});

describe('migration 059', () => {
  it('runs twice and changes nothing the second time', async () => {
    const client = await db.connect();
    try {
      await client.query('BEGIN');
      await client.query(MIGRATION);
      await client.query(MIGRATION);
      const { rows } = await client.query(
        `SELECT table_name FROM information_schema.tables
          WHERE table_name IN ('paper_photos', 'paper_photo_bytes', 'second_reader_calls') ORDER BY 1`);
      assert.deepEqual(rows.map((r) => r.table_name), ['paper_photo_bytes', 'paper_photos', 'second_reader_calls']);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });
});

describe('photos kept on the server, and their second reading (routes)', () => {
  let server;
  let baseUrl;
  let authToken;
  let userId;
  const productIds = [];
  const photoIds = new Set();
  const deliveryIds = new Set();
  const truckloadIds = new Set();
  const stamp = Date.now() % 1_000_000;
  let n = 0;
  const nextNo = () => `7${stamp}${String(++n).padStart(3, '0')}`;
  let adapterCalls;
  let adapterReply;
  const standIn = {
    name: 'stand-in', prices: { input: 4, output: 20 },
    read: async (input) => { adapterCalls.push(input); return adapterReply(input); },
  };

  before(async () => {
    const { rows: [admin] } = await db.query(`SELECT id, email, full_name, role FROM users WHERE email = 'alvin@leyblestore.com'`);
    userId = admin.id;
    authToken = jwt.sign({ id: admin.id, email: admin.email, role: admin.role, full_name: admin.full_name }, process.env.JWT_SECRET);
    const { rows: [p] } = await db.query(
      `INSERT INTO products (name, category, unit, sku, base_wholesale_price, deposit_fee, current_stock, is_active)
       VALUES ('TEST_PHOTO_A', 'Softdrinks', 'case', $1, 100, 0, 100, TRUE) RETURNING id`, [`TEST_PHOTO_${stamp}`]);
    productIds.push(p.id);
    const app = express();
    app.use(express.json({ limit: '10mb' }));
    app.use(cookieParser());
    app.use('/api/v1/incoming/photos', paperPhotoRoutes);
    app.use('/api/v1/incoming', incomingRoutes);
    app.use('/api/v1/products', productRoutes);
    app.use(errorHandler);
    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, resolve));
    baseUrl = `http://localhost:${server.address().port}/api/v1`;
  });

  beforeEach(() => {
    adapterCalls = [];
    adapterReply = async () => ({ answer: ANSWER, usage: { input_tokens: 1000, output_tokens: 500 }, model: 'stand-in' });
    secondReader.__setAdapter(standIn);
  });

  after(async () => {
    secondReader.__setAdapter(null);
    if (server) await new Promise((resolve) => server.close(resolve));
    const ids = [...photoIds];
    await db.query('DELETE FROM second_reader_calls WHERE photo_id = ANY($1::int[]) OR created_by = $2', [ids, userId]);
    await db.query('DELETE FROM paper_photos WHERE id = ANY($1::int[])', [ids]);
    const dIds = [...deliveryIds];
    const { rows } = await db.query('SELECT DISTINCT truckload_id FROM supplier_deliveries WHERE id = ANY($1::int[])', [dIds]);
    rows.forEach((r) => truckloadIds.add(r.truckload_id));
    const tIds = [...truckloadIds];
    await db.query('DELETE FROM supplier_article_matches WHERE product_id = ANY($1::int[])', [productIds]);
    await db.query('DELETE FROM inventory_audit_logs WHERE product_id = ANY($1::int[])', [productIds]);
    await db.query("DELETE FROM activity_logs WHERE entity_type = 'delivery' AND entity_id = ANY($1::int[])", [dIds]);
    await db.query("DELETE FROM activity_logs WHERE entity_type = 'truckload' AND entity_id = ANY($1::int[])", [tIds]);
    await db.query('DELETE FROM supplier_deliveries WHERE id = ANY($1::int[])', [dIds]);
    await db.query('DELETE FROM supplier_delivery_items WHERE product_id = ANY($1::int[])', [productIds]);
    await db.query('DELETE FROM supplier_truckload_keys WHERE truckload_id = ANY($1::int[])', [tIds]);
    await db.query('DELETE FROM supplier_truckloads WHERE id = ANY($1::int[])', [tIds]);
    await db.query('DELETE FROM products WHERE id = ANY($1::int[])', [productIds]);
  });

  async function call(p, { method = 'GET', body, raw, type = 'image/jpeg' } = {}) {
    const res = await fetch(`${baseUrl}${p}`, {
      method,
      headers: { 'Content-Type': raw ? type : 'application/json', Authorization: `Bearer ${authToken}` },
      body: raw || (body === undefined ? undefined : JSON.stringify(body)),
    });
    const ct = res.headers.get('content-type') || '';
    const out = ct.includes('application/json') ? await res.json() : Buffer.from(await res.arrayBuffer());
    return { status: res.status, body: out, headers: res.headers };
  }
  const upload = async (bytes, kind = 'siv', extra = '') => {
    const r = await call(`/incoming/photos?kind=${kind}${extra}`, { method: 'POST', raw: bytes });
    if (r.body?.id) photoIds.add(r.body.id);
    return r;
  };
  const siv = (over = {}) => ({
    supplier_name: 'Coca-Cola', delivery_no: nextNo(), load_no: null, received_at: '2026-12-09',
    containers_amount: '0.00',
    items: [{ product_id: productIds[0], article_no: '900001', cases: 10, unit_price: '100.00' }],
    ...over,
  });
  const postSiv = async (body) => {
    const r = await call('/incoming', { method: 'POST', body });
    if (r.body?.id) deliveryIds.add(r.body.id);
    if (r.body?.truckload_id) truckloadIds.add(r.body.truckload_id);
    return r;
  };

  it('keeps a photo, gives it back, and keeps the same bytes only once', async () => {
    const bytes = fakePhoto();
    const a = await upload(bytes, 'siv', '&page_n=1&page_of=2');
    assert.equal(a.status, 201);
    const b = await upload(bytes, 'siv');
    assert.equal(b.status, 200);
    assert.equal(b.body.id, a.body.id, 'the same bytes are kept once');
    const { rows } = await db.query('SELECT count(*)::int AS n FROM paper_photos WHERE sha256 = $1', [photos.sha256(bytes)]);
    assert.equal(rows[0].n, 1);
    const got = await call(`/incoming/photos/${a.body.id}`);
    assert.equal(got.status, 200);
    assert.equal(got.headers.get('content-type'), 'image/jpeg');
    assert.ok(Buffer.compare(got.body, bytes) === 0, 'the bytes come back whole');
    assert.ok(Buffer.compare(await store.getBytes(db, a.body.id), bytes) === 0, 'through the store');
  });

  it('refuses a photo over 10 MB in plain words, and anything that is not a photo', async () => {
    const big = Buffer.alloc(photos.MAX_PHOTO_BYTES + 1, 1);
    const r = await upload(big);
    assert.equal(r.status, 413);
    assert.equal(r.body.code, 'too_large');
    assert.equal(r.body.error, 'This photo is larger than 10 MB, so it was not kept. Take it again, or choose a smaller one.');
    const exactly = await upload(Buffer.alloc(photos.MAX_PHOTO_BYTES, 2));
    assert.equal(exactly.status, 201, '10 MB itself is kept');
    assert.equal((await call('/incoming/photos?kind=siv', { method: 'POST', raw: Buffer.from('x'), type: 'text/plain' })).status, 400);
    assert.equal((await upload(fakePhoto(), 'receipt')).status, 400);
  });

  it('reads an SIV page once: asking again is answered from what was kept, at no cost', async () => {
    const { body: { id } } = await upload(fakePhoto());
    const first = await call(`/incoming/photos/${id}/reading`, { method: 'POST', body: {} });
    assert.equal(first.status, 200);
    assert.equal(first.body.reading.header.delivery_no, '809000001');
    const again = await call(`/incoming/photos/${id}/reading`, { method: 'POST', body: {} });
    assert.deepEqual(again.body.reading, first.body.reading);
    assert.equal(adapterCalls.length, 1, 'the reader was asked once');
    const { rows } = await db.query('SELECT outcome, input_tokens, output_tokens, cost_usd::float8 AS cost FROM second_reader_calls WHERE photo_id = $1', [id]);
    assert.deepEqual(rows, [{ outcome: 'read', input_tokens: 1000, output_tokens: 500, cost: 0.014 }]);
  });

  it('a load manifest page is read too, asked for as a manifest (migration 063)', async () => {
    adapterReply = async () => ({
      answer: { shipment_no: '51001', delivery_date: null, page_number: '1', page_count: '1',
        rows: [{ kind: 'article', article_no: '900001', description: null, cases: '10' }], total_delivered: '10' },
      usage: { input_tokens: 1000, output_tokens: 500 }, model: 'stand-in',
    });
    const { body: { id } } = await upload(fakePhoto(), 'manifest');
    const r = await call(`/incoming/photos/${id}/reading`, { method: 'POST', body: {} });
    assert.equal(r.status, 200);
    assert.equal(adapterCalls.length, 1);
    assert.equal(adapterCalls[0].schema, secondReader.MANIFEST_SCHEMA);
    assert.deepEqual(r.body.reading.products, [{ article_no: '900001', description: null, cases: 10 }]);
  });

  it('says each no-reading kind in plain words, and calls nothing when off or over the limit', async () => {
    const ask = async () => {
      const { body: { id } } = await upload(fakePhoto());
      return (await call(`/incoming/photos/${id}/reading`, { method: 'POST', body: {} })).body;
    };
    secondReader.__setAdapter(null);
    const saved = process.env.SECOND_READER;
    process.env.SECOND_READER = 'off';
    try {
      const off = await ask();
      assert.deepEqual([off.reading, off.no_reading, off.error], [null, 'off', 'The second reader is off on this server.']);
    } finally {
      if (saved === undefined) delete process.env.SECOND_READER; else process.env.SECOND_READER = saved;
      secondReader.__setAdapter(standIn);
    }
    for (const [kind, words] of [
      ['key_refused', 'The second reader refused the key.'],
      ['unreachable', 'The second reader could not be reached, or took too long.'],
      ['unusable', 'The second reader\'s answer could not be used.'],
    ]) {
      adapterReply = async () => { throw new ReaderError(kind); };
      const r = await ask();
      assert.deepEqual([r.reading, r.no_reading, r.error], [null, kind, words]);
    }
    // An answer that is not a reading.
    adapterReply = async () => ({ answer: 'nonsense', usage: { input_tokens: 10, output_tokens: 10 }, model: 'stand-in' });
    assert.equal((await ask()).no_reading, 'unusable');

    process.env.SECOND_READER_MONTHLY_LIMIT_USD = '0';
    adapterCalls = [];
    try {
      const r = await ask();
      assert.deepEqual([r.no_reading, r.error], ['limit', 'This month\'s limit for the second reader is reached.']);
      assert.equal(adapterCalls.length, 0, 'the reader is not called once the limit is reached');
    } finally {
      delete process.env.SECOND_READER_MONTHLY_LIMIT_USD;
    }
  });

  it('the guard counts this month\'s calls and stops at the limit', async () => {
    const spent = await spending.spentThisMonth(db);
    process.env.SECOND_READER_MONTHLY_LIMIT_USD = String(spent + 0.02);
    try {
      const one = await upload(fakePhoto());
      assert.ok((await call(`/incoming/photos/${one.body.id}/reading`, { method: 'POST', body: {} })).body.reading, 'under the limit: read');
      const two = await upload(fakePhoto());
      assert.ok((await call(`/incoming/photos/${two.body.id}/reading`, { method: 'POST', body: {} })).body.reading, 'still under');
      const three = await upload(fakePhoto());
      assert.equal((await call(`/incoming/photos/${three.body.id}/reading`, { method: 'POST', body: {} })).body.no_reading, 'limit');
    } finally {
      delete process.env.SECOND_READER_MONTHLY_LIMIT_USD;
    }
  });

  it('logs never hold a photo or a reading', async () => {
    const lines = [];
    const orig = { log: console.log, error: console.error, warn: console.warn, info: console.info };
    for (const k of Object.keys(orig)) console[k] = (...a) => lines.push(a.map(String).join(' '));
    const bytes = fakePhoto();
    try {
      const { body: { id } } = await upload(bytes);
      await call(`/incoming/photos/${id}/reading`, { method: 'POST', body: {} });
      adapterReply = async () => { throw new ReaderError('unreachable'); };
      const other = await upload(fakePhoto());
      await call(`/incoming/photos/${other.body.id}/reading`, { method: 'POST', body: {} });
    } finally {
      Object.assign(console, orig);
    }
    const all = lines.join('\n');
    assert.ok(!all.includes(bytes.toString('base64').slice(0, 40)));
    assert.ok(!all.includes('809000001'));
    assert.ok(!all.includes('TEST COLA'));
  });

  it('Confirm links an SIV\'s pages to it and a load manifest\'s to its truckload; a linked photo is never thrown away', async () => {
    const page1 = await upload(fakePhoto(), 'siv', '&page_n=1&page_of=2');
    const page2 = await upload(fakePhoto(), 'siv', '&page_n=2&page_of=2');
    const manifest = await upload(fakePhoto(), 'manifest');
    const s = await postSiv(siv({ photo_ids: [page2.body.id, page1.body.id, 'x', -1], manifest_photo_ids: [manifest.body.id] }));
    assert.equal(s.status, 201);
    const listed = await call(`/incoming/photos?delivery_id=${s.body.id}`);
    assert.deepEqual(listed.body, [
      { id: page1.body.id, page_n: 1, page_of: 2 },
      { id: page2.body.id, page_n: 2, page_of: 2 },
    ]);
    const { rows: [m] } = await db.query('SELECT delivery_id, truckload_id FROM paper_photos WHERE id = $1', [manifest.body.id]);
    assert.deepEqual(m, { delivery_id: null, truckload_id: s.body.truckload_id });

    // The same SIV sent again (a lost answer) changes nothing.
    const again = await call('/incoming', { method: 'POST', body: { ...siv(), delivery_no: s.body.delivery_no, photo_ids: [page1.body.id] } });
    assert.ok([200, 409].includes(again.status));
    assert.equal((await call(`/incoming/photos?delivery_id=${s.body.id}`)).body.length, 2);

    assert.deepEqual((await call(`/incoming/photos/${page1.body.id}`, { method: 'DELETE' })).body, { discarded: false });
    assert.deepEqual((await call(`/incoming/photos/${manifest.body.id}`, { method: 'DELETE' })).body, { discarded: false });
    const loose = await upload(fakePhoto());
    assert.deepEqual((await call(`/incoming/photos/${loose.body.id}`, { method: 'DELETE' })).body, { discarded: true });
    assert.equal(await store.getBytes(db, loose.body.id), null, 'its bytes went too');
    assert.equal((await call(`/incoming/photos/${loose.body.id}`)).status, 404);
  });

  it('an SIV from an older app (no photo ids) is entered as before', async () => {
    const s = await postSiv(siv());
    assert.equal(s.status, 201);
    assert.deepEqual((await call(`/incoming/photos?delivery_id=${s.body.id}`)).body, []);
  });

  it('no list and nothing a device downloads to work offline carries a photo: not one byte more', async () => {
    const s = await postSiv(siv());
    const reads = [
      '/incoming', '/incoming/sivs', '/incoming/truckloads', `/incoming/truckloads/${s.body.truckload_id}`,
      `/incoming/${s.body.id}`, '/incoming/article-matches', '/incoming/empty-sizes', '/products?include_inactive=true',
    ];
    const snapshot = async () => Promise.all(reads.map(async (p) => {
      const r = await call(p);
      assert.equal(r.status, 200, p);
      return JSON.stringify(r.body);
    }));
    const before = await snapshot();
    const page = await upload(fakePhoto(), 'siv');
    const manifest = await upload(fakePhoto(), 'manifest');
    const client = await db.connect();
    try {
      await photos.linkPhotos(client, {
        deliveryId: s.body.id, truckloadId: s.body.truckload_id, photoIds: [page.body.id], manifestPhotoIds: [manifest.body.id],
      });
    } finally {
      client.release();
    }
    await call(`/incoming/photos/${page.body.id}/reading`, { method: 'POST', body: {} });
    const afterLink = await snapshot();
    reads.forEach((p, i) => assert.equal(afterLink[i], before[i], `${p} did not change by one byte`));
    assert.equal((await call(`/incoming/photos?delivery_id=${s.body.id}`)).body.length, 1);
  });
});
