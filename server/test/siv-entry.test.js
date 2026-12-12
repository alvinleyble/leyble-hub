// SIV entry (migration 053): one Incoming entry per Coca-Cola sales invoice.
//
// Every number here is invented. Nothing comes from a real paper.
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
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
const serverTotals = require('../src/lib/sivTotals');

// ── The worked-out Total — pure, both mirrors ─────────────────────────────────

const TOTAL_CASES = [
  // The spec's own example: Products 10,000.00, Discount 500.00, Containers 2,000.00.
  {
    name: 'spec example',
    input: {
      lines: [{ cases: 100, unit_price: '100.00', discount_per_case: '5.00' }],
      containers_amount: '2000.00',
    },
    plain: 1150000, withDeduction: 1141518, deduction: 8482,
  },
  // Discount typed the way the paper prints it (negative) gives the same result.
  {
    name: 'negative discount as printed',
    input: {
      lines: [{ cases: 100, unit_price: '100', discount_per_case: '-5' }],
      containers_amount: '2,000.00',
    },
    plain: 1150000, withDeduction: 1141518, deduction: 8482,
  },
  // Rounding half UP: a net whose 1% part lands exactly on half a centavo —
  // 168 centavos / 112 = 1.5 → 2.
  {
    name: 'exact half rounds up',
    input: { lines: [{ cases: 1, unit_price: '1.68', discount_per_case: '0' }] },
    plain: 168, withDeduction: 166, deduction: 2,
  },
  // Just under a half rounds down: 167 / 112 = 1.49 → 1.
  {
    name: 'below half rounds down',
    input: { lines: [{ cases: 1, unit_price: '1.67' }] },
    plain: 167, withDeduction: 166, deduction: 1,
  },
  // Free goods: a 0.00 line adds nothing to the money.
  {
    name: 'free goods line',
    input: {
      lines: [
        { cases: 3, unit_price: '250.00', discount_per_case: '10.00' },
        { cases: 2, unit_price: '0.00' },
      ],
    },
    plain: 72000, withDeduction: 71357, deduction: 643,
  },
];

async function clientTotals() {
  const file = path.join(__dirname, '../../client/src/utils/sivTotals.js');
  return import(pathToFileURL(file).href);
}

describe('SIV Total — the two rules, exact centavos', () => {
  for (const c of TOTAL_CASES) {
    it(`${c.name}: server and client mirror agree`, async () => {
      const client = await clientTotals();
      for (const impl of [serverTotals, client]) {
        const t = impl.computeSivTotals(c.input);
        assert.equal(t.plain, c.plain, 'plain');
        assert.equal(t.withDeduction, c.withDeduction, 'with the 1% part');
        assert.equal(t.deduction, c.deduction, 'the 1% part');
      }
    });
  }

  it('records which rule the printed Total matched', async () => {
    const client = await clientTotals();
    for (const impl of [serverTotals, client]) {
      const base = TOTAL_CASES[0].input;
      assert.equal(impl.computeSivTotals({ ...base, printed_total: '11,500.00' }).rule, 'plain');
      assert.equal(impl.computeSivTotals({ ...base, printed_total: '11415.18' }).rule, 'one_percent');
      assert.equal(impl.computeSivTotals(base).rule, null, 'nothing typed, nothing matched');
    }
  });

  it('a mismatch has no rule and reports the difference from the closer result', async () => {
    const client = await clientTotals();
    for (const impl of [serverTotals, client]) {
      const t = impl.computeSivTotals({ ...TOTAL_CASES[0].input, printed_total: '11415.00' });
      assert.equal(t.rule, null);
      assert.equal(t.difference, -18, 'printed is 0.18 below the 1% result');
      const far = impl.computeSivTotals({ ...TOTAL_CASES[0].input, printed_total: '11600' });
      assert.equal(far.difference, 10000, 'printed is 100.00 above the plain result');
    }
  });

  it('BO and Cancelled cases do not change the Total', () => {
    const plain = serverTotals.computeSivTotals({ lines: [{ cases: 10, unit_price: '50' }] });
    const held = serverTotals.computeSivTotals({
      lines: [{ cases: 10, unit_price: '50', bo_cases: 3, cancelled_cases: 2 }],
    });
    assert.equal(held.plain, plain.plain);
  });

  it('never goes through floats: 0.1 + 0.2 style sums stay exact', () => {
    const t = serverTotals.computeSivTotals({
      lines: Array.from({ length: 30 }, () => ({ cases: 1, unit_price: '0.10' })),
    });
    assert.equal(t.products, 300);
    assert.throws(() => serverTotals.toCentavos('1.005'), /Not a peso amount/);
  });

  it('paper numbers compare ignoring leading zeros', async () => {
    const client = await clientTotals();
    for (const impl of [serverTotals, client]) {
      assert.equal(impl.paperNumberKey('000123'), impl.paperNumberKey('123'));
      assert.equal(impl.paperNumberKey(' 00a7 '), 'A7');
      assert.equal(impl.paperNumberKey('   '), null);
    }
  });
});

// ── The route, against a real database ───────────────────────────────────────

describe('SIV entry — POST/PATCH/DELETE /incoming', () => {
  let server;
  let baseUrl;
  let authToken;
  const productIds = [];
  const deliveryIds = [];
  const stamp = Date.now() % 1_000_000_000;
  let seq = 0;
  const deliveryNo = () => `9${stamp}${String(++seq).padStart(3, '0')}`;
  const articleNo = () => `77${stamp}${String(++seq).padStart(3, '0')}`;

  before(async () => {
    const { rows: [admin] } = await db.query(
      `SELECT id, email, full_name, role FROM users WHERE email = 'alvin@leyblestore.com' LIMIT 1`
    );
    authToken = jwt.sign(
      { id: admin.id, email: admin.email, role: admin.role, full_name: admin.full_name },
      process.env.JWT_SECRET
    );
    for (const name of ['TEST_SIV_A', 'TEST_SIV_B']) {
      const { rows: [p] } = await db.query(
        `INSERT INTO products (name, category, unit, sku, base_wholesale_price, deposit_fee, current_stock, is_active)
         VALUES ($1, 'Softdrinks', 'case', $2, 100, 0, 50, TRUE) RETURNING id`,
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
    await db.query('DELETE FROM supplier_article_matches WHERE product_id = ANY($1::int[])', [productIds]);
    await db.query('DELETE FROM inventory_audit_logs WHERE product_id = ANY($1::int[])', [productIds]);
    if (deliveryIds.length) {
      await db.query("DELETE FROM activity_logs WHERE entity_type = 'delivery' AND entity_id = ANY($1::int[])", [deliveryIds]);
      await db.query('DELETE FROM supplier_deliveries WHERE id = ANY($1::int[])', [deliveryIds]);
    }
    await db.query('DELETE FROM supplier_delivery_items WHERE product_id = ANY($1::int[])', [productIds]);
    await db.query('DELETE FROM products WHERE id = ANY($1::int[])', [productIds]);
  });

  function call(p, options = {}) {
    return fetch(`${baseUrl}${p}`, {
      ...options,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${authToken}`,
        ...(options.headers || {}),
      },
    });
  }
  const post = async (body) => {
    const res = await call('/incoming', { method: 'POST', body: JSON.stringify(body) });
    const json = res.status === 204 ? null : await res.json();
    if (json?.id && !deliveryIds.includes(json.id)) deliveryIds.push(json.id);
    return { status: res.status, body: json };
  };
  const stock = async (id) => {
    const { rows: [p] } = await db.query('SELECT current_stock FROM products WHERE id = $1', [id]);
    return Number(p.current_stock);
  };

  const siv = (over = {}) => ({
    supplier_name: 'Coca-Cola',
    delivery_no: deliveryNo(),
    order_no: 'ORD-TEST-1',
    load_no: `LD${stamp}`,
    invoice_date: '2026-12-08',
    received_at: '2026-12-09',
    payment_terms_days: 7,
    containers_amount: '2000.00',
    printed_total: '11415.18',
    items: [
      { product_id: productIds[0], article_no: articleNo(), description: 'Test drink 1L x12',
        cases: 100, unit_price: '100.00', discount_per_case: '-5.00', match_source: 'asked' },
    ],
    ...over,
  });

  it('enters an SIV: stores the paper, works out the Total, adds stock', async () => {
    const before = await stock(productIds[0]);
    const body = siv();
    const { status, body: d } = await post(body);
    assert.equal(status, 201, JSON.stringify(d));
    assert.equal(d.delivery_no, body.delivery_no);
    assert.equal(d.invoice_date, '2026-12-08');
    assert.equal(d.payment_terms_days, 7);
    assert.equal(Number(d.products_amount), 10000);
    assert.equal(Number(d.discount_amount), 500);
    assert.equal(Number(d.total_plain), 11500);
    assert.equal(Number(d.total_with_deduction), 11415.18);
    assert.equal(d.total_rule, 'one_percent');
    assert.equal(d.items[0].cases, 100);
    assert.equal(Number(d.items[0].discount_per_case), 5, 'stored as the positive amount');
    assert.equal(await stock(productIds[0]), before + 100);
    assert.ok(d.history.some((h) => h.kind === 'change' && h.action === 'created'));
    assert.ok(d.history.some((h) => h.kind === 'stock' && Number(h.delta) === 100));
  });

  it('a printed Total that matches neither rule is saved anyway, with no rule', async () => {
    const { status, body: d } = await post(siv({ printed_total: '11000.00' }));
    assert.equal(status, 201);
    assert.equal(d.total_rule, null);
    assert.equal(Number(d.printed_total), 11000);
  });

  it('the plain rule (older papers) is recognised too', async () => {
    const { body: d } = await post(siv({ printed_total: '11,500.00' }));
    assert.equal(d.total_rule, 'plain');
  });

  it('a free-goods line at 0.00 adds stock and nothing to the money', async () => {
    const before = await stock(productIds[1]);
    const { status, body: d } = await post(siv({
      printed_total: null,
      containers_amount: undefined,
      items: [
        { product_id: productIds[0], article_no: articleNo(), cases: 4, unit_price: '200.00' },
        { product_id: productIds[1], article_no: articleNo(), cases: 2, unit_price: '0.00' },
      ],
    }));
    assert.equal(status, 201, JSON.stringify(d));
    assert.equal(Number(d.products_amount), 800);
    assert.equal(Number(d.containers_amount), 0, 'Containers defaults to 0.00');
    assert.equal(Number(d.items[1].unit_cost), 0);
    assert.equal(await stock(productIds[1]), before + 2);
  });

  it('BO and Cancelled cases stay out of stock; a Cancelled case needs no reason', async () => {
    const before = await stock(productIds[1]);
    // The app no longer asks why: a Cancelled case is taken off exactly like a BO case.
    const noReason = await post(siv({
      items: [{ product_id: productIds[1], cases: 10, unit_price: '50', cancelled_cases: 1 }],
    }));
    assert.equal(noReason.status, 201, JSON.stringify(noReason.body));
    assert.equal(Number(noReason.body.items[0].quantity_received), 9);
    assert.equal(noReason.body.items[0].cancel_reason, null);
    assert.equal(await stock(productIds[1]), before + 9);
    const unknown = await post(siv({
      items: [{ product_id: productIds[1], cases: 10, unit_price: '50', cancelled_cases: 1, cancel_reason: 'nonsense' }],
    }));
    assert.equal(unknown.status, 400, 'a reason an older app sends must still be one it knows');

    const tooMany = await post(siv({
      items: [{ product_id: productIds[1], cases: 3, unit_price: '50', bo_cases: 2, cancelled_cases: 2, cancel_reason: 'sotex' }],
    }));
    assert.equal(tooMany.status, 400);
    assert.match(tooMany.body.error, /BO plus Cancelled/);

    const half = await post(siv({ items: [{ product_id: productIds[1], cases: 2.5, unit_price: '50' }] }));
    assert.equal(half.status, 400, 'whole cases only');

    const { status, body: d } = await post(siv({
      items: [{ product_id: productIds[1], cases: 10, unit_price: '50',
                bo_cases: 2, cancelled_cases: 3, cancel_reason: 'sotex' }],
    }));
    assert.equal(status, 201, JSON.stringify(d));
    assert.equal(Number(d.items[0].quantity_received), 5);
    assert.equal(d.items[0].cancel_reason, 'sotex', 'an older app\'s reason is still kept');
    assert.equal(await stock(productIds[1]), before + 14);

    // All of it held back: nothing goes in, and that is still a valid line.
    const allBo = await post(siv({ items: [{ product_id: productIds[1], cases: 4, unit_price: '50', bo_cases: 4 }] }));
    assert.equal(allBo.status, 201);
    assert.equal(await stock(productIds[1]), before + 14);
  });

  it('a correction moves stock by the difference and is kept in history; void takes it back', async () => {
    const before = await stock(productIds[0]);
    const body = siv({ items: [{ product_id: productIds[0], cases: 10, unit_price: '100' }] });
    const { body: d } = await post(body);
    assert.equal(await stock(productIds[0]), before + 10);

    const res = await call(`/incoming/${d.id}`, {
      method: 'PATCH',
      body: JSON.stringify({
        ...body,
        printed_total: '999.00',
        items: [{ product_id: productIds[0], cases: 10, unit_price: '100', bo_cases: 4 }],
      }),
    });
    const corrected = await res.json();
    assert.equal(res.status, 200, JSON.stringify(corrected));
    assert.equal(await stock(productIds[0]), before + 6);
    const change = corrected.history.find((h) => h.kind === 'change' && h.action === 'edited');
    assert.ok(change, 'the correction is in the history');
    assert.match(change.summary, /BO 4/);
    assert.match(change.summary, /Printed Total/);
    assert.ok(corrected.history.some((h) => h.kind === 'stock' && h.action === 'delivery_edit' && Number(h.delta) === -4));

    const del = await call(`/incoming/${d.id}`, { method: 'DELETE' });
    assert.equal(del.status, 204);
    assert.equal(await stock(productIds[0]), before);
    const { body: voided } = { body: await (await call(`/incoming/${d.id}`)).json() };
    assert.ok(voided.voided_at);
    assert.ok(voided.history.some((h) => h.action === 'voided'));
  });

  it('an article number matched once is remembered, reused, and only changed on purpose', async () => {
    const art = articleNo();
    await post(siv({ items: [{ product_id: productIds[0], article_no: art, cases: 1, unit_price: '1', match_source: 'asked' }] }));

    let matches = await (await call('/incoming/article-matches')).json();
    let m = matches.find((x) => x.article_key === serverTotals.paperNumberKey(art));
    assert.equal(m.product_id, productIds[0]);

    // Another device asked the same question blind and answered differently: the
    // first stored answer stands.
    await post(siv({ items: [{ product_id: productIds[1], article_no: `00${art}`, cases: 1, unit_price: '1', match_source: 'asked' }] }));
    matches = await (await call('/incoming/article-matches')).json();
    m = matches.find((x) => x.article_key === serverTotals.paperNumberKey(art));
    assert.equal(m.product_id, productIds[0], 'leading zeros are the same article; first answer stands');

    // Changed later, deliberately.
    const put = await call(`/incoming/article-matches/${art}`, {
      method: 'PUT', body: JSON.stringify({ product_id: productIds[1] }),
    });
    assert.equal(put.status, 200);
    matches = await (await call('/incoming/article-matches')).json();
    m = matches.find((x) => x.article_key === serverTotals.paperNumberKey(art));
    assert.equal(m.product_id, productIds[1]);
  });

  it('the same Delivery No can never be two live SIVs, ignoring leading zeros', async () => {
    const no = deliveryNo();
    const first = await post(siv({ delivery_no: no }));
    assert.equal(first.status, 201);

    const before = await stock(productIds[0]);
    const again = await post(siv({ delivery_no: `000${no}` }));
    assert.equal(again.status, 409);
    assert.equal(again.body.code, 'duplicate_delivery_no');
    assert.equal(again.body.existing.id, first.body.id);
    assert.equal(await stock(productIds[0]), before, 'the refused copy added nothing');

    // Correcting another SIV onto that number is refused the same way.
    const other = await post(siv());
    const patch = await call(`/incoming/${other.body.id}`, {
      method: 'PATCH', body: JSON.stringify({ delivery_no: no }),
    });
    assert.equal(patch.status, 409);

    // Voiding releases the number, so a wrong entry can be voided and entered again.
    await call(`/incoming/${first.body.id}`, { method: 'DELETE' });
    const reentered = await post(siv({ delivery_no: no }));
    assert.equal(reentered.status, 201);
  });

  it('two devices entering one paper blind: the second to sync is refused, stock goes up once', async () => {
    const no = deliveryNo();
    const before = await stock(productIds[0]);
    const a = await post(siv({ delivery_no: no, request_key: `siv-dev-a-${stamp}`, delivery_ref: `1A-DEL-${String(50000 + (stamp % 40000)).padStart(5, '0')}` }));
    const b = await post(siv({ delivery_no: no, request_key: `siv-dev-b-${stamp}`, delivery_ref: `2A-DEL-${String(50000 + (stamp % 40000)).padStart(5, '0')}` }));
    assert.equal(a.status, 201);
    assert.equal(b.status, 409, 'a 4xx parks the record in Needs attention, never into stock');
    assert.equal(await stock(productIds[0]), before + 100);
  });

  it('an offline entry resent by the outbox syncs once — never double stock', async () => {
    const before = await stock(productIds[0]);
    const body = siv({ request_key: `siv-resend-${stamp}`, delivery_ref: `3A-DEL-${String(10000 + (stamp % 40000)).padStart(5, '0')}` });
    const first = await post(body);
    const resend = await post(body);
    assert.equal(first.status, 201);
    assert.equal(resend.status, 200, 'the resend is answered with the stored SIV, not refused as a duplicate');
    assert.equal(resend.body.id, first.body.id);
    assert.equal(await stock(productIds[0]), before + 100);
  });

  it('the EMPTIES block is saved as typed and moves nothing', async () => {
    const before = [await stock(productIds[0]), await stock(productIds[1])];
    const { status, body: d } = await post(siv({
      items: [{ product_id: productIds[0], cases: 1, unit_price: '0' }],
      empties: [
        { code: 'E1', description: 'Test shell 1L', delivered: 20, returned: 5, net: 15, deposit_per_case: '100.00', amount: '1500.00' },
        { code: '', description: '' },
      ],
      containers_amount: '1500.00',
    }));
    assert.equal(status, 201, JSON.stringify(d));
    assert.equal(d.empties.length, 1, 'a blank row is dropped');
    assert.equal(d.empties[0].net, 15);
    assert.equal(Number(d.containers_amount), 1500);
    assert.equal(await stock(productIds[0]), before[0] + 1);
    assert.equal(await stock(productIds[1]), before[1]);
  });

  it("an older build's full SIV body is still accepted: supplier, notes, Ord.No, date, Empties block, a cancel reason", async () => {
    const before = await stock(productIds[1]);
    const { status, body: d } = await post(siv({
      supplier_name: 'Coca-Cola', notes: 'TEST older build note', order_no: 'ORD-OLD-1', invoice_date: '2026-12-07',
      items: [{ product_id: productIds[1], article_no: articleNo(), description: 'Test drink 8oz x24',
                cases: 6, unit_price: '100.00', bo_cases: 1, cancelled_cases: 1, cancel_reason: 'wrong_item' }],
      empties: [{ code: 'E8', description: 'Test shell 8oz', delivered: 6, returned: 0, net: 6, deposit_per_case: '50.00', amount: '300.00' }],
      containers_amount: '300.00', printed_total: '900.00',
    }));
    assert.equal(status, 201, JSON.stringify(d));
    assert.equal(d.notes, 'TEST older build note');
    assert.equal(d.order_no, 'ORD-OLD-1');
    assert.equal(d.supplier_name, 'Coca-Cola');
    assert.equal(d.empties.length, 1);
    assert.equal(d.items[0].cancel_reason, 'wrong_item');
    assert.equal(await stock(productIds[1]), before + 4);
  });

  it('a pre-SIV body (an un-updated tablet) still works exactly as before', async () => {
    const before = await stock(productIds[1]);
    const { status, body: d } = await post({
      supplier_name: 'TEST other supplier', received_at: '2026-12-01',
      items: [{ product_id: productIds[1], quantity_received: 2.5, unit_cost: 90 }],
    });
    assert.equal(status, 201);
    assert.equal(d.delivery_no, null);
    assert.equal(await stock(productIds[1]), before + 2.5);
    const del = await call(`/incoming/${d.id}`, { method: 'DELETE' });
    assert.equal(del.status, 204);
    assert.equal(await stock(productIds[1]), before);
  });

  it('SIVs of one truck share a Load No key, leading zeros ignored', async () => {
    const load = `00${stamp}77`;
    const a = await post(siv({ load_no: load }));
    const b = await post(siv({ load_no: `${stamp}77` }));
    assert.equal(a.body.load_no_key, b.body.load_no_key);
    const list = await (await call(`/incoming?q=${encodeURIComponent(`${stamp}77`)}`)).json();
    assert.ok(list.some((r) => r.id === a.body.id) && list.some((r) => r.id === b.body.id));
  });
});
