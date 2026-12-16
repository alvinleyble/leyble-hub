// The deposit of each code in an SIV's printed EMPTIES block, remembered for every
// device (migration 066, routes/incoming.js rememberEmptiesDeposits), and the sizes of
// what went back (rememberSizes): a negative deposit is refused with a 400 and never
// reaches the remember step, and each is one statement, never one per row.
//
// Every number and code here is invented. Nothing comes from a real paper.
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
const { errorHandler } = require('../src/middleware/errorHandler');

const MIGRATION = fs.readFileSync(path.join(__dirname, '../db/migrations/066_empties_deposits.sql'), 'utf8');

describe('migration 066 — remembered EMPTIES deposits', () => {
  it('runs twice as a no-op and refuses a negative deposit or a blank code', async () => {
    const client = await db.connect();
    try {
      await client.query('BEGIN');
      await client.query(MIGRATION);
      await client.query(MIGRATION);
      await client.query('SAVEPOINT negative');
      await assert.rejects(client.query(
        `INSERT INTO supplier_empties_deposits (code_key, code, deposit_per_case) VALUES ('Z1', 'Z1', -1)`
      ), /supplier_empties_deposits_values/);
      await client.query('ROLLBACK TO SAVEPOINT negative');
      await assert.rejects(client.query(
        `INSERT INTO supplier_empties_deposits (code_key, code, deposit_per_case) VALUES (' ', ' ', 1)`
      ), /supplier_empties_deposits_values/);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });
});

describe('remembered EMPTIES deposits — routes', () => {
  let server;
  let baseUrl;
  let authToken;
  let productId;
  const deliveryIds = [];
  const codes = new Set();
  const stamp = Date.now() % 1_000_000_000;
  let seq = 0;
  const deliveryNo = () => `8${stamp}${String(++seq).padStart(3, '0')}`;
  const code = (s) => { const c = `Z${stamp % 100000}${s}`; codes.add(c); return c; };

  before(async () => {
    const { rows: [admin] } = await db.query(
      `SELECT id, email, full_name, role FROM users WHERE email = 'alvin@leyblestore.com' LIMIT 1`
    );
    authToken = jwt.sign({ id: admin.id, email: admin.email, role: admin.role, full_name: admin.full_name }, process.env.JWT_SECRET);
    const { rows: [p] } = await db.query(
      `INSERT INTO products (name, category, unit, sku, base_wholesale_price, deposit_fee, current_stock, is_active)
       VALUES ('TEST_DEP_GLASS', 'Softdrinks', 'case', $1, 100, 0, 100, TRUE) RETURNING id`,
      [`TEST_DEP_GLASS_${stamp}`]
    );
    productId = p.id;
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
    await db.query('DELETE FROM supplier_empties_deposits WHERE code_key = ANY($1::text[])', [[...codes]]);
    await db.query('DELETE FROM supplier_empty_sizes WHERE name_key = ANY($1::text[])', [[...codes].map((c) => c.toLowerCase())]);
    await db.query('DELETE FROM inventory_audit_logs WHERE product_id = $1', [productId]);
    if (deliveryIds.length) {
      const { rows } = await db.query('SELECT DISTINCT truckload_id FROM supplier_deliveries WHERE id = ANY($1::int[])', [deliveryIds]);
      const truckloadIds = rows.map((r) => r.truckload_id);
      await db.query("DELETE FROM activity_logs WHERE entity_type = 'delivery' AND entity_id = ANY($1::int[])", [deliveryIds]);
      await db.query('DELETE FROM supplier_deliveries WHERE id = ANY($1::int[])', [deliveryIds]);
      await db.query("DELETE FROM activity_logs WHERE entity_type = 'truckload' AND entity_id = ANY($1::int[])", [truckloadIds]);
      await db.query('DELETE FROM supplier_truckload_keys WHERE truckload_id = ANY($1::int[])', [truckloadIds]);
      await db.query('DELETE FROM supplier_truckloads WHERE id = ANY($1::int[])', [truckloadIds]);
    }
    await db.query('DELETE FROM supplier_article_matches WHERE product_id = $1', [productId]);
    await db.query('DELETE FROM products WHERE id = $1', [productId]);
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
  const remembered = async (c) => {
    const list = await (await call('/incoming/empties-deposits')).json();
    return list.find((d) => d.code_key === c.toUpperCase()) || null;
  };

  // 10 cases at 300.00, EMPTIES DEL 10 RET 0 NET 10 at the deposit given.
  const siv = (row, over = {}) => ({
    supplier_name: 'Coca-Cola',
    delivery_no: deliveryNo(),
    load_no: `DL${stamp}`,
    received_at: '2026-12-03',
    payment_terms_days: 7,
    containers_amount: (10 * Number(row.deposit_per_case)).toFixed(2),
    printed_total: (3000 + 10 * Number(row.deposit_per_case)).toFixed(2),
    items: [{ product_id: productId, article_no: `9${stamp}1`, cases: 10, unit_price: '300.00', discount_per_case: '0.00' }],
    empties: [{ description: '750 CASE FULL TEST', delivered: 10, returned: 0, net: 10, amount: (10 * Number(row.deposit_per_case)).toFixed(2), ...row }],
    ...over,
  });

  it('learns a code the first time an SIV is saved with its deposit', async () => {
    const c = code('A');
    assert.equal(await remembered(c), null);
    const { status, body } = await send('POST', '/incoming', siv({ code: ` ${c} `, deposit_per_case: '124.00' }));
    assert.equal(status, 201, JSON.stringify(body));
    const d = await remembered(c);
    assert.ok(d, 'remembered for every device');
    assert.equal(d.code, c, 'kept trimmed');
    assert.equal(Number(d.deposit_per_case), 124);
    assert.equal(d.description, '750 CASE FULL TEST');
  });

  it('an offered deposit never rewrites it; one read off the paper or corrected by a person does, and an SIV keeps its own', async () => {
    const c = code('B');
    const { body: first } = await send('POST', '/incoming', siv({ code: c, deposit_per_case: '124.00' }));
    // Another device typed a different deposit without saying it corrects the remembered one.
    await send('POST', '/incoming', siv({ code: c, deposit_per_case: '99.00' }));
    assert.equal(Number((await remembered(c)).deposit_per_case), 124, 'not rewritten');

    // The paper printed another deposit: the paper wins.
    const { body: read } = await send('POST', '/incoming', siv({ code: c, deposit_per_case: '130.00', deposit_source: 'paper' }));
    assert.equal(Number((await remembered(c)).deposit_per_case), 130);

    // A person corrected it on an SIV.
    await send('POST', '/incoming', siv({ code: c, deposit_per_case: '128.00', deposit_source: 'changed' }));
    assert.equal(Number((await remembered(c)).deposit_per_case), 128);

    // Each SIV keeps the deposit it was entered with.
    const a = await (await call(`/incoming/${first.id}`)).json();
    const b = await (await call(`/incoming/${read.id}`)).json();
    assert.equal(Number(a.empties[0].deposit_per_case), 124);
    assert.equal(Number(b.empties[0].deposit_per_case), 130);
    assert.equal(a.empties[0].deposit_source, undefined, 'where a deposit came from is not stored on the SIV');
  });

  it('correcting an SIV with a deposit read off its paper updates the remembered one; resending it as it was does not', async () => {
    const c = code('C');
    const { body: d } = await send('POST', '/incoming', siv({ code: c, deposit_per_case: '124.00' }));
    await send('POST', '/incoming', siv({ code: c, deposit_per_case: '126.00', deposit_source: 'changed' }));
    // Correcting the first SIV, its rows as they were: the remembered deposit stays.
    const same = siv({ code: c, deposit_per_case: '124.00' }, { delivery_no: d.delivery_no });
    const { status } = await send('PATCH', `/incoming/${d.id}`, same);
    assert.equal(status, 200);
    assert.equal(Number((await remembered(c)).deposit_per_case), 126);
    // Corrected by a person on that SIV: remembered.
    await send('PATCH', `/incoming/${d.id}`, siv({ code: c, deposit_per_case: '125.00', deposit_source: 'changed' }, { delivery_no: d.delivery_no }));
    assert.equal(Number((await remembered(c)).deposit_per_case), 125);
  });

  it('a row with no code or no deposit is not remembered, and an unknown source counts as offered', async () => {
    const c = code('D');
    await send('POST', '/incoming', siv({ code: '', deposit_per_case: '124.00' }));
    await send('POST', '/incoming', siv({ code: c, deposit_per_case: '', amount: null }, { containers_amount: '0.00', printed_total: '3000.00' }));
    assert.equal(await remembered(c), null);
    await send('POST', '/incoming', siv({ code: c, deposit_per_case: '124.00' }));
    await send('POST', '/incoming', siv({ code: c, deposit_per_case: '150.00', deposit_source: 'anything' }));
    assert.equal(Number((await remembered(c)).deposit_per_case), 124);
  });
  it('a negative EMPTIES deposit is refused with a 400 on entry and on a correction; nothing is entered', async () => {
    const c = code('N');
    const bad = siv({ code: c, deposit_per_case: '-124.00' });
    const posted = await send('POST', '/incoming', bad);
    assert.equal(posted.status, 400, JSON.stringify(posted.body));
    assert.match(posted.body.error, /Empties line 1: the deposit cannot be negative/);
    const { rows } = await db.query('SELECT id FROM supplier_deliveries WHERE delivery_no = $1', [bad.delivery_no]);
    assert.equal(rows.length, 0, 'the SIV never entered');
    assert.equal(await remembered(c), null);

    const { body: d } = await send('POST', '/incoming', siv({ code: c, deposit_per_case: '124.00' }));
    const patched = await send('PATCH', `/incoming/${d.id}`,
      siv({ code: c, deposit_per_case: '-124.00', deposit_source: 'changed' }, { delivery_no: d.delivery_no }));
    assert.equal(patched.status, 400, JSON.stringify(patched.body));
    assert.equal(Number((await remembered(c)).deposit_per_case), 124, 'the remembered one is untouched');
  });

  describe('round trips', () => {
    // Every statement the routes send through a pooled client, as orders-edit-batching
    // counts them.
    const realConnect = db.connect;
    let recorded = null;
    before(() => {
      db.connect = async (...args) => {
        const client = await realConnect.apply(db, args);
        if (!client.__counted) {
          const realQuery = client.query;
          client.query = (...q) => {
            if (recorded) recorded.push(typeof q[0] === 'string' ? q[0] : q[0]?.text || '');
            return realQuery.apply(client, q);
          };
          client.__counted = true;
        }
        return client;
      };
    });
    after(() => { db.connect = realConnect; });
    const touching = (seen, table) => seen.filter((t) => new RegExp(`INSERT INTO ${table}\\b`).test(t)).length;

    const many = () => {
      const cs = ['P', 'Q', 'R'].map(code);
      return siv({ code: cs[0], deposit_per_case: '124.00' }, {
        containers_amount: '0.00', printed_total: '3000.00',
        empties: cs.map((c, i) => ({ code: c, description: `TEST ${i}`, delivered: 1, returned: 1, net: 0, deposit_per_case: `${120 + i}.00`, amount: '0.00' })),
        returned_empties: cs.map((c, i) => ({ size_name: c, cases: 1 + i, deposit_per_case: `${80 + i}.00` })),
      });
    };

    it('an SIV with three codes and three sizes remembers them in one statement per table', async () => {
      const body = many();
      recorded = [];
      const { status, body: d } = await send('POST', '/incoming', body);
      const seen = recorded;
      recorded = null;
      assert.equal(status, 201, JSON.stringify(d));
      assert.equal(touching(seen, 'supplier_empties_deposits'), 1, seen.join('\n---\n'));
      assert.equal(touching(seen, 'supplier_empty_sizes'), 1);
      for (const e of body.empties) assert.ok(await remembered(e.code), `${e.code} remembered`);
      const sizes = await (await call('/incoming/empty-sizes')).json();
      for (const r of body.returned_empties) {
        assert.ok(sizes.some((x) => x.name_key === r.size_name.toLowerCase()), `${r.size_name} remembered`);
      }
    });

    it('a correction that leaves the EMPTIES and what went back as they were sends neither', async () => {
      const body = many();
      const { body: d } = await send('POST', '/incoming', body);
      recorded = [];
      const { status } = await send('PATCH', `/incoming/${d.id}`, { ...body, notes: 'a header fix' });
      const seen = recorded;
      recorded = null;
      assert.equal(status, 200);
      assert.equal(touching(seen, 'supplier_empties_deposits'), 0, seen.join('\n---\n'));
      assert.equal(touching(seen, 'supplier_empty_sizes'), 0);
    });
  });
});
