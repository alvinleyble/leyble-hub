// Paper photos kept 7 days full size, 14 days in all (ADR 0023, migration 068): the rule
// (lib/photoDays.js and its client mirror, run side by side), the smaller copy of a
// full-size photo, and the daily job that shrinks and removes (lib/paperPhotoShrink.js).
//
// Every Delivery No., date, amount and photo here is invented. The "photos" are drawn
// here: a made-up page of printed lines, larger than 1,600 px or smaller.
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const http = require('node:http');
const { pathToFileURL } = require('node:url');
const express = require('express');
const cookieParser = require('cookie-parser');
const jwt = require('jsonwebtoken');
const sharp = require('sharp');

process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgresql://localhost/leyble_hub';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret-key-32-chars-minimum!!';

const rule = require('../src/lib/photoDays');
const job = require('../src/lib/paperPhotoShrink');

const clientRule = () => import(pathToFileURL(path.join(__dirname, '../../client/src/utils/photoDays.js')).href);

// ── Made-up photos ────────────────────────────────────────────────────────────

/** A made-up page of printed lines, as a JPEG, `w`×`h`; `grain` adds camera-like noise. */
async function paperPhoto(w, h, { grain = false } = {}) {
  const size = Math.max(12, Math.round(w / 110));
  let lines = '';
  for (let i = 0; i < 30; i += 1) {
    lines += `<text x="${Math.round(w * 0.05)}" y="${Math.round(h * 0.08) + i * Math.round(size * 1.7)}" `
      + `font-family="monospace" font-size="${size}">90000${i % 10}  TEST COLA 1L x12  ${i + 3} CS  1,234.50  -10.00</text>`;
  }
  const svg = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">`
    + `<rect width="100%" height="100%" fill="#f2efe6"/>${lines}</svg>`);
  let img = sharp(svg).flatten({ background: '#f2efe6' });
  if (grain) {
    // Deterministic grain, so the sizes in a run are the same every time.
    const noise = Buffer.alloc(w * h);
    let s = 7;
    for (let i = 0; i < noise.length; i += 1) { s = (s * 1103515245 + 12345) & 0x7fffffff; noise[i] = 118 + (s % 21); }
    const base = await img.png().toBuffer();
    img = sharp(base).composite([{ input: noise, raw: { width: w, height: h, channels: 1 }, blend: 'overlay' }]);
  }
  return img.jpeg({ quality: 92 }).toBuffer();
}

const sizeOf = async (buf) => {
  const m = await sharp(buf).metadata();
  return { width: m.width, height: m.height, format: m.format };
};

// A moment on a Manila day.
const manila = (day, time = '09:00:00') => new Date(`${day}T${time}+08:00`);

// ── The rule ──────────────────────────────────────────────────────────────────

describe('the photo-days rule', () => {
  const ADDED = manila('2026-11-01', '18:30:00'); // + 7 = Nov 8, + 14 = Nov 15

  it('shrunk: day 7 not yet, day 8 yes', () => {
    assert.equal(rule.isShrinkDue(ADDED, manila('2026-11-08', '23:59:00')), false, 'day 7');
    assert.equal(rule.isShrinkDue(ADDED, manila('2026-11-09', '00:00:00')), true, 'day 8, from its first minute');
    assert.equal(rule.isShrinkDue(ADDED, manila('2026-11-01', '23:00:00')), false, 'the day itself');
  });

  it('removed: day 14 still there, day 15 gone', () => {
    assert.equal(rule.isRemoveDue(ADDED, manila('2026-11-15', '23:59:00')), false, 'day 14');
    assert.equal(rule.isRemoveDue(ADDED, manila('2026-11-16', '00:00:00')), true, 'day 15');
    assert.equal(rule.keptUntil(ADDED), '2026-11-15');
    assert.equal(rule.removalDay(ADDED), '2026-11-16');
  });

  it('counts Manila days: added late in the evening in UTC is the next Manila day', () => {
    // 17:00 UTC on Oct 31 is 01:00 in Manila on Nov 1.
    const lateUtc = new Date('2026-10-31T17:00:00Z');
    assert.equal(rule.photoDay(lateUtc), '2026-11-01');
    assert.equal(rule.isRemoveDue(lateUtc, new Date('2026-11-15T15:59:59Z')), false, '23:59 Manila on day 14');
    assert.equal(rule.isRemoveDue(lateUtc, new Date('2026-11-15T16:00:00Z')), true, '00:00 Manila on day 15');
  });

  it('a photo with no moment is never shrunk or removed', () => {
    for (const v of [null, undefined, '', 'nope']) {
      assert.equal(rule.isShrinkDue(v, new Date('2099-01-01T00:00:00Z')), false);
      assert.equal(rule.isRemoveDue(v, new Date('2099-01-01T00:00:00Z')), false);
      assert.equal(rule.keptUntil(v), null);
    }
  });

  it('the device\'s copy of the rule gives the same answer on every case', async () => {
    const device = await clientRule();
    assert.equal(device.SHRINK_AFTER_DAYS, 7);
    assert.equal(device.REMOVE_AFTER_DAYS, 14);
    assert.equal(device.SHRINK_AFTER_DAYS, rule.SHRINK_AFTER_DAYS);
    assert.equal(device.REMOVE_AFTER_DAYS, rule.REMOVE_AFTER_DAYS);
    const added = [null, '', 'nope', ADDED, '2026-10-31T16:00:00Z', '2026-10-31T15:59:59Z', manila('2026-12-01').toISOString()];
    const clocks = [
      '2026-11-08T15:59:59Z', '2026-11-08T16:00:00Z', '2026-11-15T15:59:59Z', '2026-11-15T16:00:00Z',
      '2026-11-16T00:00:00Z', '2026-12-15T16:00:00Z', '2027-03-01T00:00:00Z',
    ].map((s) => new Date(s));
    for (const a of added) {
      assert.equal(device.photoDay(a), rule.photoDay(a), `the day, ${a}`);
      assert.equal(device.keptUntil(a), rule.keptUntil(a));
      assert.equal(device.removalDay(a), rule.removalDay(a));
      for (const now of clocks) {
        assert.equal(device.isShrinkDue(a, now), rule.isShrinkDue(a, now), `shrink ${a} at ${now.toISOString()}`);
        assert.equal(device.isRemoveDue(a, now), rule.isRemoveDue(a, now), `remove ${a} at ${now.toISOString()}`);
      }
    }
  });
});

// ── The smaller copy, on its own ──────────────────────────────────────────────

describe('the smaller copy of one photo', () => {
  it('a photo larger than 1,600 px comes back 1,600 px on its longer side, a valid JPEG', async () => {
    const big = await paperPhoto(2400, 1800);
    const out = await job.shrinkImage(big);
    assert.equal(out.state, 'shrunk');
    assert.deepEqual(await sizeOf(out.bytes), { width: 1600, height: 1200, format: 'jpeg' });
    assert.ok(out.bytes.length < big.length);
    const upright = await job.shrinkImage(await paperPhoto(1800, 2400));
    assert.deepEqual([upright.width, upright.height], [1200, 1600], 'upright pages too');
  });

  it('a photo of 1,600 px or less is left as it is', async () => {
    assert.equal((await job.shrinkImage(await paperPhoto(1080, 1440))).state, 'small', 'chat size');
    assert.equal((await job.shrinkImage(await paperPhoto(1600, 1200))).state, 'small', 'exactly 1,600');
  });

  it('a photo that is not one throws', async () => {
    await assert.rejects(job.shrinkImage(Buffer.from([0xff, 0xd8, 0xff, 0x00, 1, 2, 3])));
    const big = await paperPhoto(2400, 1800);
    await assert.rejects(job.shrinkImage(big.subarray(0, Math.floor(big.length / 2))), 'cut short');
  });
});

// ── The switch ────────────────────────────────────────────────────────────────

describe('PAPER_PHOTO_SHRINK', () => {
  const quiet = { removal: { removed: 0, failed: 0 }, shrink: { shrunk: 0, unreadable: 0, failed: 0, small: 0, savedBytes: 0 } };
  const wait = (ms) => new Promise((r) => { setTimeout(r, ms); });

  it('off: the whole daily photo job never runs, shrinking and removing', async () => {
    let runs = 0;
    const stop = job.startPhotoShrink({}, { env: { PAPER_PHOTO_SHRINK: 'off' }, firstDelayMs: 0, everyMs: 5, job: async () => { runs += 1; return quiet; } });
    await wait(40);
    stop();
    assert.equal(runs, 0);
    const stopOff = job.startPhotoShrink({}, { env: { PAPER_PHOTO_SHRINK: 'OFF' }, firstDelayMs: 0, job: async () => { runs += 1; return quiet; } });
    await wait(20);
    stopOff();
    assert.equal(runs, 0, 'in any case');
  });

  it('otherwise it runs, and the day\'s job is remove then shrink', async () => {
    let runs = 0;
    const stop = job.startPhotoShrink({}, { env: {}, firstDelayMs: 0, everyMs: 60_000, job: async () => { runs += 1; return quiet; } });
    await wait(30);
    stop();
    assert.equal(runs, 1);
  });
});

// ── On the database ───────────────────────────────────────────────────────────

describe('the daily photo job on the server', () => {
  const db = require('../src/db');
  const photos = require('../src/lib/paperPhotos');
  const store = require('../src/lib/paperPhotoStore');
  const secondReader = require('../src/lib/secondReader');
  const { listSivs } = require('../src/lib/sivList');
  const paperPhotoRoutes = require('../src/routes/paperPhotos');

  const stamp = String(Date.now() % 100000).padStart(5, '0');
  const dn = (n) => `8${stamp}${String(n).padStart(3, '0')}`;
  const truckloadIds = [];
  const deliveryIds = [];
  const photoIds = [];
  let userId;
  let productId;
  let server;
  let baseUrl;
  let token;

  // Every photo here is added on ADDED unless said otherwise.
  const ADDED = manila('2026-11-01', '10:00:00');
  const DAY7 = manila('2026-11-08', '12:00:00');
  const DAY8 = manila('2026-11-09', '08:00:00');
  const DAY14 = manila('2026-11-15', '20:00:00');
  const DAY15 = manila('2026-11-16', '06:00:00');

  let bigJpeg;
  let smallJpeg;

  async function truckload(day) {
    const { rows: [t] } = await db.query(
      `INSERT INTO supplier_truckloads (received_at, day_source)
       VALUES ($1::date::timestamp AT TIME ZONE 'Asia/Manila', 'person') RETURNING id`, [day]);
    truckloadIds.push(t.id);
    return t.id;
  }
  async function siv(truckloadId, n) {
    const { rows: [d] } = await db.query(
      `INSERT INTO supplier_deliveries (supplier_name, delivery_no, load_no, truckload_id, received_at, payment_terms_days, printed_total, invoice_date)
       SELECT 'Coca-Cola', $1, $2, t.id, t.received_at, 7, 1000.00, (t.received_at AT TIME ZONE 'Asia/Manila')::date + 1
         FROM supplier_truckloads t WHERE t.id = $3
       RETURNING id`, [dn(n), `LP${stamp}`, truckloadId]);
    await db.query(
      `INSERT INTO supplier_delivery_items (delivery_id, product_id, quantity_received, unit_cost, article_no, description, cases, discount_per_case)
       VALUES ($1, $2, 10, 100.00, '900001', 'TEST COLA 1L x12', 10, 5.00)`, [d.id, productId]);
    deliveryIds.push(d.id);
    return d.id;
  }
  // A photo is kept once per hash, so each one sent here is made distinct by a few bytes
  // after its end, which a decoder ignores. `sent` holds the bytes each id was kept with.
  const sent = new Map();
  let unique = 0;
  async function photoOf({ deliveryId = null, truckloadId = null, kind = 'siv', addedAt = ADDED } = {}, buffer = bigJpeg) {
    unique += 1;
    const bytes = Buffer.concat([buffer, Buffer.from(`#${stamp}-${unique}`)]);
    const { id, created } = await photos.keepPhoto(db, { buffer: bytes, mimeType: 'image/jpeg', kind, pageN: 1, pageOf: 1, userId });
    assert.equal(created, true);
    await db.query(
      `UPDATE paper_photos SET delivery_id = $2, truckload_id = $3, created_at = $4::timestamptz,
              linked_at = CASE WHEN $2::int IS NULL AND $3::int IS NULL THEN NULL ELSE $4::timestamptz END
        WHERE id = $1`, [id, deliveryId, truckloadId, addedAt]);
    photoIds.push(id);
    sent.set(id, bytes);
    return id;
  }
  const photoRow = async (id) => (await db.query(
    `SELECT id, sha256, kind, mime_type, size_bytes, size_bytes_original, shrink_state, shrink_day::text AS shrink_day,
            delivery_id, truckload_id, page_n, page_of, created_at, removed_at FROM paper_photos WHERE id = $1`, [id])).rows[0];
  const sivRow = async (id) => (await db.query(
    `SELECT d.*, (SELECT json_agg(i ORDER BY i.id) FROM supplier_delivery_items i WHERE i.delivery_id = d.id) AS items
       FROM supplier_deliveries d WHERE d.id = $1`, [id])).rows[0];
  const quick = (o = {}) => ({ pauseMs: 0, ...o });
  const get = (p) => fetch(`${baseUrl}${p}`, { headers: { Authorization: `Bearer ${token}` } });
  const post = (p, body, headers = { 'Content-Type': 'application/json' }) => fetch(`${baseUrl}${p}`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, ...headers }, body,
  });

  before(async () => {
    const { rows: [u] } = await db.query(
      `SELECT id, email, full_name, role FROM users WHERE email = 'alvin@leyblestore.com' LIMIT 1`);
    userId = u.id;
    token = jwt.sign({ id: u.id, email: u.email, role: u.role, full_name: u.full_name }, process.env.JWT_SECRET);
    const { rows: [p] } = await db.query(
      `INSERT INTO products (sku, name, unit, base_wholesale_price, current_stock)
       VALUES ($1, 'Test Cola 1L (photo days)', 'case', 100.00, 0) RETURNING id`, [`PD${stamp}`]);
    productId = p.id;
    bigJpeg = await paperPhoto(2400, 1800, { grain: true });
    smallJpeg = await paperPhoto(1080, 1440);
    const app = express();
    app.use(cookieParser());
    app.use('/api/v1/incoming/photos', paperPhotoRoutes);
    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, resolve));
    baseUrl = `http://localhost:${server.address().port}/api/v1`;
  });

  after(async () => {
    secondReader.__setAdapter(null);
    if (server) await new Promise((resolve) => server.close(resolve));
    await db.query('DELETE FROM second_reader_calls WHERE photo_id = ANY($1::int[])', [photoIds]);
    await db.query('DELETE FROM paper_photos WHERE id = ANY($1::int[])', [photoIds]);
    await db.query('DELETE FROM supplier_load_manifests WHERE truckload_id = ANY($1::int[])', [truckloadIds]);
    await db.query('DELETE FROM supplier_deliveries WHERE id = ANY($1::int[])', [deliveryIds]);
    await db.query('DELETE FROM supplier_truckloads WHERE id = ANY($1::int[])', [truckloadIds]);
    await db.query('DELETE FROM products WHERE id = $1', [productId]);
  });

  it('shrinks a full-size photo from day 8, not day 7; leaves a small and an undecodable one', async () => {
    const d = await siv(await truckload('2026-10-31'), 1);
    const big = await photoOf({ deliveryId: d });
    const small = await photoOf({ deliveryId: d }, smallJpeg);
    const broken = await photoOf({ deliveryId: d }, Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(900, 7)]));

    await job.runPhotoDays(db, quick({ now: DAY7 }));
    for (const id of [big, small, broken]) assert.equal((await photoRow(id)).shrink_state, null, 'day 7: untouched');
    assert.deepEqual(await store.getBytes(db, big), sent.get(big));

    await job.runPhotoDays(db, quick({ now: DAY8 }));
    const b = await photoRow(big);
    assert.equal(b.shrink_state, 'shrunk');
    assert.equal(b.shrink_day, '2026-11-09', 'marked with the Manila day');
    assert.equal(b.size_bytes_original, sent.get(big).length);
    assert.equal(b.removed_at, null, 'shrunk, still kept');
    const copy = await store.getBytes(db, big);
    assert.equal(b.size_bytes, copy.length);
    assert.deepEqual(await sizeOf(copy), { width: 1600, height: 1200, format: 'jpeg' });
    assert.equal((await photoRow(small)).shrink_state, 'small');
    assert.deepEqual(await store.getBytes(db, small), sent.get(small), 'a chat-size photo is never touched');
    assert.equal((await photoRow(broken)).shrink_state, 'unreadable');
    assert.deepEqual(await store.getBytes(db, broken), sent.get(broken), 'left exactly as it was');

    // The same photo sent again is still the one kept; the copy is not shrunk twice.
    assert.deepEqual(await photos.keepPhoto(db, { buffer: sent.get(big), mimeType: 'image/jpeg', kind: 'siv', userId }),
      { id: big, created: false });
    await job.runPhotoDays(db, quick({ now: DAY14 }));
    assert.deepEqual(await store.getBytes(db, big), copy);
    assert.equal((await photoRow(big)).shrink_day, '2026-11-09');
  });

  it('counts from the photo\'s own day, never the truck\'s: a truck far older or far newer changes nothing', async () => {
    const old = await siv(await truckload('2025-01-15'), 2); // archived long ago
    const fresh = await siv(await truckload('2026-12-30'), 3); // not even come yet on these clocks
    const a = await photoOf({ deliveryId: old });
    const b = await photoOf({ deliveryId: fresh });
    assert.equal((await listSivs(db)).find((r) => r.id === old).archive_day, '2025-01-15', 'archived by its truck\'s day');

    await job.runPhotoDays(db, quick({ now: DAY7 }));
    assert.equal((await photoRow(a)).shrink_state, null, 'an archived SIV\'s photo added 7 days ago is not shrunk');
    await job.runPhotoDays(db, quick({ now: DAY8 }));
    assert.equal((await photoRow(a)).shrink_state, 'shrunk');
    assert.equal((await photoRow(b)).shrink_state, 'shrunk', 'a newer truck\'s photo too');

    await job.runPhotoDays(db, quick({ now: DAY14 }));
    assert.equal((await photoRow(a)).removed_at, null, 'day 14: still there');
    assert.ok(await store.getBytes(db, a));
    await job.runPhotoDays(db, quick({ now: DAY15 }));
    assert.ok((await photoRow(a)).removed_at, 'day 15: removed');
    assert.ok((await photoRow(b)).removed_at);

    // An old paper entered late keeps its photo the full time: added on DAY15, its truck
    // a year back.
    const late = await photoOf({ deliveryId: old, addedAt: DAY15 });
    await job.runPhotoDays(db, quick({ now: manila('2026-11-30') }));
    const l = await photoRow(late);
    assert.equal(l.removed_at, null, 'added Nov 16: kept until Nov 30');
    assert.equal(l.shrink_state, 'shrunk');
  });

  it('removes on day 15: the bytes go for good, the record says when; the SIV, its figures and the second reading stay', async () => {
    const t = await truckload('2026-10-31');
    const d = await siv(t, 4);
    const id = await photoOf({ deliveryId: d });
    const { rows: [call] } = await db.query(
      `INSERT INTO second_reader_calls (photo_id, reader, model, outcome, input_tokens, output_tokens, cost_usd, reading, created_by)
       VALUES ($1, 'stand-in', 'test-model', 'read', 1200, 300, 0.012, $2, $3) RETURNING id`,
      [id, JSON.stringify({ kind: 'siv', delivery_no: dn(4), lines: [{ article_no: '900001', cases: 10 }] }), userId]);
    const sivBefore = await sivRow(d);
    const truckBefore = (await db.query('SELECT * FROM supplier_truckloads WHERE id = $1', [t])).rows[0];
    const rowBefore = await photoRow(id);

    await job.runPhotoDays(db, quick({ now: DAY14 }));
    assert.equal((await photoRow(id)).removed_at, null, 'day 14: kept (shrunk)');
    assert.ok(await store.getBytes(db, id));

    const out = await job.runPhotoDays(db, quick({ now: DAY15 }));
    assert.ok(out.removal.ids.removed.includes(id));
    const r = await photoRow(id);
    assert.equal(r.removed_at.toISOString(), DAY15.toISOString(), 'the record says when');
    assert.equal(r.created_at.toISOString(), ADDED.toISOString(), 'and the day it was added');
    assert.deepEqual([r.id, r.delivery_id, r.page_n, r.page_of, r.kind, r.sha256],
      [rowBefore.id, d, 1, 1, 'siv', rowBefore.sha256], 'that there was a photo of this page of this SIV');
    assert.equal(await store.getBytes(db, id), null, 'the bytes are gone');
    assert.equal((await db.query('SELECT COUNT(*)::int AS n FROM paper_photo_bytes WHERE photo_id = $1', [id])).rows[0].n, 0);

    assert.deepEqual(await sivRow(d), sivBefore, 'the SIV, its lines and figures, untouched');
    assert.deepEqual((await db.query('SELECT * FROM supplier_truckloads WHERE id = $1', [t])).rows[0], truckBefore, 'the truckload too');
    const kept = (await db.query('SELECT * FROM second_reader_calls WHERE id = $1', [call.id])).rows[0];
    assert.equal(kept.photo_id, id, 'the second reader\'s answer still points at the photo row');
    assert.equal(kept.reading.delivery_no, dn(4));
    assert.equal(Number(kept.cost_usd), 0.012, 'its cost stays in the month');

    // Never twice: a later pass does not touch it.
    const again = await job.runPhotoDays(db, quick({ now: manila('2027-02-01') }));
    assert.ok(!again.removal.ids.removed.includes(id));
    assert.equal((await photoRow(id)).removed_at.toISOString(), DAY15.toISOString());
  });

  it('a photo due both ways is removed, never shrunk on its way out', async () => {
    const d = await siv(await truckload('2026-10-31'), 5);
    const id = await photoOf({ deliveryId: d });
    await job.runPhotoDays(db, quick({ now: manila('2026-12-01') }));
    const r = await photoRow(id);
    assert.ok(r.removed_at);
    assert.equal(r.shrink_state, null);
    assert.equal(r.size_bytes, sent.get(id).length, 'the size it had when it was kept');
  });

  it('a load manifest\'s photo and a photo whose paper is not entered yet follow the same rule', async () => {
    const t = await truckload('2026-10-31');
    const { rows: [m] } = await db.query(
      `INSERT INTO supplier_load_manifests (truckload_id, shipment_no, delivery_date, printed_total_cases, created_by)
       VALUES ($1, $2, '2026-11-01', 40, $3) RETURNING *`, [t, `LP${stamp}`, userId]);
    const manifest = await photoOf({ truckloadId: t, kind: 'manifest' });
    const waiting = await photoOf({}); // in no SIV and no truckload: its paper not entered yet

    await job.runPhotoDays(db, quick({ now: DAY7 }));
    for (const id of [manifest, waiting]) assert.equal((await photoRow(id)).shrink_state, null, 'day 7');
    await job.runPhotoDays(db, quick({ now: DAY8 }));
    for (const id of [manifest, waiting]) assert.equal((await photoRow(id)).shrink_state, 'shrunk', 'day 8');
    await job.runPhotoDays(db, quick({ now: DAY14 }));
    for (const id of [manifest, waiting]) assert.equal((await photoRow(id)).removed_at, null, 'day 14');
    await job.runPhotoDays(db, quick({ now: DAY15 }));
    for (const id of [manifest, waiting]) {
      assert.ok((await photoRow(id)).removed_at, 'day 15: no exception for a paper not entered yet');
      assert.equal(await store.getBytes(db, id), null);
    }
    assert.equal((await photoRow(manifest)).truckload_id, t, 'still the photo of this truckload\'s manifest');
    const after_ = (await db.query('SELECT * FROM supplier_load_manifests WHERE id = $1', [m.id])).rows[0];
    assert.deepEqual(after_, m, 'the load manifest\'s values stay');

    // A device that still sends the same photo again gets it refused, not kept again.
    const res = await post('/incoming/photos?kind=siv', sent.get(waiting), { 'Content-Type': 'image/jpeg' });
    assert.equal(res.status, 410);
    assert.equal((await res.json()).code, 'photo_removed');
    assert.equal(await store.getBytes(db, waiting), null);
  });

  it('a removed photo: listed as removed, never served, never sent to the second reader', async () => {
    const d = await siv(await truckload('2026-10-31'), 6);
    const read = await photoOf({ deliveryId: d });
    const unread = await photoOf({ deliveryId: d });
    await db.query("UPDATE paper_photos SET page_n = 2, page_of = 2 WHERE id = $1", [unread]);
    await db.query("UPDATE paper_photos SET page_of = 2 WHERE id = $1", [read]);
    await db.query(
      `INSERT INTO second_reader_calls (photo_id, reader, outcome, reading, created_by)
       VALUES ($1, 'stand-in', 'read', $2, $3)`, [read, JSON.stringify({ kind: 'siv', delivery_no: dn(6) }), userId]);
    await job.runPhotoDays(db, quick({ now: DAY15 }));

    const listed = await (await get(`/incoming/photos?delivery_id=${d}`)).json();
    assert.deepEqual(listed.map((p) => [p.id, p.page_n]), [[read, 1], [unread, 2]], 'both pages still listed');
    for (const p of listed) {
      assert.equal(new Date(p.added_at).toISOString(), ADDED.toISOString());
      assert.equal(new Date(p.removed_at).toISOString(), DAY15.toISOString());
    }

    const res = await get(`/incoming/photos/${unread}`);
    assert.equal(res.status, 410);
    const body = await res.json();
    assert.equal(body.code, 'photo_removed');
    assert.equal(new Date(body.removed_at).toISOString(), DAY15.toISOString());

    let asked = 0;
    secondReader.__setAdapter({ name: 'stand-in', prices: { input: 1, output: 1 }, readPage: async () => { asked += 1; throw new Error('never'); } });
    const calls = async () => (await db.query('SELECT COUNT(*)::int AS n FROM second_reader_calls WHERE photo_id = ANY($1::int[])', [[read, unread]])).rows[0].n;
    const before_ = await calls();
    const keptAnswer = await (await post(`/incoming/photos/${read}/reading`, '{}')).json();
    assert.equal(keptAnswer.reading.delivery_no, dn(6), 'the answer kept from before it went');
    const none = await (await post(`/incoming/photos/${unread}/reading`, '{}')).json();
    assert.equal(none.reading, null);
    assert.equal(none.no_reading, 'removed');
    assert.equal(asked, 0, 'the reader is never asked');
    assert.equal(await calls(), before_, 'nothing spent, nothing recorded');
    secondReader.__setAdapter(null);
  });

  it('a pass stopped midway leaves the photo whole; the next one removes it', async () => {
    const d = await siv(await truckload('2026-10-31'), 7);
    const id = await photoOf({ deliveryId: d });
    const stopped = await job.runRemoval(db, quick({
      now: DAY15,
      hooks: { afterBytes: async (pid) => { if (pid === id) throw new Error('the server stopped'); } },
    }));
    assert.ok(stopped.failed >= 1);
    const r = await photoRow(id);
    assert.equal(r.removed_at, null);
    assert.deepEqual(await store.getBytes(db, id), sent.get(id), 'whole, not half removed');

    await job.runRemoval(db, quick({ now: DAY15 }));
    assert.ok((await photoRow(id)).removed_at);
    assert.equal(await store.getBytes(db, id), null);
  });

  it('two passes at once remove each photo once, and leave none half-done', async () => {
    const d = await siv(await truckload('2026-10-31'), 8);
    const mine = [];
    for (let i = 0; i < 6; i += 1) mine.push(await photoOf({ deliveryId: d }, smallJpeg));
    const [a, b] = await Promise.all([
      job.runRemoval(db, quick({ now: DAY15, batch: 2 })),
      job.runRemoval(db, quick({ now: DAY15, batch: 2 })),
    ]);
    const byA = a.ids.removed.filter((id) => mine.includes(id));
    const byB = b.ids.removed.filter((id) => mine.includes(id));
    assert.equal(byA.filter((id) => byB.includes(id)).length, 0, 'never both');
    assert.deepEqual([...byA, ...byB].sort((x, y) => x - y), [...mine].sort((x, y) => x - y), 'every one, by one of them');
    for (const id of mine) {
      assert.ok((await photoRow(id)).removed_at);
      assert.equal(await store.getBytes(db, id), null);
    }
  });

  it('two whole jobs at once, shrinking and removing: every photo whole-copy or removed', async () => {
    const d = await siv(await truckload('2026-10-31'), 9);
    const toShrink = [];
    const toRemove = [];
    for (let i = 0; i < 3; i += 1) toShrink.push(await photoOf({ deliveryId: d, addedAt: manila('2026-11-05') }));
    for (let i = 0; i < 3; i += 1) toRemove.push(await photoOf({ deliveryId: d }));
    await Promise.all([job.runPhotoDays(db, quick({ now: DAY15, batch: 1 })), job.runPhotoDays(db, quick({ now: DAY15, batch: 1 }))]);
    for (const id of toShrink) {
      const r = await photoRow(id);
      assert.equal(r.shrink_state, 'shrunk');
      assert.equal(r.size_bytes_original, sent.get(id).length, 'shrunk once');
      assert.deepEqual(await sizeOf(await store.getBytes(db, id)), { width: 1600, height: 1200, format: 'jpeg' });
    }
    for (const id of toRemove) {
      assert.ok((await photoRow(id)).removed_at);
      assert.equal(await store.getBytes(db, id), null);
    }
  });
});
