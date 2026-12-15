// The one-off copy of the staging entries to production (server/scripts/copy-staging-
// entries.js): products matched by SKU and people by email, never by id; a missing SKU
// stops the write; an SIV the target already has is skipped and never replaced; the copy
// changes no stock and writes no stock history; the photos arrive in the target's
// database; a second run copies nothing; the list it writes removes it all again.
//
// The source is a second database made for this file (<test db>_copy_src, migrated, then
// dropped); the target is the test database itself. Every number, SKU, email and photo
// here is invented.
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { Client } = require('pg');

process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgresql://localhost/leyble_hub';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret-key-32-chars-minimum!!';

const copy = require('../scripts/copy-staging-entries');

const targetUrl = process.env.DATABASE_URL;
const sourceUrl = (() => {
  const u = new URL(targetUrl);
  u.pathname = `${u.pathname.replace(/^\//, '')}_copy_src`;
  return u.toString();
})();
const sourceDbName = decodeURIComponent(new URL(sourceUrl).pathname.slice(1));

const tag = `${Date.now() % 1000000}${crypto.randomInt(100, 999)}`;
const sku = (s) => `CPY-${tag}-${s}`;
const email = (who) => `copy-${tag}-${who}@example.test`;
const dn = (n) => `9${tag}${String(n).padStart(2, '0')}`; // a Delivery No
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const photoBytes = (n) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.from(`copy-test-${tag}-${n}`)]);

async function connected(url) {
  const c = new Client({ connectionString: url });
  await c.connect();
  return c;
}

describe('copying the Incoming Supplies entries to another database', () => {
  let admin; // on the target's server, for CREATE/DROP DATABASE
  let src; // fixtures on the source
  let tgt; // the target, for checks
  let skipReason = null;
  const src_ = {}; // source ids
  const tgt_ = {}; // target ids made by the fixtures
  const lists = [];

  // Two fresh clients per run, the way the command line opens them.
  async function run(opts = {}) {
    const source = await copy.connect(sourceUrl);
    const target = await copy.connect(targetUrl);
    try {
      return await copy.runCopy({ source, target, ...opts });
    } finally {
      await source.end();
      await target.end();
    }
  }

  before(async () => {
    admin = await connected(targetUrl);
    try {
      await admin.query(`DROP DATABASE IF EXISTS "${sourceDbName}"`);
      await admin.query(`CREATE DATABASE "${sourceDbName}"`);
    } catch (err) {
      skipReason = `cannot make a second database here (${err.code})`;
      return;
    }
    execFileSync(process.execPath, [path.join(__dirname, '..', 'db', 'migrate.js')], {
      env: { ...process.env, DATABASE_URL: sourceUrl }, stdio: 'ignore',
    });
    src = await connected(sourceUrl);
    tgt = await connected(targetUrl);

    // People: A is on both sides (different ids), B only on the source.
    const user = async (c, who) => (await c.query(
      `INSERT INTO users (email, password_hash, full_name, role) VALUES ($1, 'x', $2, 'admin') RETURNING id`,
      [email(who), `Copy ${who}`])).rows[0].id;
    await src.query("SELECT setval('users_id_seq', 5000)");
    src_.userA = await user(src, 'a');
    src_.userB = await user(src, 'b');
    tgt_.userA = await user(tgt, 'a');

    // Products: same SKUs, different ids; GONE is only on the source.
    const product = async (c, s, stock) => (await c.query(
      `INSERT INTO products (name, unit, sku, current_stock) VALUES ($1, 'case', $2, $3) RETURNING id`,
      [`Copy test ${s}`, sku(s), stock])).rows[0].id;
    await src.query("SELECT setval('products_id_seq', 7000)");
    src_.coke = await product(src, 'COKE', 0);
    src_.sprite = await product(src, 'SPRITE', 0);
    src_.gone = await product(src, 'GONE', 0);
    tgt_.coke = await product(tgt, 'COKE', 500);
    tgt_.sprite = await product(tgt, 'SPRITE', 500);
    assert.notEqual(src_.coke, tgt_.coke, 'the two sides give the same SKU different ids');

    // Truckload 1: SIVs 1 and 2, a load manifest with its photo, and SIV 1's photo with a
    // reading. Confirmed Complete (its signature names the source's SIV ids).
    const truckload = async (status = 'incomplete') => (await src.query(
      `INSERT INTO supplier_truckloads (received_at, number_key, status, created_by, day_source)
       VALUES ('2026-12-12T00:00:00+08:00', $1, $2, $3, 'person') RETURNING id`,
      [`L${tag}`, status, src_.userA])).rows[0].id;
    src_.t1 = await truckload();
    await src.query('INSERT INTO supplier_truckload_keys (client_key, truckload_id) VALUES ($1, $2)', [`tk-${tag}-1`, src_.t1]);
    const siv = async (truckloadId, n, by) => (await src.query(
      `INSERT INTO supplier_deliveries (supplier_name, received_at, truckload_id, delivery_no, load_no, created_by,
              payment_terms_days, printed_total, request_key, receipt_station, receipt_device, receipt_sequence, reported_at, reported_by)
       VALUES ('Coca-Cola', '2026-12-12T00:00:00+08:00', $1, $2, $3, $4, 7, 1000.00, $5, 1, 'A', $6, '2026-12-14T03:00:00Z', $4)
       RETURNING id`,
      [truckloadId, dn(n), `L${tag}`, by, `rk-${tag}-${n}`, 40000 + n])).rows[0].id;
    src_.siv1 = await siv(src_.t1, 1, src_.userA);
    src_.siv2 = await siv(src_.t1, 2, src_.userB);
    const line = (d, p, art, cases, bo = 0) => src.query(
      `INSERT INTO supplier_delivery_items (delivery_id, product_id, article_no, cases, bo_cases, quantity_received, unit_cost)
       VALUES ($1, $2, $3, $4::int, $5::int, $4::int - $5::int, 280.00)`, [d, p, art, cases, bo]);
    await line(src_.siv1, src_.coke, '101650', 40, 1);
    await line(src_.siv1, src_.sprite, '104237', 20);
    await line(src_.siv2, src_.sprite, '104237', 10);
    await src.query(
      `INSERT INTO supplier_delivery_empties (delivery_id, code, delivered, returned, net, deposit_per_case, amount)
       VALUES ($1, '304', 40, 40, 0, 90.00, 0)`, [src_.siv1]);
    await src.query(
      `INSERT INTO supplier_delivery_returned_empties (delivery_id, size_name, cases, deposit_per_case)
       VALUES ($1, '8z', 12, 90.00)`, [src_.siv1]);
    await src.query(
      `INSERT INTO supplier_load_manifests (truckload_id, shipment_no, printed_total_cases, request_key, created_by)
       VALUES ($1, $2, 70, $3, $4)`, [src_.t1, `L${tag}`, `mk-${tag}`, src_.userA]);
    await src.query(
      `INSERT INTO supplier_load_manifest_lines (manifest_id, article_no, cases)
       SELECT id, '101650', 40 FROM supplier_load_manifests WHERE request_key = $1`, [`mk-${tag}`]);
    const photo = async (n, kind, { deliveryId = null, truckloadId = null } = {}) => {
      const b = photoBytes(n);
      const { rows: [p] } = await src.query(
        `INSERT INTO paper_photos (sha256, mime_type, size_bytes, kind, delivery_id, truckload_id, created_by, device_reading)
         VALUES ($1, 'image/jpeg', $2, $3, $4, $5, $6, $7) RETURNING id`,
        [sha(b), b.length, kind, deliveryId, truckloadId, src_.userA, kind === 'manifest' ? '{"lines":[]}' : null]);
      await src.query('INSERT INTO paper_photo_bytes (photo_id, bytes) VALUES ($1, $2)', [p.id, b]);
      return p.id;
    };
    src_.photoSiv1 = await photo(1, 'siv', { deliveryId: src_.siv1 });
    src_.photoManifest = await photo(2, 'manifest', { truckloadId: src_.t1 });
    await src.query(
      `INSERT INTO second_reader_calls (photo_id, reader, model, outcome, input_tokens, output_tokens, cost_usd, reading, created_by)
       VALUES ($1, 'claude', 'm', 'read', 1000, 200, 0.030000, '{"delivery_no":"x"}', $2)`, [src_.photoSiv1, src_.userB]);
    // Complete, with the signature the app stores at confirmation.
    const { truckloadCheck } = require('../src/lib/truckloads');
    const { signature } = await truckloadCheck(src, src_.t1);
    await src.query(
      "UPDATE supplier_truckloads SET status = 'complete', confirmed_at = NOW(), confirmed_by = $2, confirmed_signature = $3 WHERE id = $1",
      [src_.t1, src_.userA, signature]);

    // Truckload 2: SIV 3, whose Delivery No the target already has (entered there itself),
    // and SIV 4, which is not on the target yet.
    src_.t2 = await truckload();
    await src.query('INSERT INTO supplier_truckload_keys (client_key, truckload_id) VALUES ($1, $2)', [`tk-${tag}-2`, src_.t2]);
    src_.siv3 = await siv(src_.t2, 3, src_.userA);
    src_.siv4 = await siv(src_.t2, 4, src_.userA);
    await line(src_.siv3, src_.coke, '101650', 5);
    await line(src_.siv4, src_.coke, '101650', 6);
    tgt_.t2 = (await tgt.query(
      `INSERT INTO supplier_truckloads (received_at, status, day_source) VALUES ('2026-12-12T00:00:00+08:00', 'incomplete', 'person') RETURNING id`)).rows[0].id;
    tgt_.siv3 = (await tgt.query(
      `INSERT INTO supplier_deliveries (supplier_name, received_at, truckload_id, delivery_no, printed_total)
       VALUES ('Coca-Cola', '2026-12-12T00:00:00+08:00', $1, $2, 777.00) RETURNING id`, [tgt_.t2, dn(3)])).rows[0].id;

    // A "To enter" set still open, with one photo not read yet.
    src_.set = (await src.query(
      `INSERT INTO paper_photo_sets (client_key, taken_at, created_by, holder_device, holder_by, held_at, photo_count)
       VALUES ($1, '2026-12-14T09:00:00Z', $2, 'staging-device', $2, NOW(), 1) RETURNING id`, [`set-${tag}`, src_.userA])).rows[0].id;
    src_.photoPage = await photo(3, 'page');
    await src.query('INSERT INTO paper_photo_set_pages (set_id, photo_id, page_order) VALUES ($1, $2, 0)', [src_.set, src_.photoPage]);
  });

  after(async () => {
    if (tgt) {
      for (const l of lists) {
        const target = await copy.connect(targetUrl);
        try { await copy.runUndo({ target, list: { rows: l }, write: true }); } finally { await target.end(); }
      }
      await tgt.query('DELETE FROM supplier_deliveries WHERE id = $1', [tgt_.siv3]);
      await tgt.query('DELETE FROM supplier_truckloads WHERE id = $1', [tgt_.t2]);
      await tgt.query('DELETE FROM products WHERE sku LIKE $1', [`CPY-${tag}-%`]);
      await tgt.query('DELETE FROM users WHERE email LIKE $1', [`copy-${tag}-%`]);
      await tgt.end();
    }
    if (src) await src.end();
    if (admin) {
      await admin.query(`DROP DATABASE IF EXISTS "${sourceDbName}"`).catch(() => {});
      await admin.end();
    }
  });

  const targetSivs = async () => (await tgt.query(
    'SELECT * FROM supplier_deliveries WHERE delivery_no = ANY($1::text[]) ORDER BY delivery_no, id', [[1, 2, 3, 4].map(dn)])).rows;
  const stockOf = async () => (await tgt.query(
    'SELECT sku, current_stock::text AS s FROM products WHERE sku LIKE $1 ORDER BY sku', [`CPY-${tag}-%`])).rows;

  it('the two addresses: the same database is refused, however it is spelled', (t) => {
    if (skipReason) return t.skip(skipReason);
    assert.equal(copy.sameDatabaseAddress('postgresql://u:p@db.example:5432/app', 'postgres://u:other@DB.example/app'), true);
    assert.equal(copy.sameDatabaseAddress('postgresql://u@db.example/app', 'postgresql://u@db.example/app_copy'), false);
    assert.equal(copy.sameDatabaseAddress('postgresql://u@a.example/app', 'postgresql://u@b.example/app'), false);
    return undefined;
  });

  it('without --write: reports, and writes nothing on either side', async (t) => {
    if (skipReason) return t.skip(skipReason);
    // GONE is on no SIV line yet: everything matches.
    const out = await run({ write: false });
    assert.equal(out.added, null);
    assert.deepEqual(out.plan.blockers, []);
    assert.equal(out.plan.deliveries.filter((x) => x.src.delivery_no.startsWith(`9${tag}`)).length, 3, 'SIVs 1, 2 and 4');
    assert.deepEqual(out.plan.skipped.deliveries.map((s) => s.delivery_no).filter((d) => d.startsWith(`9${tag}`)), [dn(3)]);
    assert.ok(out.plan.missingPeople.has(email('b')), 'B is reported missing');
    assert.match(out.report, new RegExp(`copy-${tag}-b@example.test: .*supplier_deliveries.created_by`));
    assert.equal((await targetSivs()).length, 1, 'only the target\'s own SIV 3');
    return undefined;
  });

  it('a SKU the target does not have stops the write, and is named', async (t) => {
    if (skipReason) return t.skip(skipReason);
    const { rows: [l] } = await src.query(
      `INSERT INTO supplier_delivery_items (delivery_id, product_id, article_no, cases, quantity_received, unit_cost)
       VALUES ($1, $2, '999999', 3, 3, 100.00) RETURNING id`, [src_.siv2, src_.gone]);
    try {
      const out = await run({ write: true, photoReader: () => assert.fail('no photo is read for a refused copy') });
      assert.equal(out.added, null);
      assert.equal(out.plan.blockers.length, 1);
      assert.deepEqual([...out.plan.missingSkus.keys()], [sku('GONE')]);
      assert.match(out.report, new RegExp(`${sku('GONE')} \\(Copy test GONE\\): 1 SIV line`));
      assert.equal((await targetSivs()).length, 1, 'nothing written');
    } finally {
      await src.query('DELETE FROM supplier_delivery_items WHERE id = $1', [l.id]);
    }
    return undefined;
  });

  it('with --write: copies by SKU and email, skips the SIV the target has, and moves no stock', async (t) => {
    if (skipReason) return t.skip(skipReason);
    const stockBefore = await stockOf();
    const { rows: [h] } = await tgt.query('SELECT count(*)::int AS n FROM inventory_audit_logs');
    const target3Before = (await tgt.query('SELECT * FROM supplier_deliveries WHERE id = $1', [tgt_.siv3])).rows[0];
    const sourceBefore = await copy.counts(src);

    let listed = null;
    const out = await run({ write: true, onListReady: async (added, committed) => { if (committed) listed = added; } });
    lists.push(out.added);
    assert.deepEqual(listed, out.added, 'the list is handed over after the commit');

    // SIVs: 1, 2 and 4 copied; 3 left exactly as the target had it.
    const sivs = await targetSivs();
    assert.deepEqual(sivs.map((d) => d.delivery_no), [dn(1), dn(2), dn(3), dn(4)]);
    const by = Object.fromEntries(sivs.map((d) => [d.delivery_no, d]));
    assert.deepEqual(by[dn(3)], target3Before, 'the SIV the target already had is never replaced');
    assert.equal(by[dn(4)].truckload_id, tgt_.t2, 'SIV 4 joins the truckload that holds SIV 3');
    assert.equal(by[dn(1)].truckload_id, by[dn(2)].truckload_id);
    assert.notEqual(by[dn(1)].truckload_id, tgt_.t2);

    // People by email: A is the target's A; B is not on the target and is left empty.
    assert.equal(by[dn(1)].created_by, tgt_.userA);
    assert.equal(by[dn(1)].reported_by, tgt_.userA);
    assert.equal(by[dn(2)].created_by, null);
    assert.equal(by[dn(1)].reported_at.toISOString(), '2026-12-14T03:00:00.000Z', 'reported_at comes along');
    assert.equal(by[dn(1)].request_key, `rk-${tag}-1`);
    assert.equal(by[dn(1)].delivery_ref, null, 'the staging device reference is not copied');

    // Products by SKU, never by id.
    const { rows: items } = await tgt.query(
      `SELECT d.delivery_no, i.product_id, i.article_no, i.cases, i.bo_cases, i.quantity_received::int AS q
         FROM supplier_delivery_items i JOIN supplier_deliveries d ON d.id = i.delivery_id
        WHERE d.id = ANY($1::int[]) ORDER BY d.delivery_no, i.article_no`, [[by[dn(1)].id, by[dn(2)].id, by[dn(4)].id]]);
    assert.deepEqual(items.map((i) => [i.delivery_no, i.product_id, i.cases, i.bo_cases, i.q]), [
      [dn(1), tgt_.coke, 40, 1, 39],
      [dn(1), tgt_.sprite, 20, 0, 20],
      [dn(2), tgt_.sprite, 10, 0, 10],
      [dn(4), tgt_.coke, 6, 0, 6],
    ]);

    // Returns and the EMPTIES block.
    const { rows: [ret] } = await tgt.query('SELECT size_name, cases FROM supplier_delivery_returned_empties WHERE delivery_id = $1', [by[dn(1)].id]);
    assert.deepEqual(ret, { size_name: '8z', cases: 12 });
    const { rows: [emp] } = await tgt.query('SELECT code, delivered FROM supplier_delivery_empties WHERE delivery_id = $1', [by[dn(1)].id]);
    assert.deepEqual(emp, { code: '304', delivered: 40 });

    // No stock change, no stock history.
    assert.deepEqual(await stockOf(), stockBefore);
    assert.deepEqual(stockBefore.map((r) => r.s), ['500.00', '500.00']);
    const { rows: [h2] } = await tgt.query('SELECT count(*)::int AS n FROM inventory_audit_logs');
    assert.equal(h2.n, h.n);

    // The truckload: its manifest, its key, and a Complete signature over the new ids.
    const t1 = (await tgt.query('SELECT * FROM supplier_truckloads WHERE id = $1', [by[dn(1)].truckload_id])).rows[0];
    assert.equal(t1.status, 'complete');
    assert.equal(t1.confirmed_by, tgt_.userA);
    const { truckloadCheck } = require('../src/lib/truckloads');
    assert.equal(t1.confirmed_signature, (await truckloadCheck(tgt, t1.id)).signature);
    assert.match(t1.confirmed_signature, new RegExp(`${by[dn(1)].id}\\[`));
    const { rows: [m] } = await tgt.query(
      `SELECT m.shipment_no, (SELECT count(*)::int FROM supplier_load_manifest_lines l WHERE l.manifest_id = m.id) AS lines
         FROM supplier_load_manifests m WHERE m.truckload_id = $1`, [t1.id]);
    assert.deepEqual(m, { shipment_no: `L${tag}`, lines: 1 });
    assert.equal((await tgt.query('SELECT truckload_id FROM supplier_truckload_keys WHERE client_key = $1', [`tk-${tag}-1`])).rows[0].truckload_id, t1.id);

    // Photos: in the target's database (store_key NULL), the same bytes, linked to the copies.
    const { rows: photos } = await tgt.query(
      `SELECT p.id, p.kind, p.delivery_id, p.truckload_id, p.store_key, p.device_reading, b.bytes
         FROM paper_photos p JOIN paper_photo_bytes b ON b.photo_id = p.id
        WHERE p.sha256 = ANY($1::text[]) ORDER BY p.kind`, [[1, 2, 3].map((n) => sha(photoBytes(n)))]);
    assert.deepEqual(photos.map((p) => [p.kind, p.store_key, p.bytes.equals(photoBytes({ manifest: 2, page: 3, siv: 1 }[p.kind]))]),
      [['manifest', null, true], ['page', null, true], ['siv', null, true]]);
    const pk = Object.fromEntries(photos.map((p) => [p.kind, p]));
    assert.equal(pk.siv.delivery_id, by[dn(1)].id);
    assert.equal(pk.manifest.truckload_id, t1.id);
    assert.deepEqual(pk.manifest.device_reading, { lines: [] });

    // The reading comes along; its cost does not.
    const { rows: [call] } = await tgt.query('SELECT reading, cost_usd::text AS cost, input_tokens, created_by FROM second_reader_calls WHERE photo_id = $1', [pk.siv.id]);
    assert.deepEqual(call, { reading: { delivery_no: 'x' }, cost: '0.000000', input_tokens: 0, created_by: null });

    // The open set, with its page, held by nobody.
    const { rows: [set] } = await tgt.query(
      `SELECT s.closed_at, s.holder_device, s.photo_count, array_agg(sp.photo_id) AS photos
         FROM paper_photo_sets s JOIN paper_photo_set_pages sp ON sp.set_id = s.id
        WHERE s.client_key = $1 GROUP BY s.id`, [`set-${tag}`]);
    assert.deepEqual(set, { closed_at: null, holder_device: null, photo_count: 1, photos: [pk.page.id] });

    // The source was only read.
    assert.deepEqual(await copy.counts(src), sourceBefore);
    return undefined;
  });

  it('a second run copies nothing new', async (t) => {
    if (skipReason) return t.skip(skipReason);
    const before = await targetSivs();
    const out = await run({ write: true, photoReader: () => assert.fail('nothing to read') });
    assert.equal(out.added, null);
    const mine = (list) => list.filter((x) => String(x.src.delivery_no || '').startsWith(`9${tag}`));
    assert.equal(mine(out.plan.deliveries).length, 0);
    assert.equal(mine(out.plan.skipped.deliveries).length, 4, 'all four are already there');
    assert.equal(out.plan.photos.length, 0);
    assert.equal(out.plan.sets.length, 0);
    assert.match(out.report, /Nothing new to copy/);
    assert.deepEqual(await targetSivs(), before);
    return undefined;
  });

  it('a photo whose bytes are not its row\'s is refused', (t) => {
    if (skipReason) return t.skip(skipReason);
    const b = photoBytes(9);
    const row = { id: 1, size_bytes: b.length, sha256: sha(b), shrink_state: null };
    assert.doesNotThrow(() => copy.checkPhotoBytes(row, b));
    assert.throws(() => copy.checkPhotoBytes(row, Buffer.concat([b, Buffer.from('x')])), /bytes arrived/);
    assert.throws(() => copy.checkPhotoBytes({ ...row, sha256: sha(Buffer.from('other')) }, b), /not the photo/);
    // A shrunk photo keeps the hash of the photo as first sent: only its size is checked.
    assert.doesNotThrow(() => copy.checkPhotoBytes({ ...row, sha256: 'first', shrink_state: 'shrunk' }, b));
    return undefined;
  });

  it('photos in R2 are read through the source server, signed in once and signed out', async (t) => {
    if (skipReason) return t.skip(skipReason);
    const calls = [];
    const fetchImpl = async (url, init = {}) => {
      calls.push({ path: new URL(url).pathname, auth: init.headers?.Authorization || null });
      if (url.endsWith('/auth/login')) {
        assert.deepEqual(JSON.parse(init.body), { email: 'a@example.test', password: 'secret-pw' });
        return new Response(JSON.stringify({ token: 'tok' }), { status: 200 });
      }
      if (url.includes('/incoming/photos/7')) return new Response(photoBytes(7), { status: 200 });
      return new Response('{}', { status: url.includes('/photos/') ? 404 : 200 });
    };
    const reader = await copy.apiPhotoReader({ baseUrl: 'http://source.example', email: 'a@example.test', password: 'secret-pw', fetchImpl });
    assert.ok((await reader.get(7)).equals(photoBytes(7)));
    await assert.rejects(reader.get(8), (err) => !String(err.message).includes('secret-pw') && /answered 404/.test(err.message));
    await reader.close();
    assert.deepEqual(calls.map((c) => [c.path, c.auth]), [
      ['/api/v1/auth/login', null],
      ['/api/v1/incoming/photos/7', 'Bearer tok'],
      ['/api/v1/incoming/photos/8', 'Bearer tok'],
      ['/api/v1/auth/logout', 'Bearer tok'],
    ]);
    return undefined;
  });

  it('the list removes every row the copy added, and nothing else', async (t) => {
    if (skipReason) return t.skip(skipReason);
    const list = lists.pop();
    const target = await copy.connect(targetUrl);
    try {
      const dry = await copy.runUndo({ target, list: { rows: list }, write: false });
      assert.equal(dry.deleted.supplier_deliveries, 3);
      assert.equal((await targetSivs()).length, 4, 'counting deletes nothing');
      const out = await copy.runUndo({ target, list: { rows: list }, write: true });
      assert.equal(out.deleted.supplier_deliveries, 3);
      assert.equal(out.deleted.paper_photos, 3);
    } finally {
      await target.end();
    }
    const sivs = await targetSivs();
    assert.deepEqual(sivs.map((d) => [d.delivery_no, d.id]), [[dn(3), tgt_.siv3]], 'only the target\'s own SIV is left');
    const { rows: [left] } = await tgt.query(
      'SELECT count(*)::int AS n FROM paper_photos WHERE sha256 = ANY($1::text[])', [[1, 2, 3].map((n) => sha(photoBytes(n)))]);
    assert.equal(left.n, 0);
    assert.deepEqual((await stockOf()).map((r) => r.s), ['500.00', '500.00']);
    return undefined;
  });
});
