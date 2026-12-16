// Suggested article pairs (migration 069) and the loader that reads the owner's sheet.
//
// Every article number, description and product here is invented, and so is the sheet.
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const express = require('express');
const cookieParser = require('cookie-parser');
const jwt = require('jsonwebtoken');
const http = require('node:http');

process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgresql://localhost/leyble_hub';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret-key-32-chars-minimum!!';

const db = require('../src/db');
const incomingRoutes = require('../src/routes/incoming');
const { errorHandler } = require('../src/middleware/errorHandler');
const { articleKey } = require('../src/lib/sivTotals');
const loader = require('../scripts/load-article-suggestions');
const { knownArticles } = require('../src/lib/secondReader/knownArticles');

const SCRIPT = path.join(__dirname, '../scripts/load-article-suggestions.js');
const stamp = String(Date.now() % 1_000_000).padStart(6, '0');
let seq = 0;
const art = () => `66${stamp}${String(++seq).padStart(2, '0')}`;

describe('suggested article pairs', () => {
  let server;
  let baseUrl;
  let authToken;
  const productIds = [];
  const skus = [];
  const deliveryIds = [];
  const truckloadIds = [];
  let deliverySeq = 0;

  before(async () => {
    const { rows: [admin] } = await db.query(
      `SELECT id, email, full_name, role FROM users WHERE email = 'alvin@leyblestore.com' LIMIT 1`
    );
    authToken = jwt.sign(
      { id: admin.id, email: admin.email, role: admin.role, full_name: admin.full_name },
      process.env.JWT_SECRET
    );
    for (const name of ['TEST_SUGGEST_A 1.5L', 'TEST_SUGGEST_B 1.5L']) {
      const sku = `TS${skus.length}-${stamp}`;
      const { rows: [p] } = await db.query(
        `INSERT INTO products (name, category, unit, sku, base_wholesale_price, deposit_fee, current_stock, is_active)
         VALUES ($1, 'Softdrinks', 'case', $2, 100, 0, 50, TRUE) RETURNING id`,
        [name, sku]
      );
      productIds.push(p.id);
      skus.push(sku);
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
    await db.query('DELETE FROM supplier_article_suggestions WHERE product_id = ANY($1::int[])', [productIds]);
    await db.query('DELETE FROM supplier_article_matches WHERE product_id = ANY($1::int[])', [productIds]);
    await db.query('DELETE FROM inventory_audit_logs WHERE product_id = ANY($1::int[])', [productIds]);
    await db.query("DELETE FROM activity_logs WHERE entity_type = 'product' AND entity_id = ANY($1::int[])", [productIds]);
    if (deliveryIds.length) {
      await db.query("DELETE FROM activity_logs WHERE entity_type = 'delivery' AND entity_id = ANY($1::int[])", [deliveryIds]);
      await db.query('DELETE FROM supplier_delivery_items WHERE delivery_id = ANY($1::int[])', [deliveryIds]);
      await db.query('DELETE FROM supplier_deliveries WHERE id = ANY($1::int[])', [deliveryIds]);
    }
    if (truckloadIds.length) {
      await db.query("DELETE FROM activity_logs WHERE entity_type = 'truckload' AND entity_id = ANY($1::int[])", [truckloadIds]);
      await db.query('DELETE FROM supplier_load_manifests WHERE truckload_id = ANY($1::int[])', [truckloadIds]);
      await db.query('DELETE FROM supplier_truckload_keys WHERE truckload_id = ANY($1::int[])', [truckloadIds]);
      await db.query('DELETE FROM supplier_truckloads WHERE id = ANY($1::int[])', [truckloadIds]);
    }
    await db.query('DELETE FROM products WHERE id = ANY($1::int[])', [productIds]);
  });

  function call(p, options = {}) {
    return fetch(`${baseUrl}${p}`, {
      ...options,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${authToken}`, ...(options.headers || {}) },
    });
  }
  const suggest = async (articleNo, productId, note = 'From a made-up list') => {
    await db.query(
      `INSERT INTO supplier_article_suggestions (article_key, article_no, description, product_id, note)
       VALUES ($1, $2, 'TEST 1.5LPET1X12', $3, $4)`, [articleKey(articleNo), articleNo, productId, note]
    );
  };
  const suggestions = async () => (await (await call('/incoming/article-suggestions')).json());
  const pairs = async () => (await (await call('/incoming/article-matches')).json());
  const stock = async (id) => Number((await db.query('SELECT current_stock FROM products WHERE id = $1', [id])).rows[0].current_stock);
  const postSiv = async (items) => {
    deliverySeq += 1;
    const res = await call('/incoming', {
      method: 'POST',
      body: JSON.stringify({
        supplier_name: 'Coca-Cola', delivery_no: `8${stamp}${String(deliverySeq).padStart(3, '0')}`,
        load_no: `L${stamp}`, invoice_date: '2026-12-08', received_at: '2026-12-09', payment_terms_days: 7,
        containers_amount: '0.00', printed_total: '100.00', items,
      }),
    });
    const body = await res.json();
    if (body?.id) deliveryIds.push(body.id);
    return { status: res.status, body };
  };

  it('is offered with its product and note, and never as a pair; it moves no stock', async () => {
    const a = art();
    const before = await stock(productIds[0]);
    await suggest(a, productIds[0]);
    const s = (await suggestions()).find((x) => x.article_key === articleKey(a));
    assert.equal(s.product_id, productIds[0]);
    assert.equal(s.sku, skus[0]);
    assert.equal(s.note, 'From a made-up list');
    assert.equal((await pairs()).some((m) => m.article_key === articleKey(a)), false, 'not a pair');
    assert.equal(await stock(productIds[0]), before);
    // A line of that article still needs a product chosen by a person.
    const { status } = await postSiv([{ article_no: a, cases: 1, unit_price: '100.00' }]);
    assert.equal(status, 400);
  });

  it('accepted: answering with the suggested product writes the pair and removes the suggestion', async () => {
    const a = art();
    await suggest(a, productIds[0]);
    const { status } = await postSiv([{ product_id: productIds[0], article_no: a, cases: 1, unit_price: '100.00', match_source: 'asked' }]);
    assert.equal(status, 201);
    const pair = (await pairs()).find((m) => m.article_key === articleKey(a));
    assert.equal(pair.product_id, productIds[0]);
    assert.equal((await suggestions()).some((x) => x.article_key === articleKey(a)), false);
    const { rows } = await db.query('SELECT 1 FROM supplier_article_suggestions WHERE article_key = $1', [articleKey(a)]);
    assert.equal(rows.length, 0);
  });

  it('overridden: answering with another product writes that pair and removes the suggestion', async () => {
    const a = art();
    await suggest(a, productIds[0]);
    // Written with spaces and leading zeros, as a person might type it.
    const written = `00${a.slice(0, 3)} ${a.slice(3)}`;
    const { status, body } = await postSiv([{ product_id: productIds[1], article_no: written, cases: 1, unit_price: '100.00', match_source: 'asked' }]);
    assert.equal(status, 201);
    const { rows: [item] } = await db.query('SELECT article_no FROM supplier_delivery_items WHERE delivery_id = $1', [body.id]);
    assert.equal(item.article_no, `00${a}`, 'kept with no spaces in it');
    const pair = (await pairs()).find((m) => m.article_key === articleKey(a));
    assert.equal(pair.product_id, productIds[1]);
    assert.equal((await suggestions()).some((x) => x.article_key === articleKey(a)), false);
  });

  it('pairing from the list of articles also removes the suggestion', async () => {
    const a = art();
    await suggest(a, productIds[0]);
    const put = await call(`/incoming/article-matches/${encodeURIComponent(` ${a.slice(0, 2)} ${a.slice(2)}`)}`, {
      method: 'PUT', body: JSON.stringify({ product_id: productIds[1] }),
    });
    assert.equal(put.status, 200);
    assert.equal((await put.json()).article_key, articleKey(a));
    assert.equal((await suggestions()).some((x) => x.article_key === articleKey(a)), false);
  });

  it('a pair made on one device is what every other device reads, whatever way it was written', async () => {
    const a = art();
    await postSiv([{ product_id: productIds[0], article_no: `0${a}`, cases: 1, unit_price: '100.00', match_source: 'asked' }]);
    // Another account (another device) reads the same pairs.
    const { rows: [other] } = await db.query(`SELECT id, email, full_name, role FROM users WHERE email = 'josie@leyblestore.com'`);
    const otherToken = jwt.sign({ id: other.id, email: other.email, role: other.role, full_name: other.full_name }, process.env.JWT_SECRET);
    const res = await call('/incoming/article-matches', { headers: { Authorization: `Bearer ${otherToken}` } });
    const pair = (await res.json()).find((m) => m.article_key === articleKey(`  ${a} `));
    assert.equal(pair.product_id, productIds[0]);
  });

  it('a suggestion beside a confirmed pair is never offered', async () => {
    const a = art();
    await postSiv([{ product_id: productIds[1], article_no: a, cases: 1, unit_price: '100.00', match_source: 'asked' }]);
    await suggest(a, productIds[0]);
    assert.equal((await suggestions()).some((x) => x.article_key === articleKey(a)), false);
    assert.equal((await pairs()).find((m) => m.article_key === articleKey(a)).product_id, productIds[1]);
  });

  it('one key form everywhere: an article kept with a gap still meets its pair', async () => {
    // A six-digit article starting with 1, the shape the second reader's list keeps.
    const a = `1${stamp.slice(1)}`;
    const gapped = `${a.slice(0, 3)} ${a.slice(3)}`;
    const { status, body: d } = await postSiv([{ product_id: productIds[1], article_no: a, cases: 1, unit_price: '100.00', match_source: 'asked' }]);
    assert.equal(status, 201, JSON.stringify(d));
    // An SIV line entered before article numbers were kept with no spaces in them.
    await db.query('UPDATE supplier_delivery_items SET article_no = $1 WHERE delivery_id = $2', [gapped, d.id]);

    // The list of articles: the old line and the pair are one article.
    const { items, matches } = await (await call('/incoming/articles')).json();
    const item = items.find((it) => it.delivery_id === d.id);
    const pair = matches.find((m) => m.product_id === productIds[1] && m.article_key === articleKey(a));
    assert.ok(pair, 'the pair is kept under the no-space key');
    assert.equal(item.article_key, pair.article_key);

    // A load manifest read with the gap shows the remembered product beside the line.
    const res = await call('/incoming/manifests', {
      method: 'POST',
      body: JSON.stringify({
        shipment_no: `5${stamp}`, delivery_date: '2026-12-08', printed_total_cases: 1, received_at: '2026-12-09',
        lines: [{ article_no: gapped, cases: 1 }],
      }),
    });
    const m = await res.json();
    assert.equal(res.status, 201, JSON.stringify(m));
    truckloadIds.push(m.truckload_id);
    const t = await (await call(`/incoming/truckloads/${m.truckload_id}`)).json();
    assert.equal(t.manifest.lines[0].match?.product_id, productIds[1]);

    // The second reader's list names it once, with no gap.
    const known = await knownArticles(db);
    assert.ok(known.some((k) => k.article_no === a));
    assert.ok(!known.some((k) => /\s/.test(k.article_no)));
  });

  // ── The loader ──

  const sheet = (rows) => [
    '﻿Confirmed pairs,,,,',
    'Matcode,Material Description,Product Name,Shortcut,Note',
    ...rows.confirmed,
    ',,,,',
    'From pictures,,,,',
    'Matcode,Material Description,Product Name,Shortcut,Note',
    ...rows.pictured,
    ',,,,',
    'Seen but not sold,,,,',
    'Matcode,Material Description,Product Name,Shortcut,Note',
    ...rows.notSold,
  ].join('\r\n');

  it('loads the unconfirmed rows as suggestions, skips what it cannot place, leaves pairs alone, and is safe twice', async () => {
    const [pairedArt, loadA, loadB, noShortcut, unknownShortcut, confirmedRow, notSold] = [art(), art(), art(), art(), art(), art(), art()];
    await postSiv([{ product_id: productIds[1], article_no: pairedArt, cases: 1, unit_price: '100.00', match_source: 'asked' }]);
    const text = sheet({
      confirmed: [
        `${confirmedRow},"TEST 1.5LPET1X12 A",Test A,${skus[0]},`,
        `${pairedArt},TEST 1.5LPET1X12 A,Test A,${skus[0]},"From picture, not confirmed"`,
      ],
      pictured: [
        `00${loadA},"TEST 1.5LPET1X12 A, ""big""",Test A,${skus[0]},"From picture, not confirmed"`,
        `${loadB},TEST 1.5LPET1X12 B,Test B,${skus[1]},"from picture, NOT confirmed (old list)"`,
        `${noShortcut},TEST 1.5LPET1X12 C,Test C,,"From picture, not confirmed"`,
        `${unknownShortcut},TEST 1.5LPET1X12 D,Test D,NO-SUCH-${stamp},"From picture, not confirmed"`,
      ],
      notSold: [`${notSold},TEST SOMETHING ELSE,,${skus[0]},"From picture, not confirmed"`],
    });

    const client = await db.connect();
    let first;
    let second;
    try {
      first = await loader.loadSuggestions(text, client);
      second = await loader.loadSuggestions(text, client);
    } finally {
      client.release();
    }
    assert.equal(first.sections, 3);
    assert.deepEqual(first.loaded.map((r) => articleKey(r.matcode)).sort(), [loadA, loadB].map(articleKey).sort());
    assert.equal(first.confirmed, 1, 'a row not marked "From picture" is left alone');
    const why = Object.fromEntries(first.skipped.map((r) => [articleKey(r.matcode), r.why]));
    assert.match(why[articleKey(noShortcut)], /empty Shortcut/);
    assert.match(why[articleKey(unknownShortcut)], /no product with code/);
    assert.match(why[articleKey(pairedArt)], /already paired/);
    assert.equal(why[articleKey(notSold)], undefined, 'the third section is not read');

    // Twice: nothing new, nothing changed.
    assert.equal(second.loaded.length, 0);
    assert.equal(second.updated.length, 0);
    assert.equal(second.unchanged.length, 2);

    const { rows } = await db.query(
      `SELECT article_key, article_no, description, product_id, note FROM supplier_article_suggestions
        WHERE article_key = ANY($1::text[]) ORDER BY article_key`,
      [[loadA, loadB, noShortcut, unknownShortcut, pairedArt, confirmedRow, notSold].map(articleKey)]
    );
    assert.deepEqual(rows.map((r) => [r.article_key, r.product_id]), [[articleKey(loadA), productIds[0]], [articleKey(loadB), productIds[1]]].sort());
    assert.equal(rows.find((r) => r.article_key === articleKey(loadA)).description, 'TEST 1.5LPET1X12 A, "big"');
    assert.match(rows[0].note, /not confirmed/);
    // The confirmed pair is untouched.
    assert.equal((await pairs()).find((m) => m.article_key === articleKey(pairedArt)).product_id, productIds[1]);
  });

  it('the loader refuses without an explicit database URL, and never prints the one it is given', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'suggest-sheet-'));
    const file = path.join(dir, 'sheet.csv');
    const a = art();
    fs.writeFileSync(file, sheet({
      confirmed: [], pictured: [`${a},TEST X,Test A,${skus[0]},"From picture, not confirmed"`], notSold: [],
    }));
    const env = { PATH: process.env.PATH, HOME: process.env.HOME };
    const refused = spawnSync(process.execPath, [SCRIPT, file], { env, encoding: 'utf8' });
    assert.equal(refused.status, 2);
    assert.match(refused.stderr, /Refused/);

    const url = process.env.DATABASE_URL;
    const ran = spawnSync(process.execPath, [SCRIPT, file, '--database-url', url], { env, encoding: 'utf8' });
    assert.equal(ran.status, 0, ran.stderr);
    assert.match(ran.stdout, /Loaded as suggestions: 1/);
    assert.ok(!ran.stdout.includes(url) && !ran.stderr.includes(url), 'the URL is never printed');

    // A failure carrying the URL in its message does not print it either.
    const bad = `${url.replace(/\/[^/]*$/, '')}/no_such_db_${stamp}`;
    const failed = spawnSync(process.execPath, [SCRIPT, file], { env: { ...env, DATABASE_URL: bad }, encoding: 'utf8' });
    assert.equal(failed.status, 1);
    assert.ok(!failed.stderr.includes(bad) && !failed.stdout.includes(bad));
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('reads a quoted CSV with a byte-order mark', () => {
    const rows = loader.parseCsv('﻿a,"b, c","d ""e"""\r\n"f\ng",h\n');
    assert.deepEqual(rows, [['a', 'b, c', 'd "e"'], ['f\ng', 'h']]);
  });
});
