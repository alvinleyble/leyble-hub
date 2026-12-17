// Paper photos kept in R2 (ADR 0026) and "To enter", the photo sets waiting to be
// entered (migration 071): the store's choice of R2 or the database, writes and removals
// in the right order, moving the photos already in the database, the daily job leaving
// R2 photos alone, and the set routes with their one-device hold.
//
// No key and no network: R2 is a stand-in S3 client that keeps objects in a Map. Every
// photo here is a few invented bytes.
const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
const express = require('express');
const cookieParser = require('cookie-parser');
const jwt = require('jsonwebtoken');
const sharp = require('sharp');

process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgresql://localhost/leyble_hub';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret-key-32-chars-minimum!!';

const db = require('../src/db');
const store = require('../src/lib/paperPhotoStore');
const move = require('../src/lib/paperPhotoMove');
const shrink = require('../src/lib/paperPhotoShrink');
const photos = require('../src/lib/paperPhotos');
const paperPhotoRoutes = require('../src/routes/paperPhotos');
const photoSetRoutes = require('../src/routes/photoSets');
const { errorHandler } = require('../src/middleware/errorHandler');

const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
let n = 0;
const fakeBytes = () => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), crypto.randomBytes(64), Buffer.from(`r2-${Date.now()}-${n += 1}`)]);

/** A stand-in for the S3 client: objects in a Map, every call written down. */
function fakeR2() {
  const objects = new Map();
  const calls = [];
  const fail = {};
  return {
    objects, calls, fail,
    async send(cmd) {
      const name = cmd.constructor.name;
      const { Key, Body, Bucket } = cmd.input;
      calls.push({ name, Key, Bucket });
      if (fail[name]) throw Object.assign(new Error('stand-in failure'), { name: 'StandInFailure' });
      if (name === 'PutObjectCommand') { objects.set(Key, Buffer.from(Body)); return {}; }
      if (name === 'GetObjectCommand') {
        if (!objects.has(Key)) throw Object.assign(new Error('NoSuchKey'), { name: 'NoSuchKey' });
        const bytes = objects.get(Key);
        return { Body: { transformToByteArray: async () => new Uint8Array(bytes) } };
      }
      if (name === 'DeleteObjectCommand') { objects.delete(Key); return {}; }
      throw new Error(`unexpected ${name}`);
    },
  };
}

const ALL = { R2_ACCOUNT_ID: 'abc123', R2_ACCESS_KEY_ID: 'AKIDSECRETVALUE1', R2_SECRET_ACCESS_KEY: 'very-secret-value-2', R2_BUCKET: 'leyble-hub-photos-test' };

describe('which store: R2 with all four settings, the database with none', () => {
  after(() => store.__useDatabase());

  it('no setting: the database, and nothing of R2 is loaded', () => {
    assert.equal(store.configure({}), 'database');
    assert.equal(store.r2Settings({}), null);
  });

  it('all four: R2', () => {
    assert.equal(store.configure(ALL), 'r2');
    assert.equal(store.mode(), 'r2');
  });

  it('some but not all: a clear error naming the missing settings, and never a value', () => {
    const { R2_BUCKET: _b, R2_SECRET_ACCESS_KEY: _s, ...partial } = ALL;
    assert.throws(() => store.configure(partial), (err) => {
      assert.match(err.message, /R2 is only partly set up \(missing R2_SECRET_ACCESS_KEY, R2_BUCKET\)/);
      for (const v of Object.values(ALL)) assert.ok(!err.message.includes(v), 'no setting value in the message');
      return true;
    });
    assert.throws(() => store.configure({ R2_BUCKET: 'x' }), /missing R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY/);
    assert.throws(() => store.configure({ ...ALL, R2_ACCOUNT_ID: 'not/an id' }), /R2_ACCOUNT_ID is not an account id/);
  });

  it('a blank setting counts as not set', () => {
    assert.equal(store.configure({ R2_ACCOUNT_ID: ' ', R2_BUCKET: '' }), 'database');
  });
});

describe('photos in R2, through the routes, and the photo sets', () => {
  let server;
  let baseUrl;
  let token;
  let userId;
  let r2;
  const photoIds = new Set();
  const setIds = new Set();
  const deliveryIds = new Set();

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

  beforeEach(() => {
    r2 = fakeR2();
    store.__useR2(r2, 'leyble-hub-photos-test');
  });

  after(async () => {
    store.__useDatabase();
    if (server) await new Promise((resolve) => server.close(resolve));
    await db.query('DELETE FROM paper_photo_sets WHERE id = ANY($1::int[])', [[...setIds]]);
    await db.query('DELETE FROM paper_photos WHERE id = ANY($1::int[])', [[...photoIds]]);
    await db.query('DELETE FROM supplier_deliveries WHERE id = ANY($1::int[])', [[...deliveryIds]]);
  });

  async function call(p, { method = 'GET', body, raw } = {}) {
    const res = await fetch(`${baseUrl}${p}`, {
      method,
      headers: { 'Content-Type': raw ? 'image/jpeg' : 'application/json', Authorization: `Bearer ${token}` },
      body: raw || (body === undefined ? undefined : JSON.stringify(body)),
    });
    const ct = res.headers.get('content-type') || '';
    return { status: res.status, body: ct.includes('application/json') ? await res.json() : Buffer.from(await res.arrayBuffer()), headers: res.headers };
  }
  const upload = async (bytes, q = 'kind=siv') => {
    const r = await call(`/incoming/photos?${q}`, { method: 'POST', raw: bytes });
    if (r.body?.id) photoIds.add(r.body.id);
    return r;
  };
  const row = async (id) => (await db.query('SELECT * FROM paper_photos WHERE id = $1', [id])).rows[0];
  const dbBytes = async (id) => (await db.query('SELECT bytes FROM paper_photo_bytes WHERE photo_id = $1', [id])).rows[0]?.bytes || null;
  const newSet = async (over = {}) => {
    const r = await call('/incoming/photo-sets', { method: 'POST', body: { client_key: `set-${crypto.randomUUID()}`, taken_at: new Date().toISOString(), ...over } });
    if (r.body?.set?.id) setIds.add(r.body.set.id);
    return r;
  };

  it('a new photo goes to R2 under its SHA-256, the row only after it, and none of it into the database', async () => {
    const bytes = fakeBytes();
    const r = await upload(bytes);
    assert.equal(r.status, 201);
    const p = await row(r.body.id);
    assert.equal(p.store_key, `paper-photos/${sha(bytes)}`, 'a key nobody can guess without the photo');
    assert.ok(r2.objects.get(p.store_key).equals(bytes));
    assert.equal(await dbBytes(r.body.id), null, 'no copy in the database');
    assert.deepEqual(r2.calls.map((c) => c.name), ['PutObjectCommand']);
    assert.equal(r2.calls[0].Bucket, 'leyble-hub-photos-test');
    const got = await call(`/incoming/photos/${r.body.id}`);
    assert.equal(got.status, 200);
    assert.ok(got.body.equals(bytes), 'viewing reads it back from R2, unchanged');
  });

  it('R2 refusing the upload keeps no row at all', async () => {
    r2.fail.PutObjectCommand = true;
    const bytes = fakeBytes();
    const r = await upload(bytes);
    assert.equal(r.status, 500);
    const { rows } = await db.query('SELECT id FROM paper_photos WHERE sha256 = $1', [sha(bytes)]);
    assert.equal(rows.length, 0);
  });

  it('a thumbnail is made from the R2 copy, never kept', async () => {
    const big = await sharp({ create: { width: 1200, height: 800, channels: 3, background: '#cccccc' } }).jpeg().toBuffer();
    const r = await upload(big);
    const t = await call(`/incoming/photos/${r.body.id}?size=thumb`);
    assert.equal(t.status, 200);
    const m = await sharp(t.body).metadata();
    assert.equal(Math.max(m.width, m.height), 320);
    assert.equal(r2.objects.size, 1, 'nothing more kept');
  });

  it('throwing a photo away deletes its R2 object first; if that fails the row stays', async () => {
    const a = await upload(fakeBytes());
    const key = (await row(a.body.id)).store_key;
    r2.fail.DeleteObjectCommand = true;
    const refused = await call(`/incoming/photos/${a.body.id}`, { method: 'DELETE' });
    assert.equal(refused.status, 500);
    assert.ok(await row(a.body.id), 'the row stays when R2 could not delete');
    delete r2.fail.DeleteObjectCommand;
    const ok = await call(`/incoming/photos/${a.body.id}`, { method: 'DELETE' });
    assert.deepEqual(ok.body, { discarded: true });
    assert.equal(r2.objects.has(key), false);
    assert.equal(await row(a.body.id), undefined);
  });

  it('the daily job never shrinks or removes a photo in R2, and does not run with R2 set up', async () => {
    const big = await sharp({ create: { width: 2400, height: 1800, channels: 3, background: '#dddddd' } }).jpeg().toBuffer();
    const r = await upload(big);
    await db.query(`UPDATE paper_photos SET created_at = NOW() - INTERVAL '40 days' WHERE id = $1`, [r.body.id]);
    const far = new Date(Date.now() + 30 * 86400000);
    assert.ok(!(await shrink.photosToRemove(db, { now: far })).includes(r.body.id));
    assert.ok(!(await shrink.photosToShrink(db, { now: far })).includes(r.body.id));
    assert.deepEqual(await shrink.removePhoto(db, r.body.id, { now: far }), { id: r.body.id, outcome: 'skipped' });
    const p = await row(r.body.id);
    assert.equal(p.removed_at, null);
    assert.equal(p.shrink_state, null);
    assert.ok(r2.objects.get(p.store_key).equals(big), 'full size, as taken');
    let ran = false;
    const stop = shrink.startPhotoShrink(db, { storeMode: 'r2', firstDelayMs: 1, job: async () => { ran = true; return {}; } });
    await new Promise((resolve) => setTimeout(resolve, 20));
    stop();
    assert.equal(ran, false, 'not started at all');
  });

  it('the photos already in the database move to R2, each checked first; a bad copy keeps its database bytes', async () => {
    store.__useDatabase();
    const a = await upload(fakeBytes());
    const b = await upload(fakeBytes());
    const gone = await upload(fakeBytes());
    await db.query('UPDATE paper_photos SET removed_at = NOW() WHERE id = $1', [gone.body.id]);
    await db.query('DELETE FROM paper_photo_bytes WHERE photo_id = $1', [gone.body.id]);
    const aBytes = await dbBytes(a.body.id);
    const bBytes = await dbBytes(b.body.id);
    assert.ok(aBytes && bBytes && (await row(a.body.id)).store_key === null, 'kept in the database first');

    store.__useR2(r2);
    // The copy of b is spoiled between upload and read-back: b stays in the database.
    const spoil = { afterPut: async (id, key) => { if (id === b.body.id) r2.objects.set(key, Buffer.from('spoiled')); } };
    const t1 = await move.runMove(db, { hooks: spoil, pauseMs: 0 });
    assert.ok(t1.moved >= 1);
    assert.ok(t1.failed >= 1);
    const pa = await row(a.body.id);
    assert.equal(pa.store_key, `paper-photos/${pa.sha256}`);
    assert.equal(await dbBytes(a.body.id), null, 'database copy cleared once R2 has it');
    assert.ok(r2.objects.get(pa.store_key).equals(aBytes));
    assert.equal((await row(b.body.id)).store_key, null, 'a copy that did not match: still in the database');
    assert.ok((await dbBytes(b.body.id)).equals(bBytes));

    // Run again (a restart): b moves now; a is not touched twice; the removed one never.
    r2.calls.length = 0;
    const t2 = await move.runMove(db, { pauseMs: 0 });
    assert.ok(t2.failed === 0);
    assert.ok(r2.objects.get((await row(b.body.id)).store_key).equals(bBytes));
    assert.ok(!r2.calls.some((c) => c.Key === pa.store_key), 'a photo moved is not moved again');
    assert.equal((await row(gone.body.id)).store_key, null, 'a removed photo has nothing to move');
    assert.ok(!(await move.photosToMove(db)).some((id) => [a.body.id, b.body.id].includes(id)));
    const got = await call(`/incoming/photos/${b.body.id}`);
    assert.ok(got.body.equals(bBytes), 'served from R2 after the move');
  });

  it('a photo shrunk in the database moves as it is', async () => {
    store.__useDatabase();
    const a = await upload(fakeBytes());
    const smaller = Buffer.from('a smaller copy');
    await db.query('UPDATE paper_photo_bytes SET bytes = $2 WHERE photo_id = $1', [a.body.id, smaller]);
    await db.query(`UPDATE paper_photos SET shrink_state = 'shrunk' WHERE id = $1`, [a.body.id]);
    store.__useR2(r2);
    await move.movePhoto(db, a.body.id);
    assert.ok(r2.objects.get((await row(a.body.id)).store_key).equals(smaller));
  });

  it('nothing moves on the database store', async () => {
    store.__useDatabase();
    assert.deepEqual(await move.runMove(db, { pauseMs: 0 }), { moved: 0, skipped: 0, failed: 0 });
  });

  // ── "To enter" ────────────────────────────────────────────────────────────

  it('a set is started once per client key, takes its photos in order as unread pages, and is listed', async () => {
    const key = `set-${crypto.randomUUID()}`;
    const first = await newSet({ client_key: key, taken_at: '2026-12-15T01:00:00Z' });
    assert.equal(first.status, 201);
    const again = await newSet({ client_key: key, taken_at: '2026-12-16T01:00:00Z' });
    assert.equal(again.status, 200);
    assert.equal(again.body.set.id, first.body.set.id, 'a retry answers the same set');
    const id = first.body.set.id;
    const p2 = await upload(fakeBytes(), `kind=page&set_id=${id}&set_order=2`);
    const p1 = await upload(fakeBytes(), `kind=page&set_id=${id}&set_order=1`);
    assert.equal(p1.status, 201);
    const list = await call('/incoming/photo-sets');
    assert.equal(list.body.kept_for_years, true, 'R2: kept for years');
    const mine = list.body.sets.find((s) => s.id === id);
    assert.deepEqual(mine.photos.map((p) => p.id), [p1.body.id, p2.body.id], 'in the order taken');
    assert.ok(mine.photos.every((p) => p.kind === 'page'));
    assert.equal(mine.created_by_name, 'Admin');
    assert.equal(new Date(mine.taken_at).toISOString(), '2026-12-15T01:00:00.000Z');
    assert.equal(mine.holder, null);
    const future = await newSet({ taken_at: '2099-01-01T00:00:00Z' });
    assert.ok(new Date(future.body.set.taken_at) <= new Date(), 'a device clock ahead is clamped to now');
  });

  it('a set is still arriving until as many photos as its device said are in it; the count is said again when it changes', async () => {
    const key = `set-${crypto.randomUUID()}`;
    const made = await newSet({ client_key: key, photo_count: 2 });
    const id = made.body.set.id;
    assert.equal(made.body.set.photo_count, 2);
    assert.equal(made.body.set.arriving, true, 'none of the 2 in yet');
    await upload(fakeBytes(), `kind=page&set_id=${id}&set_order=1`);
    const listed = async () => (await call('/incoming/photo-sets')).body.sets.find((s) => s.id === id);
    assert.equal((await listed()).arriving, true, '1 of 2: still arriving');
    // One more taken: the device says 3, then sends it.
    assert.equal((await newSet({ client_key: key, photo_count: 3 })).body.set.photo_count, 3);
    await upload(fakeBytes(), `kind=page&set_id=${id}&set_order=2`);
    assert.equal((await listed()).arriving, true, '2 of 3');
    // The screen closed with 2: the set has them all.
    const done = await newSet({ client_key: key, photo_count: 2 });
    assert.equal(done.status, 200);
    assert.equal(done.body.set.id, id);
    const ready = await listed();
    assert.equal(ready.photo_count, 2);
    assert.equal(ready.arriving, false);
    // A retry with no count leaves the one said.
    assert.equal((await newSet({ client_key: key })).body.set.photo_count, 2);
    // An older app says none: the set opens as before.
    const old = await newSet();
    assert.equal(old.body.set.photo_count, null);
    assert.equal(old.body.set.arriving, false);
    for (const bad of [-1, 1.5, '2', 10001]) {
      assert.equal((await newSet({ photo_count: bad })).status, 400, `photo_count ${JSON.stringify(bad)} is refused`);
    }
  });

  it('the website removing a photo of a set lowers its count in the same call; a retry lowers nothing more', async () => {
    const { body: { set } } = await newSet({ photo_count: 3 });
    const a = await upload(fakeBytes(), `kind=page&set_id=${set.id}&set_order=1`);
    const b = await upload(fakeBytes(), `kind=page&set_id=${set.id}&set_order=2`);
    await upload(fakeBytes(), `kind=page&set_id=${set.id}&set_order=3`);
    const listed = async () => (await call('/incoming/photo-sets')).body.sets.find((s) => s.id === set.id);
    assert.equal((await listed()).arriving, false, 'all 3 in');

    const gone = await call(`/incoming/photos/${b.body.id}?set_count=lower`, { method: 'DELETE' });
    assert.deepEqual(gone.body, { discarded: true });
    let now = await listed();
    assert.equal(now.photo_count, 2, 'the count came down with the photo');
    assert.equal(now.photos.length, 2);
    assert.equal(now.arriving, false, 'never left reading as still arriving');

    // The same removal again (its first answer lost): nothing more changes.
    const again = await call(`/incoming/photos/${b.body.id}?set_count=lower`, { method: 'DELETE' });
    assert.deepEqual(again.body, { discarded: false });
    now = await listed();
    assert.equal(now.photo_count, 2);
    assert.equal(now.arriving, false);

    // A photo an SIV holds is kept, and so is the count.
    const { rows: [siv] } = await db.query(
      `INSERT INTO supplier_deliveries (supplier_name, received_at) VALUES ('Stand-in supplier', NOW()) RETURNING id`);
    deliveryIds.add(siv.id);
    await db.query('UPDATE paper_photos SET delivery_id = $2 WHERE id = $1', [a.body.id, siv.id]);
    assert.deepEqual((await call(`/incoming/photos/${a.body.id}?set_count=lower`, { method: 'DELETE' })).body, { discarded: false });
    assert.equal((await listed()).photo_count, 2);
    await db.query('UPDATE paper_photos SET delivery_id = NULL WHERE id = $1', [a.body.id]);
  });

  it('the website removing a photo leaves a closed set and a set with no count said as they were', async () => {
    const { body: { set: old } } = await newSet();
    const x = await upload(fakeBytes(), `kind=page&set_id=${old.id}`);
    await call(`/incoming/photos/${x.body.id}?set_count=lower`, { method: 'DELETE' });
    assert.equal((await db.query('SELECT photo_count FROM paper_photo_sets WHERE id = $1', [old.id])).rows[0].photo_count, null);

    const bytes = fakeBytes();
    const { body: { set: open } } = await newSet({ photo_count: 1 });
    const { body: { set: closed } } = await newSet({ photo_count: 1 });
    const y = await upload(bytes, `kind=page&set_id=${open.id}`);
    await upload(bytes, `kind=page&set_id=${closed.id}`);
    await db.query(`UPDATE paper_photo_sets SET closed_at = NOW(), closed_how = 'entered' WHERE id = $1`, [closed.id]);
    await call(`/incoming/photos/${y.body.id}?set_count=lower`, { method: 'DELETE' });
    const counts = (await db.query('SELECT id, photo_count FROM paper_photo_sets WHERE id = ANY($1::int[]) ORDER BY id', [[open.id, closed.id]])).rows;
    assert.deepEqual(counts.map((r) => r.photo_count), [0, 1], 'the open set counts it gone; the closed one is left alone');
  });

  it('a tablet removing a photo (no set_count) leaves the count it said: the set reads as arriving until the retake is in', async () => {
    // The tablet's "+ New SIV" camera: 2 taken and one more coming, so it said 3.
    const { body: { set } } = await newSet({ photo_count: 3 });
    await upload(fakeBytes(), `kind=page&set_id=${set.id}&set_order=1`);
    const b = await upload(fakeBytes(), `kind=page&set_id=${set.id}&set_order=2`);
    const listed = async () => (await call('/incoming/photo-sets')).body.sets.find((s) => s.id === set.id);
    assert.equal((await listed()).arriving, true, '2 of 3');

    // B was blurry: the tablet throws it away and retakes it. Its count is still 3.
    assert.deepEqual((await call(`/incoming/photos/${b.body.id}`, { method: 'DELETE' })).body, { discarded: true });
    let now = await listed();
    assert.equal(now.photo_count, 3, 'the count is the tablet\'s to say');
    assert.equal(now.photos.length, 1);
    await upload(fakeBytes(), `kind=page&set_id=${set.id}&set_order=3`);
    now = await listed();
    assert.equal(now.photos.length, 2);
    assert.equal(now.arriving, true, 'one still to come: never read as complete while being photographed');
  });

  it('one device holds a set; another is refused until it takes it over, and the first one then cannot close it', async () => {
    const { body: { set } } = await newSet();
    const a = await call(`/incoming/photo-sets/${set.id}/hold`, { method: 'POST', body: { device_key: 'device-aaaaaaaa' } });
    assert.equal(a.status, 200);
    assert.equal(a.body.set.holder.device, 'device-aaaaaaaa');
    const againA = await call(`/incoming/photo-sets/${set.id}/hold`, { method: 'POST', body: { device_key: 'device-aaaaaaaa' } });
    assert.equal(againA.status, 200, 'the holder opening it again is fine');
    const b = await call(`/incoming/photo-sets/${set.id}/hold`, { method: 'POST', body: { device_key: 'device-bbbbbbbb' } });
    assert.equal(b.status, 409);
    assert.equal(b.body.code, 'held');
    assert.equal(b.body.holder.by_name, 'Admin');
    const take = await call(`/incoming/photo-sets/${set.id}/hold`, { method: 'POST', body: { device_key: 'device-bbbbbbbb', take_over: true } });
    assert.equal(take.status, 200);
    assert.equal(take.body.set.holder.device, 'device-bbbbbbbb');
    const lateA = await call(`/incoming/photo-sets/${set.id}/close`, { method: 'POST', body: { device_key: 'device-aaaaaaaa', how: 'entered' } });
    assert.equal(lateA.status, 409);
    assert.equal(lateA.body.code, 'held');
    const done = await call(`/incoming/photo-sets/${set.id}/close`, { method: 'POST', body: { device_key: 'device-bbbbbbbb', how: 'entered' } });
    assert.equal(done.status, 200);
    assert.equal(done.body.set.closed_how, 'entered');
    const list = await call('/incoming/photo-sets');
    assert.ok(!list.body.sets.some((s) => s.id === set.id), 'a closed set leaves "To enter"');
    const closedHold = await call(`/incoming/photo-sets/${set.id}/hold`, { method: 'POST', body: { device_key: 'device-bbbbbbbb' } });
    assert.equal(closedHold.body.code, 'set_closed');
    const late = await upload(fakeBytes(), `kind=page&set_id=${set.id}`);
    assert.equal(late.status, 409, 'no photo is kept for a closed set');
    assert.equal(late.body.code, 'set_closed');
    const again = await call(`/incoming/photo-sets/${set.id}/close`, { method: 'POST', body: { device_key: 'device-bbbbbbbb', how: 'entered' } });
    assert.equal(again.status, 200, 'closing again is a no-op');
  });

  it('entered: only the photos listed and held by nothing go; thrown with no list: every photo nothing holds goes', async () => {
    const { body: { set } } = await newSet();
    const kept = await upload(fakeBytes(), `kind=page&set_id=${set.id}&set_order=1`);
    const dropped = await upload(fakeBytes(), `kind=page&set_id=${set.id}&set_order=2`);
    const linked = await upload(fakeBytes(), `kind=page&set_id=${set.id}&set_order=3`);
    const { rows: [t] } = await db.query(`INSERT INTO supplier_deliveries (supplier_name, received_at) VALUES ('Coca-Cola', NOW()) RETURNING id`);
    deliveryIds.add(t.id);
    const client = await db.connect();
    try {
      await photos.linkPhotos(client, { deliveryId: t.id, photoIds: [linked.body.id] });
    } finally { client.release(); }
    assert.equal((await row(linked.body.id)).kind, 'siv', 'linked as an SIV page: no longer an unread page');
    const keyDropped = (await row(dropped.body.id)).store_key;
    const out = await call(`/incoming/photo-sets/${set.id}/close`, {
      method: 'POST', body: { device_key: 'device-cccccccc', how: 'entered', discard: [dropped.body.id, linked.body.id] },
    });
    assert.equal(out.status, 200);
    assert.equal(out.body.discarded, 1, 'the linked one is kept whatever the list says');
    assert.equal(await row(dropped.body.id), undefined);
    assert.equal(r2.objects.has(keyDropped), false);
    assert.ok(await row(kept.body.id), 'a photo not listed stays');
    assert.ok(await row(linked.body.id));

    const { body: { set: other } } = await newSet();
    const x = await upload(fakeBytes(), `kind=page&set_id=${other.id}`);
    const y = await upload(fakeBytes(), `kind=page&set_id=${other.id}`);
    const thrown = await call(`/incoming/photo-sets/${other.id}/close`, { method: 'POST', body: { device_key: 'device-cccccccc', how: 'thrown' } });
    assert.equal(thrown.body.discarded, 2);
    assert.equal(await row(x.body.id), undefined);
    assert.equal(await row(y.body.id), undefined);
    assert.equal(r2.objects.size, 2, 'in R2: the first set\'s photo not listed, and the linked one');
  });

  it('a photo in two open sets stays while one of them is thrown away', async () => {
    const bytes = fakeBytes();
    const { body: { set: s1 } } = await newSet();
    const { body: { set: s2 } } = await newSet();
    const a = await upload(bytes, `kind=page&set_id=${s1.id}`);
    const b = await upload(bytes, `kind=page&set_id=${s2.id}`);
    assert.equal(a.body.id, b.body.id, 'the same bytes, one photo');
    const out = await call(`/incoming/photo-sets/${s1.id}/close`, { method: 'POST', body: { device_key: 'device-dddddddd', how: 'thrown' } });
    assert.equal(out.body.discarded, 0);
    assert.ok(await row(a.body.id));
  });

  it('a thrown set held by another device is refused', async () => {
    const { body: { set } } = await newSet({ hold_device: 'device-eeeeeeee' });
    assert.equal(set.holder.device, 'device-eeeeeeee', 'started held: a set this device was already reading');
    const out = await call(`/incoming/photo-sets/${set.id}/close`, { method: 'POST', body: { device_key: 'device-ffffffff', how: 'thrown' } });
    assert.equal(out.status, 409);
  });

  it('the device that reads an unread page says what it is; sending it again as an SIV page says so too', async () => {
    const bytes = fakeBytes();
    const p = await upload(bytes, 'kind=page');
    const again = await upload(bytes, 'kind=siv&page_n=1&page_of=2');
    assert.equal(again.body.id, p.body.id);
    const r = await row(p.body.id);
    assert.equal(r.kind, 'siv');
    assert.equal(r.page_n, 1);
    const q = await upload(fakeBytes(), 'kind=page');
    const read = await call(`/incoming/photos/${q.body.id}/reading`, { method: 'POST', body: { kind: 'manifest', page_n: 2, page_of: 2 } });
    assert.equal(read.status, 200);
    assert.equal((await row(q.body.id)).kind, 'manifest');
    const unread = await upload(fakeBytes(), 'kind=page');
    const refused = await call(`/incoming/photos/${unread.body.id}/reading`, { method: 'POST', body: {} });
    assert.equal(refused.status, 400, 'an unread page with no kind is not read');
    const bad = await call('/incoming/photo-sets', { method: 'POST', body: { client_key: 'x' } });
    assert.equal(bad.status, 400);
    assert.equal((await call('/incoming/photo-sets/1/hold', { method: 'POST', body: {} })).status, 400);
    assert.equal((await call('/incoming/photo-sets/999999/hold', { method: 'POST', body: { device_key: 'device-gggggggg' } })).status, 404);
  });

  it('the database store lists kept_for_years false', async () => {
    store.__useDatabase();
    const list = await call('/incoming/photo-sets');
    assert.equal(list.body.kept_for_years, false);
  });
});
