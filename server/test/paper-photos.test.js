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
const { knownArticles, MAX_ARTICLES } = require('../src/lib/secondReader/knownArticles');
const photos = require('../src/lib/paperPhotos');
const store = require('../src/lib/paperPhotoStore');

const MIGRATION = fs.readFileSync(path.join(__dirname, '../db/migrations/059_paper_photos.sql'), 'utf8');
const MIGRATION_064 = fs.readFileSync(path.join(__dirname, '../db/migrations/064_second_reader_call_error.sql'), 'utf8');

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
  b[0] = 0xff; b[1] = 0xd8; b[2] = 0xff; seq += 1; // starts like a JPEG; the rest is noise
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
    walk(secondReader.MANIFEST_SCHEMA);
    assert.match(secondReader.SIV_INSTRUCTION, /exactly as it is printed/);
    assert.match(secondReader.SIV_INSTRUCTION, /Never guess/);
  });

  it('teaches the paper: the known articles, the shapes it prints, how its sums fit, and when Containers is 0', () => {
    const known = [{ article_no: '100501', description: 'TEST COLA 1L X12' }, { article_no: '100502', description: null },
      { article_no: '900001', description: 'NOT AN ARTICLE SHAPE' }];
    const siv = secondReader.sivInstruction(known);
    assert.match(siv, /100501 — TEST COLA 1L X12\n100502$/m, 'each known article on its own line, with its description');
    assert.doesNotMatch(siv, /900001/, 'a number the paper never prints is not taught');
    assert.match(siv, /An article number is 6 digits and starts with 1/);
    assert.match(siv, /The Delivery No is 9 digits/);
    assert.match(siv, /two decimals after a dot, and commas group the thousands in threes/);
    assert.match(siv, /AMOUNT = QUANTITY \(whole cases\) × UNIT PRICE/);
    assert.match(siv, /NET = DEL − RET, and AMOUNT = NET × DEPOSIT/);
    assert.match(siv, /Total = Products − Discount \+ Containers/);
    assert.match(siv, /"Page 1 of 1"[^.]*no EMPTIES block anywhere, nothing was charged for containers, so Containers is 0\.00/);
    assert.match(siv, /add one entry to "concluded"/);
    assert.match(siv, /If two values are still possible, the value is not settled: give ""/);
    assert.match(secondReader.sivInstruction([]), /The store has no articles on record yet/);
    assert.equal(secondReader.SIV_INSTRUCTION, secondReader.sivInstruction([]));
    const manifest = secondReader.manifestInstruction(known);
    assert.match(manifest, /100501 — TEST COLA 1L X12/);
    assert.match(manifest, /An article number is 6 digits and starts with 1/);
    assert.match(manifest, /Never guess/);
  });

  it('an article number that is not 6 digits, and a Delivery No that is not 9, are nothing read', () => {
    const r = secondReader.toSivReading({
      ...ANSWER, delivery_no: '80900001',
      items: [{ ...ANSWER.items[0], article_no: '90001' }, { ...ANSWER.items[0], article_no: '9000011' },
        { ...ANSWER.items[0], article_no: '100 501' }],
    });
    assert.equal(r.header.delivery_no, null, '8 digits');
    assert.deepEqual(r.items.map((it) => it.article_no), [null, null, '100501']);
    assert.equal(secondReader.toSivReading({ ...ANSWER, delivery_no: '8090000011' }).header.delivery_no, null, '10 digits');
    assert.equal(secondReader.deliveryNo('809000001'), '809000001');
    const m = secondReader.toManifestReading({
      shipment_no: '51001', delivery_date: '', page_number: '1', page_count: '1', total_delivered: '20',
      rows: [{ kind: 'article', article_no: '9000011', description: '', cases: '10' },
        { kind: 'article', article_no: '100501', description: '', cases: '10' }],
    });
    assert.deepEqual(m.products.map((p) => p.article_no), [null, '100501']);
  });

  it('keeps what the reader says it concluded, with why, and only where it gave a value', () => {
    const r = secondReader.toSivReading({
      ...ANSWER, containers: '0.00', empties: [], empties_total_count: '', empties_total_amount: '',
      items: [{ ...ANSWER.items[0], article_no: '100501' }, { ...ANSWER.items[1], article_no: '' }],
      concluded: [
        { field: 'containers', row: '', reason: '  Page 1 of 1 with no EMPTIES block, so Containers is 0.00 ' },
        { field: 'items.article_no', row: '1', reason: 'the 4th digit is smudged; the known article for this description' },
        { field: 'items.article_no', row: '2', reason: 'a conclusion that gave nothing' },
        { field: 'items.cases', row: '9', reason: 'no such row' },
        { field: 'products', row: '', reason: '' },
        { field: 'not_a_field', row: '', reason: 'x' },
        { field: 'containers', row: '', reason: 'twice' },
        'nonsense',
      ],
    });
    assert.deepEqual(r.concluded, [
      { field: 'containers', path: 'summary.containers', index: null, reason: 'Page 1 of 1 with no EMPTIES block, so Containers is 0.00' },
      { field: 'items.article_no', path: 'items.article_no', index: 0, reason: 'the 4th digit is smudged; the known article for this description' },
    ]);
    assert.equal(r.summary.containers, 0);
    assert.deepEqual(secondReader.toSivReading(ANSWER).concluded, [], 'nothing concluded: an empty list');
    const m = secondReader.toManifestReading({
      shipment_no: '51001', delivery_date: '', page_number: '1', page_count: '1', total_delivered: '10',
      rows: [{ kind: 'article', article_no: '100501', description: '', cases: '10' }],
      concluded: [{ field: 'rows.article_no', row: '1', reason: 'the description beside it' }],
    });
    assert.deepEqual(m.concluded, [{ field: 'rows.article_no', path: 'rows.article_no', index: 0, reason: 'the description beside it' }]);
  });

  it('reads the handwritten RETURNS box: explained, with the sizes the store remembers, asked for as rows of text', () => {
    const siv = secondReader.sivInstruction([], [{ name: 'Testsize' }, 'Other Size', { name: '  ' }, 'Testsize']);
    assert.match(siv, /The RETURNS box/);
    assert.match(siv, /handwriting, often shorthand/);
    assert.match(siv, /a count of cases under FULL/);
    assert.match(siv, /a count of cases under EMPTIES/);
    assert.match(siv, /grid lines[^.]*signatures crossing the box are not rows/);
    assert.match(siv, /Never add a row that is not written in the box/);
    assert.match(siv, /in its own words[^:]*: Testsize, Other Size$/m, 'each remembered size once, names only');
    assert.match(secondReader.sivInstruction([]), /no sizes of empties on record yet/);
    assert.doesNotMatch(secondReader.manifestInstruction([]), /RETURNS/, 'a manifest has no RETURNS box');
    const row = secondReader.SIV_SCHEMA.properties.returns;
    assert.equal(row.type, 'array');
    assert.deepEqual(Object.keys(row.items.properties).sort(), ['article_no', 'description', 'empties', 'full', 'reason']);
    assert.ok(Object.values(row.items.properties).every((p) => p.type === 'string'), 'text only, never a union');
  });

  it('keeps each RETURNS row as written: a full row and two empties rows, and nothing for a row it could not use', () => {
    const r = secondReader.toSivReading({
      ...ANSWER,
      returns: [
        { article_no: '900 001', description: 'Test cola', full: '2', empties: '', reason: 'BO' },
        { article_no: '', description: '  Testsize ', full: '', empties: '10', reason: '' },
        { article_no: '', description: 'Other size', full: '', empties: '4', reason: '' },
        { article_no: '', description: 'smudge', full: '', empties: '', reason: '' },
        { article_no: '', description: '', full: '3', empties: '', reason: '' },
        { article_no: '', description: 'Odd count', full: 'two', empties: '', reason: '' },
        'nonsense',
      ],
    });
    assert.deepEqual(r.returns, [
      { article_no: '900001', description: 'Test cola', full: 2, empties: null, reason: 'BO' },
      { article_no: null, description: 'Testsize', full: null, empties: 10, reason: null },
      { article_no: null, description: 'Other size', full: null, empties: 4, reason: null },
    ]);
    assert.deepEqual(secondReader.toSivReading({ ...ANSWER, returns: [] }).returns, [], 'a blank box: read, nothing written');
    assert.deepEqual(secondReader.toSivReading(ANSWER).returns, [], 'an answer without the box reads as nothing written');
  });

  it('keeps both schemas inside the API\'s structured-output limits', () => {
    // Structured outputs, "Schema complexity limits": at most 16 parameters with union
    // types (anyOf / a type array) and 24 optional parameters across a request's schemas.
    // SIV_SCHEMA once had 27 nullable anyOf fields, and every real call was refused.
    const tally = (s, t = { unions: 0, optional: 0 }) => {
      if (!s || typeof s !== 'object') return t;
      if (Array.isArray(s.anyOf) || Array.isArray(s.type)) t.unions += 1;
      if (s.type === 'object') {
        t.optional += Object.keys(s.properties).filter((k) => !(s.required || []).includes(k)).length;
        Object.values(s.properties).forEach((v) => tally(v, t));
      }
      if (s.type === 'array') tally(s.items, t);
      (s.anyOf || []).forEach((v) => tally(v, t));
      return t;
    };
    for (const schema of [secondReader.SIV_SCHEMA, secondReader.MANIFEST_SCHEMA]) {
      const t = tally(schema);
      assert.ok(t.unions <= 16, `union-typed parameters: ${t.unions}`);
      assert.ok(t.optional <= 24, `optional parameters: ${t.optional}`);
      assert.equal(t.unions, 0, 'no nullable fields at all: "" stands for nothing read');
    }
    assert.match(secondReader.SIV_INSTRUCTION, /empty string/);
    assert.match(secondReader.MANIFEST_INSTRUCTION, /empty string/);
  });

  it('reads an empty string from the reader as nothing read', () => {
    const blank = Object.fromEntries(Object.entries(ANSWER).map(([k, v]) => [k, typeof v === 'string' ? '' : v]));
    blank.items = [{ article_no: '', description: '', cases: '', unit_price: '', amount: '', cash_discount_per_case: '', cash_discount_amount: '' }];
    const r = secondReader.toSivReading(blank);
    assert.deepEqual(r.header, { delivery_no: null, order_no: null, load_no: null, date: null, terms_days: null, page: null });
    assert.deepEqual(r.items[0], { article_no: null, description: null, cases: null, unit_price: null, amount: null, disc_case: null, disc_amount: null });
    assert.deepEqual(r.summary, { products: null, discount: null, containers: null, total: null });
    const m = secondReader.toManifestReading({
      shipment_no: '', delivery_date: '', page_number: '', page_count: '', total_delivered: '',
      rows: [{ kind: 'article', article_no: '900001', description: '', cases: '10' }, { kind: 'sub_total', article_no: '', description: '', cases: '10' }],
    });
    assert.equal(m.shipment_no, null);
    assert.deepEqual(m.products, [{ article_no: '900001', description: null, cases: 10 }]);
    assert.deepEqual(m.subtotals, [10]);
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

  const read = (bytes = fakePhoto(512), mimeType = 'image/jpeg') => secondReader.readSivPage(
    { bytes, mimeType }, { adapter: claude });
  const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), crypto.randomBytes(64)]);

  it('sends the photo once, as it came, with our schema as the answer\'s format', async () => {
    const bytes = fakePhoto(512);
    const out = await read(bytes, 'image/jpeg');
    assert.equal(out.ok, true);
    assert.equal(out.reading.header.delivery_no, '809000001');
    assert.deepEqual(out.usage, { input_tokens: 1500, output_tokens: 800 });
    assert.equal(sent.length, 1);
    const [body] = sent;
    assert.equal(body.model, 'claude-opus-5-5');
    assert.deepEqual(body.output_config.format, { type: 'json_schema', schema: secondReader.SIV_SCHEMA });
    const [image, text] = body.messages[0].content;
    assert.equal(image.type, 'image');
    assert.deepEqual(image.source, { type: 'base64', media_type: 'image/jpeg', data: bytes.toString('base64') });
    assert.equal(text.text, secondReader.SIV_INSTRUCTION);
    assert.equal(body.thinking, undefined, 'thinking is not turned off (this model refuses that)');
    assert.deepEqual(body.output_config, { effort: 'high', format: { type: 'json_schema', schema: secondReader.SIV_SCHEMA } });
    assert.equal(body.max_tokens, 16000);
    assert.deepEqual(Object.keys(body).sort(), ['max_tokens', 'messages', 'model', 'output_config'],
      'nothing else: no tool_choice, no prefill, no sampling settings');
  });

  it('declares the type the bytes are, never the type the photo came with', async () => {
    assert.equal(claude.imageTypeOf(fakePhoto(16)), 'image/jpeg');
    assert.equal(claude.imageTypeOf(PNG), 'image/png');
    assert.equal(claude.imageTypeOf(Buffer.from('GIF89a......')), 'image/gif');
    assert.equal(claude.imageTypeOf(Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBPVP8 ')])), 'image/webp');
    assert.equal(claude.imageTypeOf(Buffer.concat([Buffer.alloc(4), Buffer.from('ftypheic')])), null, 'HEIC is not one the API takes');
    assert.equal(claude.imageTypeOf(Buffer.alloc(0)), null);

    await read(PNG, 'image/jpeg');
    assert.equal(sent[0].messages[0].content[0].source.media_type, 'image/png', 'a PNG named as a JPEG goes as a PNG');
    await read(fakePhoto(64), 'application/octet-stream');
    assert.equal(sent[1].messages[0].content[0].source.media_type, 'image/jpeg');
  });

  it('does not send a photo the API would refuse, and says why', async () => {
    const heic = await read(Buffer.concat([Buffer.alloc(4), Buffer.from('ftypheic'), crypto.randomBytes(32)]), 'image/heic');
    assert.equal(heic.ok, false);
    assert.equal(heic.kind, 'unusable');
    assert.match(heic.detail.message, /not a JPEG, PNG, GIF or WebP \(it came as image\/heic\)/);
    const big = fakePhoto(Math.ceil((claude.MAX_IMAGE_BASE64_BYTES / 4) * 3) + 3);
    const over = await read(big);
    assert.equal(over.kind, 'unusable');
    assert.match(over.detail.message, /over the API's 10485760-byte limit/);
    assert.equal(sent.length, 0, 'neither was sent');
    const under = fakePhoto(Math.floor((claude.MAX_IMAGE_BASE64_BYTES / 4) * 3));
    assert.equal((await read(under)).ok, true, 'just under the limit is sent');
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
      assert.equal(out.detail.stop_reason, r.stop_reason, 'the stop reason is kept');
    }
  });

  it('keeps the API\'s own reason for a refused request, and never the key, the photo or a header', async () => {
    const key = 'sk-ant-usr-not-a-real-key-0123456789';
    const headers = new Headers({ 'request-id': 'req_011test', 'x-api-key': key, 'anthropic-workspace-id': 'wrkspc_test' });
    const body = { type: 'error', error: { type: 'invalid_request_error', message: `output_config.format.schema: too many parameters with union types (27 > 16). key ${key} ${'x'.repeat(800)}` } };
    const err = Anthropic.APIError.generate(400, body, undefined, headers);
    assert.ok(err instanceof Anthropic.BadRequestError);
    reply = async () => { throw err; };
    const photo = fakePhoto(256);
    const out = await read(photo);
    assert.equal(out.kind, 'unusable');
    assert.equal(out.detail.status, 400);
    assert.equal(out.detail.type, 'invalid_request_error');
    assert.equal(out.detail.request_id, 'req_011test');
    assert.match(out.detail.message, /^output_config\.format\.schema: too many parameters with union types \(27 > 16\)/);
    assert.ok(out.detail.message.length <= 500, 'cut to 500 characters');
    const kept = JSON.stringify(out.detail);
    assert.ok(!kept.includes(key) && !kept.includes('sk-ant-'), 'never the key');
    assert.ok(!kept.includes('wrkspc_test') && !kept.includes('x-api-key'), 'never a header');
    assert.ok(!kept.includes(photo.toString('base64').slice(0, 40)), 'never the photo');
    assert.deepEqual(Object.keys(out.detail).sort(), ['message', 'request_id', 'status', 'type']);

    // A connection failure has no status or request id: its own name and message.
    reply = async () => { throw new Anthropic.APIConnectionTimeoutError(); };
    const down = await read();
    assert.equal(down.kind, 'unreachable');
    assert.equal(down.detail.type, 'APIConnectionTimeoutError');
    assert.equal(down.detail.status, undefined);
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
      await client.query(MIGRATION_064);
      await client.query(MIGRATION_064);
      const { rows: [col] } = await client.query(
        `SELECT data_type, is_nullable FROM information_schema.columns
          WHERE table_name = 'second_reader_calls' AND column_name = 'error_detail'`);
      assert.deepEqual(col, { data_type: 'jsonb', is_nullable: 'YES' }, 'migration 064: one nullable column, twice over');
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
    const { rows } = await db.query('SELECT outcome, input_tokens, output_tokens, cost_usd::float8 AS cost, error_detail FROM second_reader_calls WHERE photo_id = $1', [id]);
    assert.deepEqual(rows, [{ outcome: 'read', input_tokens: 1000, output_tokens: 500, cost: 0.014, error_detail: null }]);
  });

  it('sends the articles the store knows with the instruction, and keeps and returns what the reader concluded', async () => {
    const article = `1${String(stamp % 100000).padStart(5, '0')}`;
    await db.query(
      `INSERT INTO supplier_article_matches (article_key, article_no, description, product_id, created_by, updated_by)
       VALUES ($1, $1, 'TEST KNOWN COLA 1L X12', $2, $3, $3)`, [article, productIds[0], userId]);
    adapterReply = async () => ({
      answer: {
        ...ANSWER, empties: [], empties_total_count: '', empties_total_amount: '', containers: '0.00',
        items: [{ ...ANSWER.items[0], article_no: article }],
        concluded: [
          { field: 'containers', row: '', reason: 'no EMPTIES block, so 0' },
          { field: 'items.article_no', row: '1', reason: 'the 3rd digit is smudged; the known article for this description' },
        ],
      },
      usage: { input_tokens: 1000, output_tokens: 500 }, model: 'stand-in',
    });
    const { body: { id } } = await upload(fakePhoto());
    const read = await call(`/incoming/photos/${id}/reading`, { method: 'POST', body: {} });
    assert.equal(read.status, 200);
    assert.ok(adapterCalls[0].instruction.includes(`${article} — TEST KNOWN COLA 1L X12`), 'the known article is in the instruction');
    // An article entered on an SIV line counts too, from then on.
    const lineArticle = `1${String((stamp + 1) % 100000).padStart(5, '0')}`;
    const entered = await postSiv(siv({ items: [{ product_id: productIds[0], article_no: lineArticle, description: 'TEST LINE ORANGE 8OZ', cases: 10, unit_price: '100.00' }] }));
    assert.equal(entered.status, 201, JSON.stringify(entered.body));
    const known = await knownArticles(db);
    assert.ok(known.some((a) => a.article_no === lineArticle && a.description === 'TEST LINE ORANGE 8OZ'));
    assert.ok(known.every((a) => /^1\d{5}$/.test(a.article_no)) && known.length <= MAX_ARTICLES);
    const concluded = [
      { field: 'containers', path: 'summary.containers', index: null, reason: 'no EMPTIES block, so 0' },
      { field: 'items.article_no', path: 'items.article_no', index: 0, reason: 'the 3rd digit is smudged; the known article for this description' },
    ];
    assert.deepEqual(read.body.reading.concluded, concluded, 'returned to the device');
    assert.equal(read.body.reading.summary.containers, 0);
    const { rows: [kept] } = await db.query("SELECT reading FROM second_reader_calls WHERE photo_id = $1 AND outcome = 'read'", [id]);
    assert.deepEqual(kept.reading.concluded, concluded, 'kept with the reading');
    const again = await call(`/incoming/photos/${id}/reading`, { method: 'POST', body: {} });
    assert.deepEqual(again.body.reading.concluded, concluded, 'and answered from what was kept');
  });

  it('sends the remembered sizes of empties with an SIV page, and returns the RETURNS rows as read', async () => {
    const name = `Testsize ${stamp}`;
    await db.query(
      `INSERT INTO supplier_empty_sizes (name_key, name, deposit_per_case) VALUES ($1, $2, 100.00)
       ON CONFLICT (name_key) DO NOTHING`, [name.toLowerCase(), name]);
    adapterReply = async () => ({
      answer: { ...ANSWER, returns: [{ article_no: '', description: name, full: '', empties: '10', reason: '' }] },
      usage: { input_tokens: 1000, output_tokens: 500 }, model: 'stand-in',
    });
    const { body: { id } } = await upload(fakePhoto());
    const read = await call(`/incoming/photos/${id}/reading`, { method: 'POST', body: {} });
    assert.equal(read.status, 200);
    assert.ok(adapterCalls[0].instruction.includes(name), 'the size is in the instruction');
    const rows = [{ article_no: null, description: name, full: null, empties: 10, reason: null }];
    assert.deepEqual(read.body.reading.returns, rows);
    const { rows: [kept] } = await db.query("SELECT reading FROM second_reader_calls WHERE photo_id = $1 AND outcome = 'read'", [id]);
    assert.deepEqual(kept.reading.returns, rows, 'kept with the reading');
    await db.query('DELETE FROM supplier_empty_sizes WHERE name_key = $1', [name.toLowerCase()]);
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

  it('keeps why a call gave no reading on its row, and logs one line of it', async () => {
    const detail = { status: 400, type: 'invalid_request_error', message: 'Schema is too complex for compilation.', request_id: 'req_011route' };
    adapterReply = async () => { throw new ReaderError('unusable', { model: 'claude-opus-5-5', detail }); };
    const { body: { id } } = await upload(fakePhoto());
    const logged = [];
    const warn = console.warn;
    console.warn = (...a) => logged.push(a.join(' '));
    let r;
    try {
      r = await call(`/incoming/photos/${id}/reading`, { method: 'POST', body: {} });
    } finally {
      console.warn = warn;
    }
    assert.deepEqual([r.body.no_reading, r.body.error], ['unusable', 'The second reader\'s answer could not be used.'],
      'the app is told exactly what it was told before');
    assert.equal(r.body.detail, undefined, 'the reason stays on the server');
    const { rows } = await db.query('SELECT outcome, model, error_detail FROM second_reader_calls WHERE photo_id = $1', [id]);
    assert.deepEqual(rows, [{ outcome: 'unusable', model: 'claude-opus-5-5', error_detail: detail }]);
    assert.equal(logged.length, 1);
    assert.equal(logged[0], `[second-reader] no reading: photo ${id}, stand-in claude-opus-5-5, unusable, status 400, `
      + 'type invalid_request_error, request req_011route, message "Schema is too complex for compilation."');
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
    // Each with the moment it was added and, kept, no moment it was removed (migration 068).
    assert.deepEqual(listed.body.map(({ added_at: a, ...p }) => (Number.isNaN(Date.parse(a)) ? null : p)), [
      { id: page1.body.id, page_n: 1, page_of: 2, removed_at: null },
      { id: page2.body.id, page_n: 2, page_of: 2, removed_at: null },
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
