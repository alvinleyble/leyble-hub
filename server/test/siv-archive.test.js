// Archived SIVs (ADR 0022, migration 062): the 60-day rule (lib/sivArchive.js and its
// client mirror, run side by side), the smaller copy of a full-size photo
// (lib/paperPhotoShrink.js), and an archived SIV still counted by the AR check.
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

const rule = require('../src/lib/sivArchive');
const shrink = require('../src/lib/paperPhotoShrink');

const clientRule = () => import(pathToFileURL(path.join(__dirname, '../../client/src/utils/sivArchive.js')).href);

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

// ── The rule ──────────────────────────────────────────────────────────────────

// Manila midnight of a day, as a moment: what a truckload's received_at holds.
const manilaMidnight = (day) => new Date(Date.parse(`${day}T00:00:00+08:00`));

describe('the 60-day rule', () => {
  const TRUCK = '2026-10-01'; // + 60 days = 2026-11-30

  it('day 60 not yet, day 61 yes, in Manila time', () => {
    assert.equal(rule.isArchived(TRUCK, new Date('2026-11-30T12:00:00+08:00')), false, 'day 60');
    assert.equal(rule.isArchived(TRUCK, new Date('2026-12-01T00:00:00+08:00')), true, 'day 61, from its first minute');
    assert.equal(rule.isArchived(TRUCK, new Date('2026-10-01T09:00:00+08:00')), false, 'the day itself');
  });

  it('turns over at Manila midnight, which is 16:00 UTC the day before', () => {
    assert.equal(rule.isArchived(TRUCK, new Date('2026-11-30T15:59:59Z')), false, '23:59 in Manila on day 60');
    assert.equal(rule.isArchived(TRUCK, new Date('2026-11-30T16:00:00Z')), true, '00:00 in Manila on day 61, still the 30th in UTC');
  });

  it('the day that counts: the truckload\'s day in Manila, whatever set it', () => {
    // Stored as Manila midnight, which is the evening before in UTC.
    assert.equal(rule.archiveDayOf({ truckloadReceivedAt: manilaMidnight(TRUCK), printedDate: '2026-09-29' }), TRUCK,
      'the truckload wins over the printed date');
    assert.equal(rule.archiveDayOf({ truckloadReceivedAt: '2026-09-30T16:00:00.000Z' }), TRUCK);
  });

  it('an SIV in no truckload counts from its printed date; with neither it is never archived', () => {
    assert.equal(rule.archiveDayOf({ truckloadReceivedAt: null, printedDate: '2026-09-20' }), '2026-09-20');
    assert.equal(rule.isArchived(rule.archiveDayOf({ printedDate: '2026-09-20' }), new Date('2026-11-20T08:00:00+08:00')), true);
    assert.equal(rule.archiveDayOf({}), null);
    assert.equal(rule.isArchived(null, new Date('2099-01-01T00:00:00Z')), false, 'no day: never');
    assert.equal(rule.isArchived('not a day', new Date('2099-01-01T00:00:00Z')), false);
    assert.equal(rule.isArchived(undefined), false, 'an older server\'s row carries no day');
  });

  it('the device\'s copy of the rule gives the same answer on every case', async () => {
    const device = await clientRule();
    const facts = [
      {}, { printedDate: '2026-09-20' }, { printedDate: 'nope' }, { truckloadReceivedAt: '' },
      { truckloadReceivedAt: manilaMidnight('2026-10-01') }, { truckloadReceivedAt: '2026-09-30T15:59:59Z' },
      { truckloadReceivedAt: '2026-09-30T16:00:00Z', printedDate: '2026-01-01' },
      { truckloadReceivedAt: '2026-10-01T08:00:00+08:00' },
    ];
    const clocks = [
      '2026-11-30T15:59:59Z', '2026-11-30T16:00:00Z', '2026-12-01T00:00:00Z', '2026-11-19T16:00:00Z',
      '2026-11-20T15:59:59Z', '2027-03-01T00:00:00Z', '2026-10-01T00:00:00Z',
    ].map((s) => new Date(s));
    assert.equal(device.ARCHIVE_AFTER_DAYS, rule.ARCHIVE_AFTER_DAYS);
    for (const f of facts) {
      const day = rule.archiveDayOf(f);
      assert.equal(device.archiveDayOf(f), day, `the day that counts, ${JSON.stringify(f)}`);
      for (const now of clocks) {
        assert.equal(device.isArchived(day, now), rule.isArchived(day, now), `${day} at ${now.toISOString()}`);
        assert.equal(device.lastArchivedDay(now), rule.lastArchivedDay(now));
        assert.equal(device.manilaDay(now), rule.manilaDay(now));
      }
    }
  });
});

// ── The smaller copy, on its own ──────────────────────────────────────────────

describe('the smaller copy of one photo', () => {
  it('a photo larger than 1,600 px comes back 1,600 px on its longer side, a valid JPEG', async () => {
    const big = await paperPhoto(2400, 1800);
    const out = await shrink.shrinkImage(big);
    assert.equal(out.state, 'shrunk');
    assert.deepEqual(await sizeOf(out.bytes), { width: 1600, height: 1200, format: 'jpeg' });
    assert.ok(out.bytes.length < big.length);
    const upright = await shrink.shrinkImage(await paperPhoto(1800, 2400));
    assert.deepEqual([upright.width, upright.height], [1200, 1600], 'upright pages too');
  });

  it('a photo of 1,600 px or less is left as it is', async () => {
    assert.equal((await shrink.shrinkImage(await paperPhoto(1080, 1440))).state, 'small', 'chat size');
    assert.equal((await shrink.shrinkImage(await paperPhoto(1600, 1200))).state, 'small', 'exactly 1,600');
  });

  it('a photo that is not one throws', async () => {
    await assert.rejects(shrink.shrinkImage(Buffer.from([0xff, 0xd8, 0xff, 0x00, 1, 2, 3])));
    const big = await paperPhoto(2400, 1800);
    await assert.rejects(shrink.shrinkImage(big.subarray(0, Math.floor(big.length / 2))), 'cut short');
  });
});

// ── On the database ───────────────────────────────────────────────────────────

describe('archived SIVs on the server', () => {
  const db = require('../src/db');
  const photos = require('../src/lib/paperPhotos');
  const store = require('../src/lib/paperPhotoStore');
  const { listSivs, loadPartnerKonnectCheck } = require('../src/lib/sivList');
  const { saveReading } = require('../src/lib/partnerKonnectReadings');
  const incomingRoutes = require('../src/routes/incoming');
  const paperPhotoRoutes = require('../src/routes/paperPhotos');

  const stamp = String(Date.now() % 100000).padStart(5, '0');
  const dn = (n) => `7${stamp}${String(n).padStart(3, '0')}`;
  const truckloadIds = [];
  const deliveryIds = [];
  const photoIds = [];
  const readingIds = [];
  let userId;
  let server;
  let baseUrl;
  let token;

  // Clocks: the truck day TRUCK is archived from DAY61 on, not on DAY60.
  const TRUCK = '2026-09-01';
  const DAY60 = new Date('2026-10-31T12:00:00+08:00');
  const DAY61 = new Date('2026-11-01T08:00:00+08:00');

  let bigJpeg;
  let smallJpeg;

  async function truckload(day, { daySource = 'person' } = {}) {
    const { rows: [t] } = await db.query(
      `INSERT INTO supplier_truckloads (received_at, day_source, day_guess)
       VALUES ($1::date::timestamp AT TIME ZONE 'Asia/Manila', $2::varchar, CASE WHEN $2::varchar = 'guess' THEN $1::date END)
       RETURNING id`, [day, daySource]);
    truckloadIds.push(t.id);
    return t.id;
  }
  async function siv(truckloadId, n) {
    const { rows: [d] } = await db.query(
      `INSERT INTO supplier_deliveries (supplier_name, delivery_no, load_no, truckload_id, received_at, payment_terms_days, printed_total)
       SELECT 'Coca-Cola', $1, $2, t.id, t.received_at, 7, 1000.00 FROM supplier_truckloads t WHERE t.id = $3
       RETURNING id`, [dn(n), `LA${stamp}`, truckloadId]);
    deliveryIds.push(d.id);
    return d.id;
  }
  // A photo is kept once per hash, so each one sent here is made distinct by a few bytes
  // after its end, which a decoder ignores. `sent` holds the bytes each id was kept with.
  const sent = new Map();
  let unique = 0;
  async function photoOf(deliveryId, buffer, mimeType = 'image/jpeg') {
    unique += 1;
    const bytes = Buffer.concat([buffer, Buffer.from(`#${stamp}-${unique}`)]);
    const { id, created } = await photos.keepPhoto(db, { buffer: bytes, mimeType, kind: 'siv', pageN: 1, pageOf: 1, userId });
    assert.equal(created, true);
    await db.query('UPDATE paper_photos SET delivery_id = $2, linked_at = NOW() WHERE id = $1', [id, deliveryId]);
    photoIds.push(id);
    sent.set(id, bytes);
    return id;
  }
  const photoRow = async (id) => (await db.query(
    `SELECT id, sha256, mime_type, size_bytes, size_bytes_original, shrink_state, shrink_day::text AS shrink_day,
            shrink_note, delivery_id, page_n FROM paper_photos WHERE id = $1`, [id])).rows[0];
  const counts = async () => (await db.query(
    `SELECT (SELECT COUNT(*) FROM paper_photos WHERE id = ANY($1::int[]))::int AS photos,
            (SELECT COUNT(*) FROM paper_photo_bytes WHERE photo_id = ANY($1::int[]))::int AS bytes,
            (SELECT COUNT(*) FROM supplier_deliveries WHERE id = ANY($2::int[]))::int AS sivs`,
    [photoIds, deliveryIds])).rows[0];
  const quick = (o = {}) => ({ pauseMs: 0, ...o });

  before(async () => {
    const { rows: [u] } = await db.query(
      `SELECT id, email, full_name, role FROM users WHERE email = 'alvin@leyblestore.com' LIMIT 1`);
    userId = u.id;
    token = jwt.sign({ id: u.id, email: u.email, role: u.role, full_name: u.full_name }, process.env.JWT_SECRET);
    bigJpeg = await paperPhoto(2400, 1800, { grain: true });
    smallJpeg = await paperPhoto(1080, 1440);
    const app = express();
    app.use(cookieParser());
    app.use('/api/v1/incoming/photos', paperPhotoRoutes);
    app.use(express.json());
    app.use('/api/v1/incoming', incomingRoutes);
    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, resolve));
    baseUrl = `http://localhost:${server.address().port}/api/v1`;
  });

  after(async () => {
    if (server) await new Promise((resolve) => server.close(resolve));
    await db.query('DELETE FROM paper_photos WHERE id = ANY($1::int[])', [photoIds]);
    await db.query(
      `DELETE FROM partnerkonnect_documents
        WHERE first_seen_reading_id = ANY($1::int[]) OR last_seen_reading_id = ANY($1::int[])`, [readingIds]);
    await db.query('DELETE FROM partnerkonnect_readings WHERE id = ANY($1::int[])', [readingIds]);
    await db.query('DELETE FROM supplier_deliveries WHERE id = ANY($1::int[])', [deliveryIds]);
    await db.query("DELETE FROM activity_logs WHERE entity_type = 'truckload' AND entity_id = ANY($1::int[])", [truckloadIds]);
    await db.query('DELETE FROM supplier_truckloads WHERE id = ANY($1::int[])', [truckloadIds]);
  });

  const get = (p) => fetch(`${baseUrl}${p}`, { headers: { Authorization: `Bearer ${token}` } });

  it('the list by SIV sends every SIV with the day it counts from', async () => {
    const t = await truckload(TRUCK);
    const id = await siv(t, 1);
    const row = (await listSivs(db)).find((r) => r.id === id);
    assert.equal(row.archive_day, TRUCK, 'the truckload\'s Manila day');
    assert.equal(row.truckload_received_at, undefined, 'only the day goes out');
    const res = await get('/incoming/sivs');
    assert.equal(res.status, 200);
    const sent = (await res.json()).find((r) => r.id === id);
    assert.equal(sent.archive_day, TRUCK, 'archived or not, it is still in the list');
  });

  it('shrinks a full-size photo of an archived SIV, once; leaves a small and an undecodable one; deletes nothing', async () => {
    const t = await truckload(TRUCK);
    const d = await siv(t, 2);
    const big = await photoOf(d, bigJpeg);
    const small = await photoOf(d, smallJpeg);
    const broken = await photoOf(d, Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(900, 7)]));
    const beforeRows = await counts();
    const bigBefore = await photoRow(big);

    // Day 60: not archived yet, nothing is looked at.
    await shrink.runShrink(db, quick({ now: DAY60 }));
    for (const id of [big, small, broken]) assert.equal((await photoRow(id)).shrink_state, null, 'day 60: untouched');
    assert.deepEqual(await store.getBytes(db, big), sent.get(big));

    // Day 61.
    await shrink.runShrink(db, quick({ now: DAY61 }));
    const b = await photoRow(big);
    assert.equal(b.shrink_state, 'shrunk');
    assert.equal(b.shrink_day, '2026-11-01', 'marked with the Manila day');
    assert.equal(b.size_bytes_original, sent.get(big).length);
    assert.equal(b.mime_type, 'image/jpeg');
    const copy = await store.getBytes(db, big);
    assert.equal(b.size_bytes, copy.length, 'its recorded size is the copy\'s');
    assert.deepEqual(await sizeOf(copy), { width: 1600, height: 1200, format: 'jpeg' });
    assert.ok(copy.length < bigJpeg.length / 2, `smaller: ${bigJpeg.length} → ${copy.length}`);
    assert.deepEqual([b.id, b.delivery_id, b.page_n, b.sha256], [bigBefore.id, bigBefore.delivery_id, bigBefore.page_n, bigBefore.sha256],
      'same row, same SIV, same page, and still known by the photo as it was sent');
    assert.deepEqual(await photos.keepPhoto(db, { buffer: sent.get(big), mimeType: 'image/jpeg', kind: 'siv', userId }),
      { id: big, created: false }, 'the same photo sent again is still the one kept');

    const s = await photoRow(small);
    assert.equal(s.shrink_state, 'small');
    assert.deepEqual(await store.getBytes(db, small), sent.get(small), 'a chat-size photo is never touched');
    assert.equal(s.size_bytes, sent.get(small).length);

    const x = await photoRow(broken);
    assert.equal(x.shrink_state, 'unreadable', 'recorded');
    assert.ok(x.shrink_note);
    assert.deepEqual(await store.getBytes(db, broken), sent.get(broken), 'left exactly as it was');

    assert.deepEqual(await counts(), beforeRows, 'no photo, no bytes, no SIV deleted');

    // Never twice: a later pass finds nothing of these to look at.
    const again = await shrink.runShrink(db, quick({ now: new Date('2027-06-01T00:00:00Z') }));
    assert.ok(!again.ids.shrunk.some((id) => [big, small, broken].includes(id)));
    assert.deepEqual(await store.getBytes(db, big), copy, 'the copy is not shrunk again');
    assert.equal((await photoRow(big)).shrink_day, '2026-11-01');
  });

  it('the shrunk photo is still at the same address for the device', async () => {
    const t = await truckload(TRUCK);
    const d = await siv(t, 3);
    const id = await photoOf(d, bigJpeg);
    await shrink.runShrink(db, quick({ now: DAY61 }));
    const listed = await (await get(`/incoming/photos?delivery_id=${d}`)).json();
    assert.deepEqual(listed.map((p) => p.id), [id]);
    const res = await get(`/incoming/photos/${id}`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'image/jpeg');
    const bytes = Buffer.from(await res.arrayBuffer());
    assert.deepEqual(await sizeOf(bytes), { width: 1600, height: 1200, format: 'jpeg' });
  });

  it('a restart midway leaves the photo whole: the original, shrunk on the next pass', async () => {
    const t = await truckload(TRUCK);
    const d = await siv(t, 4);
    const id = await photoOf(d, bigJpeg);
    const stopped = await shrink.runShrink(db, quick({
      now: DAY61,
      hooks: { afterBytes: async (pid) => { if (pid === id) throw new Error('the server stopped'); } },
    }));
    assert.ok(stopped.failed >= 1);
    const r = await photoRow(id);
    assert.equal(r.shrink_state, null);
    assert.equal(r.size_bytes, sent.get(id).length);
    assert.deepEqual(await store.getBytes(db, id), sent.get(id), 'whole original, not half a copy');

    await shrink.runShrink(db, quick({ now: DAY61 }));
    assert.equal((await photoRow(id)).shrink_state, 'shrunk');
    assert.deepEqual(await sizeOf(await store.getBytes(db, id)), { width: 1600, height: 1200, format: 'jpeg' });
  });

  it('two passes at once shrink each photo once', async () => {
    const t = await truckload(TRUCK);
    const d = await siv(t, 5);
    const mine = [];
    for (let i = 0; i < 6; i += 1) mine.push(await photoOf(d, bigJpeg));
    const [a, b] = await Promise.all([
      shrink.runShrink(db, quick({ now: DAY61, batch: 2 })),
      shrink.runShrink(db, quick({ now: DAY61, batch: 2 })),
    ]);
    const byA = a.ids.shrunk.filter((id) => mine.includes(id));
    const byB = b.ids.shrunk.filter((id) => mine.includes(id));
    assert.equal(byA.filter((id) => byB.includes(id)).length, 0, 'never both');
    assert.deepEqual([...byA, ...byB].sort((x, y) => x - y), [...mine].sort((x, y) => x - y), 'every one, by one of them');
    for (const id of mine) {
      const r = await photoRow(id);
      assert.equal(r.shrink_state, 'shrunk');
      assert.equal(r.size_bytes_original, sent.get(id).length, 'the original\'s size, not a copy\'s: shrunk once');
    }
  });

  it('follows the truck\'s day when the AR moves it', async () => {
    // A first guess of the day, old enough to be archived on DAY61...
    const t = await truckload(TRUCK, { daySource: 'guess' });
    const d = await siv(t, 6);
    const id = await photoOf(d, bigJpeg);
    assert.equal((await listSivs(db)).find((r) => r.id === d).archive_day, TRUCK);
    // ...which the AR's Doc. Date moves to 30 days later.
    const { status, reading } = await saveReading(db, {
      readBy: userId,
      body: {
        request_key: `arch-${stamp}-1`, read_at: '2098-01-01T06:00:00.000Z', outcome: 'read', statement_as_of: '01/01/98',
        rows: [{
          kind: 'document', doc_date: '10/01/26', document_no: `58${stamp}001`, reference_no: `0${dn(6)}`,
          assignment_no: `0${dn(6)}`, due_date: '10/08/26', invoice_amount: '1,000.00',
          amount_paid: '.00', offsetting_amount: '.00', open_amount: '1,000.00',
        }],
        offsetting: { outcome: 'all', total_records: 0, records: [] },
      },
    });
    assert.equal(status, 201);
    readingIds.push(reading.id);
    const row = (await listSivs(db)).find((r) => r.id === d);
    assert.equal(row.archive_day, '2026-10-01', 'the SIV follows its truck\'s new day');

    await shrink.runShrink(db, quick({ now: DAY61 }));
    assert.equal((await photoRow(id)).shrink_state, null, 'not archived by the new day: left');
    await shrink.runShrink(db, quick({ now: new Date('2026-12-01T00:00:00+08:00') }));
    assert.equal((await photoRow(id)).shrink_state, 'shrunk', 'archived 61 days after the new day');
  });

  it('an archived SIV still counts in the AR check: its bill is never one with no papers', async () => {
    const t = await truckload(TRUCK);
    const d = await siv(t, 7);
    assert.equal(rule.isArchived((await listSivs(db)).find((r) => r.id === d).archive_day), true, 'archived today');
    const { reading } = await saveReading(db, {
      readBy: userId,
      body: {
        request_key: `arch-${stamp}-2`, read_at: '2098-01-02T06:00:00.000Z', outcome: 'read', statement_as_of: '01/01/98',
        rows: [7, 8].map((n) => ({
          kind: 'document', doc_date: '09/01/26', document_no: `58${stamp}00${n}`, reference_no: `0${dn(n)}`,
          assignment_no: `0${dn(n)}`, due_date: '09/08/26', invoice_amount: '1,000.00',
          amount_paid: '.00', offsetting_amount: '.00', open_amount: '1,000.00',
        })),
        offsetting: { outcome: 'all', total_records: 0, records: [] },
      },
    });
    readingIds.push(reading.id);
    const { check, sivs } = await loadPartnerKonnectCheck(db);
    assert.ok(sivs.some((s) => s.id === d), 'the check is worked out over it');
    assert.deepEqual(check.bills.not_entered.map((b) => b.delivery_no).filter((n) => n.includes(stamp)), [dn(8)],
      'only the bill with no SIV at all');
    assert.ok(check.bills.matches.some((b) => b.siv_id === d), 'the archived SIV is matched to its bill');
    const row = (await (await get('/incoming/sivs')).json()).find((r) => r.id === d);
    assert.equal(row.pk_check.outcome, 'matches', 'and its own line still carries the outcome');
  });
});
