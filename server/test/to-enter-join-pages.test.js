// "To enter": one SIV's pages photographed in two different goes (two sets) — the page
// missing from the set being reviewed is brought into it from the other set
// (lib/photoSets.js joinPages, POST /incoming/photo-sets/:id/join-pages).
//
// The photo moves, it is never thrown away: a set left with nothing closes and leaves
// "To enter", its photo kept. Never from a set another device holds. No real reader: a
// stand-in adapter answers made-up readings. Every number is invented.
const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
const express = require('express');
const cookieParser = require('cookie-parser');
const jwt = require('jsonwebtoken');

process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgresql://localhost/leyble_hub';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret-key-32-chars-minimum!!';

const db = require('../src/db');
const paperPhotoRoutes = require('../src/routes/paperPhotos');
const photoSetRoutes = require('../src/routes/photoSets');
const { errorHandler } = require('../src/middleware/errorHandler');
const secondReader = require('../src/lib/secondReader');

const fakePhoto = () => {
  const b = crypto.randomBytes(1024);
  b[0] = 0xff; b[1] = 0xd8; b[2] = 0xff;
  return b;
};

describe('a missing page joined from another "To enter" set (routes)', () => {
  let server;
  let baseUrl;
  let token;
  let userId;
  const photoIds = new Set();
  const setIds = new Set();
  const stamp = String(Date.now() % 100_000).padStart(5, '0');
  let n = 0;
  const nextNo = () => `8${stamp}${String(++n).padStart(3, '0')}`;
  const answers = new Map();
  const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
  const standIn = {
    name: 'stand-in', prices: { input: 4, output: 20 },
    read: async ({ bytes }) => ({ answer: answers.get(sha(bytes)), usage: { input_tokens: 1000, output_tokens: 500 }, model: 'stand-in' }),
  };

  before(async () => {
    const { rows: [admin] } = await db.query(`SELECT id, email, full_name, role FROM users WHERE email = 'alvin@leyblestore.com'`);
    userId = admin.id;
    token = jwt.sign({ id: admin.id, email: admin.email, role: admin.role, full_name: admin.full_name }, process.env.JWT_SECRET);
    const app = express();
    app.use(express.json({ limit: '10mb' }));
    app.use(cookieParser());
    app.use('/api/v1/incoming/photos', paperPhotoRoutes);
    app.use('/api/v1/incoming/photo-sets', photoSetRoutes);
    app.use(errorHandler);
    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, resolve));
    baseUrl = `http://localhost:${server.address().port}/api/v1`;
  });

  beforeEach(() => { secondReader.__setAdapter(standIn); });

  after(async () => {
    secondReader.__setAdapter(null);
    if (server) await new Promise((resolve) => server.close(resolve));
    const ids = [...photoIds];
    await db.query('DELETE FROM second_reader_calls WHERE photo_id = ANY($1::int[]) OR created_by = $2', [ids, userId]);
    await db.query('DELETE FROM paper_photo_sets WHERE id = ANY($1::int[])', [[...setIds]]);
    await db.query('DELETE FROM paper_photos WHERE id = ANY($1::int[])', [ids]);
  });

  async function call(p, { method = 'GET', body, raw } = {}) {
    const res = await fetch(`${baseUrl}${p}`, {
      method,
      headers: { 'Content-Type': raw ? 'image/jpeg' : 'application/json', Authorization: `Bearer ${token}` },
      body: raw || (body === undefined ? undefined : JSON.stringify(body)),
    });
    const ct = res.headers.get('content-type') || '';
    return { status: res.status, body: ct.includes('application/json') ? await res.json() : null };
  }

  /** What a careful reader answers for page `page` of `of` of the SIV with that Delivery No. */
  const answerFor = (deliveryNo, page, of) => ({
    delivery_no: deliveryNo, order_no: '4400001', load_no: `55${stamp}`, date: '12/03/2026', payment_terms_days: '7',
    page_number: String(page), page_count: String(of),
    items: [{ article_no: '900103', description: 'SAMPLE LEMON', cases: '2', unit_price: '480.00', amount: '960.00', cash_discount_per_case: '', cash_discount_amount: '' }],
    sub_total_cases: '2', empties: [], empties_total_count: '', empties_total_amount: '', has_transaction_summary: page === of,
    products: '960.00', discount: '0.00', containers: '0.00', total: '960.00', concluded: [], returns: [],
  });

  /**
   * A set of photos, all in: each { no, page, of } is a page of an SIV, read a second
   * time unless `read` is false.
   */
  async function setOf(papers, { read = true, hold = null, minutesAgo = 0 } = {}) {
    const s = await call('/incoming/photo-sets', {
      method: 'POST',
      body: {
        client_key: `set-${crypto.randomUUID()}`, taken_at: new Date(Date.now() - minutesAgo * 60000).toISOString(),
        photo_count: papers.length, ...(hold ? { hold_device: hold } : {}),
      },
    });
    setIds.add(s.body.set.id);
    const ids = [];
    for (const [i, p] of papers.entries()) {
      const bytes = fakePhoto();
      answers.set(sha(bytes), answerFor(p.no, p.page, p.of));
      const up = await call(`/incoming/photos?kind=page&set_id=${s.body.set.id}&set_order=${i + 1}`, { method: 'POST', raw: bytes });
      photoIds.add(up.body.id);
      ids.push(up.body.id);
      if (read) {
        const r = await call(`/incoming/photos/${up.body.id}/reading`, { method: 'POST', body: { kind: 'siv', page_n: p.page, page_of: p.of } });
        assert.ok(r.body.reading, 'read');
      }
    }
    return { id: s.body.set.id, photos: ids };
  }
  const hold = (setId, device) => call(`/incoming/photo-sets/${setId}/hold`, { method: 'POST', body: { device_key: device } });
  const join = (setId, wants, device = 'dev-reviewing-1') => call(`/incoming/photo-sets/${setId}/join-pages`, {
    method: 'POST', body: { device_key: device, wants },
  });
  const listed = async (setId) => (await call('/incoming/photo-sets')).body.sets.find((s) => s.id === setId) || null;

  it('page 2 waits in another set: it moves into this one; the set it left, empty, leaves "To enter"; the photo is kept', async () => {
    const no = nextNo();
    const first = await setOf([{ no, page: 1, of: 2 }], { minutesAgo: 1 });
    const second = await setOf([{ no, page: 2, of: 2 }]);
    assert.equal((await hold(first.id, 'dev-reviewing-1')).status, 200);
    const r = await join(first.id, [{ delivery_nos: [no], missing: [2], of: 2 }]);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.moved.length, 1);
    const [m] = r.body.moved;
    assert.equal(m.photo_id, second.photos[0]);
    assert.equal(m.page, 2);
    assert.equal(m.from.id, second.id);
    assert.equal(m.from.closed, true);
    assert.ok(m.from.taken_at, 'says when the photos it came from were taken');
    assert.deepEqual(r.body.set.photos.map((p) => p.id), [first.photos[0], second.photos[0]]);
    assert.equal(r.body.set.photo_count, 2, 'the count goes up with it');
    assert.equal(r.body.set.arriving, false);

    assert.equal(await listed(second.id), null, 'the set left with nothing leaves "To enter"');
    const { rows: [left] } = await db.query('SELECT closed_how, photo_count FROM paper_photo_sets WHERE id = $1', [second.id]);
    assert.deepEqual(left, { closed_how: 'thrown', photo_count: 0 });
    const got = await fetch(`${baseUrl}/incoming/photos/${second.photos[0]}`, { headers: { Authorization: `Bearer ${token}` } });
    assert.equal(got.status, 200, 'the photo is kept, never thrown away');
    // Asked again: nothing more moves, nothing breaks.
    const again = await join(first.id, [{ delivery_nos: [no], missing: [2], of: 2 }]);
    assert.deepEqual(again.body.moved, []);
  });

  it('either set first: the one with page 2 opened, page 1 comes to it', async () => {
    const no = nextNo();
    const first = await setOf([{ no, page: 1, of: 2 }], { minutesAgo: 1 });
    const second = await setOf([{ no, page: 2, of: 2 }], { hold: 'dev-reviewing-1' });
    const r = await join(second.id, [{ delivery_nos: [no], missing: [1], of: 2 }]);
    assert.deepEqual(r.body.moved.map((m) => [m.photo_id, m.page, m.from.id]), [[first.photos[0], 1, first.id]]);
    assert.equal(await listed(first.id), null);
  });

  it('a set this device holds itself may give its page; the set keeps its other photos and its count comes down', async () => {
    const no = nextNo();
    const other = nextNo();
    const first = await setOf([{ no: other, page: 1, of: 1 }, { no, page: 1, of: 2 }], { hold: 'dev-reviewing-1', minutesAgo: 1 });
    const second = await setOf([{ no, page: 2, of: 2 }], { hold: 'dev-reviewing-1' });
    const r = await join(second.id, [{ delivery_nos: [no], missing: [1], of: 2 }]);
    assert.deepEqual(r.body.moved.map((m) => [m.photo_id, m.from.closed]), [[first.photos[1], false]]);
    const left = await listed(first.id);
    assert.deepEqual(left.photos.map((p) => p.id), [first.photos[0]]);
    assert.equal(left.photo_count, 1);
    assert.equal(left.arriving, false);
  });

  it('never from a set another device holds: nothing moves', async () => {
    const no = nextNo();
    const first = await setOf([{ no, page: 1, of: 2 }], { hold: 'dev-reviewing-1', minutesAgo: 1 });
    const second = await setOf([{ no, page: 2, of: 2 }], { hold: 'dev-someone-else' });
    const r = await join(first.id, [{ delivery_nos: [no], missing: [2], of: 2 }]);
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.moved, []);
    assert.deepEqual((await listed(second.id)).photos.map((p) => p.id), second.photos, 'its page stays where it is');
  });

  it('this set held by another device: refused, nothing moves', async () => {
    const no = nextNo();
    const first = await setOf([{ no, page: 1, of: 2 }], { hold: 'dev-someone-else', minutesAgo: 1 });
    const second = await setOf([{ no, page: 2, of: 2 }]);
    const r = await join(first.id, [{ delivery_nos: [no], missing: [2], of: 2 }]);
    assert.equal(r.status, 409);
    assert.equal(r.body.code, 'held');
    assert.deepEqual((await listed(second.id)).photos.map((p) => p.id), second.photos);
  });

  it('another Delivery No, another page or another "of": nothing moves', async () => {
    const no = nextNo();
    const first = await setOf([{ no, page: 1, of: 2 }], { hold: 'dev-reviewing-1', minutesAgo: 1 });
    const second = await setOf([{ no: nextNo(), page: 2, of: 2 }, { no, page: 3, of: 3 }]);
    const r = await join(first.id, [{ delivery_nos: [no], missing: [2], of: 2 }]);
    assert.deepEqual(r.body.moved, []);
    assert.deepEqual(r.body.unread, []);
    assert.equal((await listed(second.id)).photos.length, 2);
  });

  it('the other set not read yet: its photos are named back; once read, the page joins', async () => {
    const no = nextNo();
    const first = await setOf([{ no, page: 1, of: 2 }], { hold: 'dev-reviewing-1', minutesAgo: 1 });
    const second = await setOf([{ no, page: 2, of: 2 }], { read: false });
    const r = await join(first.id, [{ delivery_nos: [no], missing: [2], of: 2 }]);
    assert.deepEqual(r.body.moved, []);
    assert.ok(r.body.unread.some((u) => u.photo_id === second.photos[0] && u.kind === 'page'));
    const read = await call(`/incoming/photos/${second.photos[0]}/reading`, { method: 'POST', body: { kind: 'siv', page_n: 2, page_of: 2 } });
    assert.ok(read.body.reading);
    const after2 = await join(first.id, [{ delivery_nos: [no], missing: [2], of: 2 }]);
    assert.deepEqual(after2.body.moved.map((m) => m.photo_id), second.photos);
  });

  it('a set holding the whole SIV again (photographed twice) keeps its pages', async () => {
    const no = nextNo();
    const first = await setOf([{ no, page: 1, of: 2 }], { hold: 'dev-reviewing-1', minutesAgo: 1 });
    const whole = await setOf([{ no, page: 1, of: 2 }, { no, page: 2, of: 2 }]);
    const r = await join(first.id, [{ delivery_nos: [no], missing: [2], of: 2 }]);
    assert.deepEqual(r.body.moved, []);
    assert.deepEqual((await listed(whole.id)).photos.map((p) => p.id), whole.photos);
  });

  it('a photo the reader already answered (even unusably) is never named back to be read again', async () => {
    const no = nextNo();
    const first = await setOf([{ no, page: 1, of: 2 }], { hold: 'dev-reviewing-1', minutesAgo: 1 });
    const other = await setOf([{ no, page: 2, of: 2 }], { read: false });
    await db.query(
      `INSERT INTO second_reader_calls (photo_id, reader, model, outcome, created_by) VALUES ($1, 'stand-in', 'stand-in', 'unusable', $2)`,
      [other.photos[0], userId]);
    const r = await join(first.id, [{ delivery_nos: [no], missing: [2], of: 2 }]);
    assert.deepEqual(r.body.moved, []);
    assert.ok(!r.body.unread.some((u) => u.photo_id === other.photos[0]), 'not paid for again');
  });

  it('a set still arriving gives nothing', async () => {
    const no = nextNo();
    const first = await setOf([{ no, page: 1, of: 2 }], { hold: 'dev-reviewing-1', minutesAgo: 1 });
    const second = await setOf([{ no, page: 2, of: 2 }]);
    await db.query('UPDATE paper_photo_sets SET photo_count = 3 WHERE id = $1', [second.id]);
    const r = await join(first.id, [{ delivery_nos: [no], missing: [2], of: 2 }]);
    assert.deepEqual(r.body.moved, []);
  });

  it('a closed set refuses; a malformed ask is a 400', async () => {
    const no = nextNo();
    const first = await setOf([{ no, page: 1, of: 2 }], { hold: 'dev-reviewing-1' });
    assert.equal((await call(`/incoming/photo-sets/${first.id}/join-pages`, { method: 'POST', body: { device_key: 'dev-reviewing-1' } })).status, 400);
    await call(`/incoming/photo-sets/${first.id}/close`, { method: 'POST', body: { device_key: 'dev-reviewing-1', how: 'thrown', discard: [] } });
    const r = await join(first.id, [{ delivery_nos: [no], missing: [2], of: 2 }]);
    assert.equal(r.status, 409);
    assert.equal(r.body.code, 'set_closed');
  });
});
