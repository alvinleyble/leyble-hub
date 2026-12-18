// "To enter" read while it waits (offline/readAhead.js) and the papers already entered
// taken out without asking (photo/enteredDuplicates.js): a set whose photos are all in is
// downloaded, read on the tablet and read a second time before anyone opens it, so opening
// it shows the reading at once; a paper that is an SIV already entered, nothing in doubt,
// leaves the set; a set left with nothing leaves "To enter". A set still being sent, held
// by another device, past the reader's monthly limit, or seen with no connection is not
// read ahead, and reads on open as before.
//
// No real reader, no real server: the tablet's reader is a stand-in that answers each
// photo with the reading of a made-up paper (fixtures/syntheticPapers.mjs), and the server
// is a stand-in kept in this file — whose check of the figures is the server's own
// (server/src/lib/enteredDuplicate.js). Every number is invented.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { __resetMemoryBackend } from '../src/offline/nativeStore.js';
import { __clearBackOfficeCache } from '../src/offline/backOfficeCache.js';
import { api } from '../src/api/client.js';
import { listSessions, saveSession } from '../src/offline/paperPhotos.js';
import {
  __setPhotoSetIo, addTakenPhotos, dropEnteredPapers, finishTaking, loadRecord, loadToEnter, newTakenSet, openSet, runPhotoSets,
  throwAwaySet,
} from '../src/offline/photoSets.js';
import { __setSecondReadingIo, loadSeconds, retrySecondReadings, runSecondReadings } from '../src/offline/secondReadings.js';
import { __setReadAheadIo, readAll, readableAhead, runReadAhead } from '../src/offline/readAhead.js';
import { __resetReadAheadStore, listPrepared } from '../src/offline/readAheadStore.js';
import { cleanDuplicates, enteredRemovedWords, paperFigures } from '../src/pages/incoming/photo/enteredDuplicates.js';
import { makeFindDuplicate } from '../src/pages/incoming/findDuplicate.js';
import { addPhotos, placePage, rebuild, removePage, reviewState } from '../src/pages/incoming/photo/photoSession.js';
import { TRUCK, paperRead, sivFigures, sivPages } from './fixtures/syntheticPapers.mjs';
import { render, React, act } from './render.mjs';
import { ToastProvider } from '../src/components/ui/Toast.jsx';

const require = createRequire(import.meta.url);
const { firstDifference } = require('../../server/src/lib/enteredDuplicate.js');
const ToEnterPage = (await import('../src/pages/incoming/ToEnterPage.jsx')).default;

const clone = (o) => JSON.parse(JSON.stringify(o));
const peso = (c) => (c / 100).toFixed(2);

// A second SIV of another truck, not entered anywhere.
const SIV_NEW = { ...TRUCK.sivOther };
// The SIV already entered: TRUCK.sivB.
const SIV_DUP = TRUCK.sivB;

/** The tablet's reading of each page of an SIV. */
const docsOf = (spec) => sivPages(spec).map((p) => paperRead(p));

/** The SIV as the server keeps it once entered (supplier_deliveries with its rows). */
function enteredRow(spec, change = (r) => r) {
  const f = sivFigures(spec);
  const [mm, dd, yyyy] = spec.date.split('/');
  return change({
    id: 7, delivery_no: spec.delivery_no, order_no: spec.order_no, load_no: spec.load_no,
    invoice_date: `${yyyy}-${mm}-${dd}`, payment_terms_days: spec.terms,
    printed_total: peso(f.total), containers_amount: peso(f.containers),
    items: spec.items.map((i) => ({ article_no: i.article, cases: i.cases, unit_price: i.price, discount_per_case: i.disc ?? null })),
    empties: (spec.empties || []).map((e) => ({ code: e.code, delivered: e.del, returned: e.ret, deposit_per_case: e.deposit })),
  });
}

/**
 * The stand-in server: open sets of photos, each photo with the made-up paper behind it,
 * the second reader (answering what `readings` says for a photo, else the tablet's own
 * reading), and the SIVs entered.
 */
function fakeServer() {
  const sets = new Map();
  const photos = new Map(); // id → { doc }
  const readings = new Map(); // photo id → { reading } | { no_reading }
  const readCalls = [];
  const calls = [];
  const entered = new Map(); // delivery no → row
  let nextSet = 1;
  let nextPhoto = 500;
  const err = (status, data = {}) => Object.assign(new Error(data.error || `HTTP ${status}`), { status, data });
  const shape = (s) => ({
    id: s.id, client_key: s.client_key, taken_at: s.taken_at, created_by_name: 'Josie',
    holder: s.holder || null, closed_at: s.closed_at || null, photo_count: s.photo_count ?? null,
    arriving: s.photo_count != null && s.pages.length < s.photo_count,
    entered_removed: s.entered_removed || 0,
    photos: s.pages.map((id, i) => ({ id, order: i + 1, kind: 'page', added_at: s.taken_at, removed_at: null })),
  });
  const server = {
    sets, photos, readings, readCalls, calls, entered, online: true,
    // Photos kept with no set (POST /incoming/photos with no set_id), and what a photo
    // sent into a set shows, by its place in the set.
    strays: [], uploadDocs: [], failUploads: false,
    /** A set of these pages (tablet readings), all its photos in. */
    addSet(docs, over = {}) {
      const s = {
        id: nextSet++, client_key: `set-key-${nextSet}-abcdef`, taken_at: new Date().toISOString(), pages: [],
        photo_count: docs.length, ...over,
      };
      for (const doc of docs) {
        const id = nextPhoto++;
        photos.set(id, { doc });
        s.pages.push(id);
      }
      sets.set(s.id, s);
      return s;
    },
    list() { return { sets: [...sets.values()].filter((s) => !s.closed_at).map(shape), kept_for_years: true }; },
    async request(path, opts = {}) {
      const method = opts.method || 'GET';
      const body = typeof opts.body === 'string' ? JSON.parse(opts.body) : null;
      calls.push({ method, path, body, timeoutMs: opts.timeoutMs });
      if (!server.online) throw new TypeError('Failed to fetch');
      const url = new URL(path, 'http://x');
      if (method === 'GET' && url.pathname === '/incoming/photo-sets') return server.list();
      // A set started, or its photo count said again (lib/photoSets.js startSet).
      if (method === 'POST' && url.pathname === '/incoming/photo-sets') {
        let s = [...sets.values()].find((x) => x.client_key === body.client_key);
        if (!s) {
          s = { id: nextSet++, client_key: body.client_key, taken_at: body.taken_at, pages: [], photo_count: body.photo_count ?? null };
          if (body.hold_device) s.holder = { device: body.hold_device, by_name: 'Josie' };
          sets.set(s.id, s);
        } else if (body.photo_count != null && !s.closed_at) {
          s.photo_count = body.photo_count;
        }
        return { set: shape(s) };
      }
      // A photo kept: into a set, or (no set_id) on its own.
      if (method === 'POST' && url.pathname === '/incoming/photos') {
        if (server.failUploads) throw err(500);
        const setId = url.searchParams.get('set_id');
        const id = nextPhoto++;
        if (!setId) {
          photos.set(id, { doc: null });
          server.strays.push(id);
          return { id };
        }
        const s = sets.get(Number(setId));
        if (!s) throw err(404);
        if (s.closed_at) throw err(409, { code: 'set_closed' });
        photos.set(id, { doc: server.uploadDocs[Number(url.searchParams.get('set_order')) - 1] || null });
        s.pages.push(id);
        return { id };
      }
      let m = /^\/incoming\/photos\/(\d+)$/.exec(url.pathname);
      if (m && method === 'GET') {
        if (!photos.has(Number(m[1]))) throw err(404);
        return new Blob([`bytes-${m[1]}`], { type: 'image/jpeg' });
      }
      if (m && method === 'DELETE') { photos.delete(Number(m[1])); return { discarded: 1 }; }
      m = /^\/incoming\/photos\/(\d+)\/reading$/.exec(url.pathname);
      if (m) {
        const id = Number(m[1]);
        if (!photos.has(id)) throw err(404);
        readCalls.push(id);
        const said = readings.get(id);
        if (said?.no_reading) return { photo_id: id, reading: null, no_reading: said.no_reading };
        return { photo_id: id, reading: said?.reading || clone(placePage(photos.get(id).doc).placed) };
      }
      m = /^\/incoming\/photo-sets\/(\d+)\/(hold|close|drop-entered)$/.exec(url.pathname);
      if (m) {
        const s = sets.get(Number(m[1]));
        if (!s) throw err(404);
        if (s.closed_at) throw err(409, { code: 'set_closed' });
        if (s.holder && s.holder.device !== body.device_key && !body.take_over) throw err(409, { code: 'held', holder: s.holder });
        if (m[2] === 'hold') { s.holder = { device: body.device_key, by_name: 'Luis' }; return { set: shape(s) }; }
        if (m[2] === 'close') { s.closed_at = new Date().toISOString(); s.closed_how = body.how; return { set: shape(s) }; }
        // drop-entered: never while its photos are not all in, or their count was never said;
        // then the server's own check of the figures, against the SIV entered.
        if (s.photo_count == null || s.pages.length < s.photo_count) throw err(409, { code: 'arriving' });
        const answers = [];
        const gone = [];
        for (const p of body.papers) {
          const row = entered.get(p.figures.delivery_no);
          const why = !row ? 'not_entered' : firstDifference(p.figures, row) ? 'figures_differ' : null;
          if (why) { answers.push({ delivery_no: p.figures.delivery_no, removed: false, why }); continue; }
          gone.push(...p.photo_ids);
          answers.push({ delivery_no: p.figures.delivery_no, removed: true });
        }
        s.pages = s.pages.filter((id) => !gone.includes(id));
        gone.forEach((id) => photos.delete(id));
        s.entered_removed = (s.entered_removed || 0) + answers.filter((a) => a.removed).length;
        s.photo_count = Math.max(s.photo_count - gone.length, 0);
        if (gone.length && !s.pages.length) { s.closed_at = new Date().toISOString(); s.closed_how = 'thrown'; }
        return { set: shape(s), removed: gone, papers: answers, closed: Boolean(s.closed_at) };
      }
      throw err(404);
    },
  };
  return server;
}

let server;
let reads; // the tablet's reads: photo ids
let downloads;
let removed;
let savedGet;
let truckloads;

/** The truckloads as this device holds them: the entered SIV on one. */
const contextNow = () => ({
  truckloads, findDuplicate: makeFindDuplicate(truckloads)(null), arCheck: null, known: new Map(),
});

beforeEach(async () => {
  await __resetMemoryBackend();
  await __clearBackOfficeCache();
  __resetReadAheadStore();
  server = fakeServer();
  reads = [];
  downloads = [];
  removed = [];
  truckloads = [];
  savedGet = api.get;
  api.get = async (path) => {
    if (!server.online) throw new TypeError('Failed to fetch');
    if (path === '/incoming/photo-sets') return server.list();
    return [];
  };
  __setPhotoSetIo({
    request: (...a) => server.request(...a),
    online: () => server.online,
    readBytes: async () => new Blob(['x'], { type: 'image/jpeg' }),
    // A downloaded photo is a file named after the server's photo.
    savePhoto: async (b64) => {
      const id = Number(atob(b64).replace('bytes-', ''));
      downloads.push(id);
      return { id: `f${id}`, path: `/data/files/photos/${id}.jpg`, url: `file:///${id}.jpg`, w: 1800, h: 2600 };
    },
    removeFile: async (path) => { removed.push(path); },
  });
  __setSecondReadingIo({ online: () => server.online, request: (...a) => server.request(...a) });
  __setReadAheadIo({
    online: () => server.online,
    readerAvailable: () => true,
    listSets: () => server.request('/incoming/photo-sets'),
    read: async (path) => {
      const id = Number(/(\d+)\.jpg$/.exec(path)[1]);
      reads.push(id);
      return clone(server.photos.get(id).doc);
    },
    removeFile: async (path) => { removed.push(path); },
    context: async () => contextNow(),
  });
});
afterEach(() => {
  __setPhotoSetIo(null);
  __setSecondReadingIo(null);
  __setReadAheadIo(null);
  api.get = savedGet;
});

/** The entered SIV on this device's list of truckloads, and on the server. */
function enter(spec, change) {
  const row = enteredRow(spec, change);
  server.entered.set(spec.delivery_no, row);
  truckloads = [{ id: 3, status: 'incomplete', received_at: '2026-12-02', sivs: [{ id: row.id, delivery_no: spec.delivery_no, created_at: '2026-12-03T02:00:00Z' }] }];
  return row;
}

const toEnterSet = async (s) => (await loadToEnter()).sets.find((x) => x.id === s.id);

// ── Reading ahead ───────────────────────────────────────────────────────────

test('a set whose photos are all in is read before anyone opens it; opening it shows the reading at once', async () => {
  const s = server.addSet([...docsOf(SIV_NEW), ...docsOf(SIV_DUP)]);
  await runReadAhead();

  assert.deepEqual(downloads.sort(), [...s.pages].sort(), 'every photo downloaded, before anyone opened it');
  assert.deepEqual(reads.sort(), [...s.pages].sort(), 'every page read on the tablet');
  assert.deepEqual(server.readCalls.sort(), [...s.pages].sort(), 'every SIV page read a second time');
  assert.equal(s.holder || null, null, 'held by nobody: any device can still open it');
  const card = await toEnterSet(s);
  assert.equal(card.readAhead, true, 'its card says it is read');
  assert.equal(card.here, false, 'not "Open here": nobody holds it');

  // Opening it: nothing downloaded, nothing read, nothing asked again.
  const before = { downloads: downloads.length, reads: reads.length, second: server.readCalls.length };
  const { sessionId } = await openSet(card);
  assert.ok(sessionId);
  const session = (await listSessions()).find((x) => x.id === sessionId);
  assert.deepEqual(session.pages.map((p) => p.state), ['read', 'read'], 'the reading is there');
  assert.deepEqual(session.pages.map((p) => p.photo_id), s.pages, 'in the order taken');
  assert.equal(downloads.length, before.downloads, 'no photo downloaded on opening');
  assert.equal(reads.length, before.reads, 'no page read on opening');
  const seconds = await loadSeconds();
  assert.ok(session.pages.every((p) => seconds.records.get(p.id)?.state === 'done'), 'the second readings carry over');
  assert.equal(server.readCalls.length, before.second);
  assert.equal((await listPrepared()).length, 0, 'the copy read ahead became the session');
  assert.ok(s.holder, 'opening it holds it, as before');
});

test('a set still being sent by another device is not read until its photos are all in', async () => {
  const s = server.addSet(docsOf(SIV_NEW), { photo_count: 2 });
  await runReadAhead();
  assert.deepEqual(downloads, [], 'nothing downloaded while it is still arriving');
  assert.deepEqual(reads, []);
  assert.equal((await toEnterSet(s)).readAhead, false);

  // Its last photo arrives: now it is read.
  const id = 900;
  server.photos.set(id, { doc: docsOf(SIV_DUP)[0] });
  s.pages.push(id);
  await runReadAhead();
  assert.equal(downloads.length, 2);
  assert.equal((await toEnterSet(s)).readAhead, true);
});

test('a set held by a device, or seen with no connection, or with no tablet reader, is not read ahead', async () => {
  const s = server.addSet(docsOf(SIV_NEW));
  s.holder = { device: 'dev-other-device', by_name: 'Luis' };
  await runReadAhead();
  assert.deepEqual(downloads, [], 'the device entering it reads it itself');

  s.holder = null;
  server.online = false;
  await runReadAhead();
  assert.deepEqual(downloads, [], 'offline: nothing is read ahead, as before');

  server.online = true;
  __setReadAheadIo({ readerAvailable: () => false });
  await runReadAhead();
  assert.deepEqual(downloads, [], 'a browser has no tablet reader: the set reads on open');
  assert.equal(readableAhead({ photos: [{ id: 1 }] }, { record: { photos: [{ state: 'waiting' }] } }), false,
    'a set this device is still sending is not read ahead either');
});

test('the monthly limit reached: the second reading stops, nothing is taken out, and the set reads on open as before', async () => {
  enter(SIV_DUP);
  const s = server.addSet([...docsOf(SIV_DUP)]);
  for (const id of s.pages) server.readings.set(id, { no_reading: 'limit' });
  await runReadAhead();
  assert.equal(downloads.length, 1, 'downloaded and read on the tablet all the same');
  assert.equal(reads.length, 1);
  const seconds = await loadSeconds();
  const [ahead] = await listPrepared();
  assert.equal(seconds.records.get(ahead.pages[0].id).state, 'stopped');
  assert.equal(server.calls.filter((c) => c.path.endsWith('/drop-entered')).length, 0, 'a paper with one reading is never taken out');
  assert.equal((await toEnterSet(s)).readAhead, false, 'not called read: its second reading stopped');
  const { sessionId } = await openSet(await toEnterSet(s));
  const session = (await listSessions()).find((x) => x.id === sessionId);
  assert.equal(session.pages.length, 1, 'the paper is there to review, its reading stopped as it would have');
  assert.equal(s.pages.length, 1);
});

// ── Papers already entered ──────────────────────────────────────────────────

test('a mixed set: the clean duplicate leaves without asking, the new SIV stays', async () => {
  enter(SIV_DUP);
  const s = server.addSet([...docsOf(SIV_NEW), ...docsOf(SIV_DUP)]);
  const [newId, dupId] = s.pages;
  await runReadAhead();

  const drops = server.calls.filter((c) => c.path.endsWith('/drop-entered'));
  assert.equal(drops.length, 1);
  assert.deepEqual(drops[0].body.papers.map((p) => p.photo_ids), [[dupId]], 'only the paper already entered is asked about');
  assert.equal(drops[0].body.papers[0].figures.delivery_no, SIV_DUP.delivery_no);
  assert.deepEqual(s.pages, [newId], 'the server took it out of the set');
  const [ahead] = await listPrepared();
  assert.deepEqual(ahead.pages.map((p) => p.photo_id), [newId], 'its page left the set read here, file and all');
  assert.ok(removed.includes(`/data/files/photos/${dupId}.jpg`));
  assert.deepEqual(ahead.papers.map((p) => p.form.delivery_no), [SIV_NEW.delivery_no], 'no card for it');
  const card = await toEnterSet(s);
  assert.equal(card.enteredRemoved, 1);
  assert.equal(card.readAhead, true);
  assert.equal(enteredRemovedWords(1), '1 SIV already entered was removed.');
  assert.equal(enteredRemovedWords(2), '2 SIVs already entered were removed.');

  // On the card: one quiet line, and the few words that say it is read.
  const r = render(React.createElement(ToastProvider, null, React.createElement(ToEnterPage, { now: new Date() })));
  await act(async () => { await new Promise((res) => setTimeout(res, 80)); });
  const el = r.container.querySelector(`[data-testid="toenter-set"][data-set-key="${s.client_key}"]`);
  assert.equal(el.querySelector('[data-testid="toenter-set-status"]').textContent, 'Read — ready to check');
  assert.equal(el.querySelector('[data-testid="toenter-entered-removed"]').textContent, '1 SIV already entered was removed.');
  r.unmount();
});

test('a set of nothing but clean duplicates leaves "To enter" by itself', async () => {
  enter(SIV_DUP);
  const s = server.addSet(docsOf(SIV_DUP));
  await runReadAhead();
  assert.ok(s.closed_at, 'closed on the server');
  assert.equal(s.closed_how, 'thrown', 'thrown away the way a set is thrown away');
  assert.equal((await listPrepared()).length, 0, 'nothing of it kept here');
  assert.equal(await toEnterSet(s), undefined, 'gone from "To enter"');
});

test('a duplicate with one figure different stays in the review exactly as before', async () => {
  // Entered with 9 cases where the paper prints 8: someone corrected it, or the paper differs.
  enter(SIV_DUP, (row) => ({ ...row, items: row.items.map((i, n) => (n === 1 ? { ...i, cases: 9 } : i)) }));
  const s = server.addSet([...docsOf(SIV_NEW), ...docsOf(SIV_DUP)]);
  await runReadAhead();
  const drops = server.calls.filter((c) => c.path.endsWith('/drop-entered'));
  assert.equal(drops.length, 1, 'asked: nothing on the paper itself is in doubt');
  assert.equal(s.pages.length, 2, 'the server compared the figures and kept it');
  const [ahead] = await listPrepared();
  assert.equal(ahead.pages.length, 2);
  assert.equal((await toEnterSet(s)).enteredRemoved, 0, 'no line');
  // Opened, it is the "Already entered" card it always was.
  const state = reviewState(ahead, contextNow());
  const dup = state.view.find((v) => v.paper.form.delivery_no === SIV_DUP.delivery_no);
  assert.ok(dup.marks.some((m) => m.type === 'duplicate'));
  assert.equal(firstDifference(drops[0].body.papers[0].figures, server.entered.get(SIV_DUP.delivery_no)), 'item 2');
});

test('readers that disagree on the Delivery No: the paper stays, and is never sent to be taken out', async () => {
  enter(SIV_DUP);
  const s = server.addSet(docsOf(SIV_DUP));
  const reading = clone(placePage(docsOf(SIV_DUP)[0]).placed);
  reading.header.delivery_no = SIV_DUP.delivery_no.replace(/2$/, '7');
  server.readings.set(s.pages[0], { reading });
  await runReadAhead();
  assert.equal(server.calls.filter((c) => c.path.endsWith('/drop-entered')).length, 0);
  assert.equal(s.pages.length, 1);
  assert.equal((await listPrepared())[0].pages.length, 1);
});

test('the rule itself: one reading, a number put right, any mark, anything unread — each keeps the paper', async () => {
  enter(SIV_DUP);
  const ctx = contextNow();
  const page = (doc, id) => ({ id, photo: { path: `/p/${id}.jpg` }, photo_id: Number(id.slice(1)), ...placePage(doc), added_at: '2026-12-03T02:00:00Z' });
  const pg = page(docsOf(SIV_DUP)[0], 'p41');
  const records = new Map([[pg.id, { page_id: pg.id, page_kind: 'siv', state: 'done', photo_id: 41, reading: clone(pg.placed) }]]);
  const sessionWith = (pages, recs) => rebuild({ id: 'ps-1', pages, papers: [], setAside: [], days: {}, newKeys: {} }, { records: recs, serverOff: false });
  const found = (session, recs) => cleanDuplicates(session, reviewState(session, ctx), { findDuplicate: ctx.findDuplicate, records: recs });

  const clean = sessionWith([pg], records);
  assert.equal(found(clean, records).length, 1, 'both readers, the same in everything: it goes');
  assert.deepEqual(found(clean, records)[0].figures, paperFigures(clean.papers[0].form));

  // A page joined from another set (pageJoin.js) is a plain note, nothing in doubt: it still goes.
  const joined = { ...clean, joined: [{ pageId: pg.id, photoId: 41, n: 1, from: '2026-12-16T04:31:00.000Z' }] };
  assert.ok(reviewState(joined, ctx).view[0].marks.some((m) => m.type === 'joined'));
  assert.equal(found(joined, records).length, 1, 'a joined page does not keep an entered SIV in the set');

  // The second reading not in yet.
  const waiting = new Map([[pg.id, { ...records.get(pg.id), state: 'waiting', reading: null }]]);
  assert.equal(found(sessionWith([pg], waiting), waiting).length, 0, 'one reading only: it stays');

  // A figure the readers read differently, even one the sums settle.
  const other = clone(pg.placed);
  other.items[0].cases = 7;
  other.items[0].amount = null;
  const differ = new Map([[pg.id, { ...records.get(pg.id), reading: other }]]);
  assert.equal(found(sessionWith([pg], differ), differ).length, 0, 'a reader disagreed: it stays');

  // Not entered anywhere.
  truckloads = [];
  const none = contextNow();
  assert.equal(cleanDuplicates(clean, reviewState(clean, none), { findDuplicate: none.findDuplicate, records }).length, 0);

  // Entered only on this device, waiting to sync: the server cannot compare it yet.
  truckloads = [{ id: 'local-tl', _local: true, status: 'incomplete', received_at: '2026-12-02', sivs: [{ id: 'local-9', _unsynced: true, delivery_no: SIV_DUP.delivery_no }] }];
  const local = contextNow();
  assert.equal(cleanDuplicates(clean, reviewState(clean, local), { findDuplicate: local.findDuplicate, records }).length, 0);
});

test('a set read ahead and then thrown away from "To enter" takes its copy here with it', async () => {
  const s = server.addSet(docsOf(SIV_NEW));
  await runReadAhead();
  assert.equal((await listPrepared()).length, 1);
  await throwAwaySet(await toEnterSet(s));
  assert.equal((await listPrepared()).length, 0);
  assert.ok(removed.includes(`/data/files/photos/${s.pages[0]}.jpg`));
});

test('a set closed elsewhere (entered or thrown away on another device) drops its copy here on the next pass', async () => {
  const s = server.addSet(docsOf(SIV_NEW));
  await runReadAhead();
  assert.equal((await listPrepared()).length, 1);
  s.closed_at = new Date().toISOString();
  await runReadAhead();
  assert.equal((await listPrepared()).length, 0);
});

test('readAll: every page read and every SIV page\'s second reading in', () => {
  const session = { pages: [{ id: 'a', state: 'read', kind: 'siv' }, { id: 'b', state: 'refused' }] };
  assert.equal(readAll(session, { records: new Map([['a', { state: 'done' }]]), serverOff: false }), true);
  assert.equal(readAll(session, { records: new Map([['a', { state: 'stopped' }]]), serverOff: false }), false);
  assert.equal(readAll(session, { records: new Map(), serverOff: true }), true, 'the reader off: the tablet\'s reading is all there is');
  assert.equal(readAll({ pages: [{ id: 'a', state: 'waiting' }] }, { records: new Map(), serverOff: true }), false);
});

// ── A set is only emptied once its photos are all in ────────────────────────

/** The figures of the paper on one page, as the review sends them to be compared. */
function figuresOf(doc) {
  const pg = { id: 'p1', photo: { path: '/p/1.jpg' }, photo_id: 1, ...placePage(doc), added_at: '2026-12-03T02:00:00Z' };
  const records = new Map([[pg.id, { page_id: pg.id, page_kind: 'siv', state: 'done', photo_id: 1, reading: clone(pg.placed) }]]);
  const session = rebuild({ id: 'ps-f', pages: [pg], papers: [], setAside: [], days: {}, newKeys: {} }, { records, serverOff: false });
  return paperFigures(session.papers[0].form);
}
const dropCalls = () => server.calls.filter((c) => c.path.endsWith('/drop-entered'));
const localPhoto = (n) => ({ id: `local-${n}`, path: `/data/files/photos/local-${n}.jpg`, url: `file:///local-${n}.jpg`, w: 1800, h: 2600 });

test('a set this device is still sending is not asked about: nothing is taken out, and the photo still to come is kept', async () => {
  enter(SIV_DUP);
  // Two photos taken here: the first (a paper already entered) goes up, the second does not yet.
  server.uploadDocs = [docsOf(SIV_DUP)[0], docsOf(SIV_NEW)[0]];
  const taken = newTakenSet();
  await addTakenPhotos(taken, [localPhoto(1)]);
  await runPhotoSets();
  server.failUploads = true;
  await addTakenPhotos(taken, [localPhoto(2)]);
  await runPhotoSets();
  await finishTaking(taken);
  await runPhotoSets();
  const rec = await loadRecord(taken.key);
  assert.deepEqual(rec.photos.map((p) => p.state), ['sent', 'waiting'], 'one photo is still to go up');
  const s = server.sets.get(rec.server_id);
  const dupId = s.pages[0];

  // The review of this set, on this device, finds its one uploaded paper already entered.
  const found = [{ photoIds: [dupId], figures: figuresOf(docsOf(SIV_DUP)[0]) }];
  const out = await dropEnteredPapers({ key: taken.key, id: s.id }, found);
  assert.equal(dropCalls().length, 0, 'the server is not asked while a photo of the set waits here');
  assert.equal(out?.sending, true);
  assert.equal(s.closed_at || null, null, 'the set stays open');
  assert.ok(!removed.includes(localPhoto(2).path), 'the photo still to come is kept');

  // Its last photo in: now the paper already entered goes, and the set stays, with the new paper.
  server.failUploads = false;
  await runPhotoSets();
  const after = await dropEnteredPapers({ key: taken.key, id: s.id }, found);
  assert.deepEqual(after.removed, [dupId]);
  assert.equal(after.closed, false);
  assert.equal(s.pages.length, 1, 'the paper not entered yet is still in "To enter"');
});

test('a set whose photo count was never said (an older app) is read ahead, and nothing is asked to be taken out of it', async () => {
  enter(SIV_DUP);
  const s = server.addSet(docsOf(SIV_DUP), { photo_count: null });
  await runReadAhead();
  await runReadAhead();
  assert.equal(downloads.length, 1, 'read ahead as any set');
  assert.equal(dropCalls().length, 0, 'the server would refuse: it cannot know its photos are all in');
  assert.equal(s.pages.length, 1);
  assert.equal(s.closed_at || null, null);
});

// ── The photo count, after papers were taken out ────────────────────────────

test('papers taken out of a set this device holds: its photo count follows, and a photo added after never leaves it "still arriving"', async () => {
  const s = server.addSet([...docsOf(SIV_NEW), ...docsOf(SIV_DUP)]);
  const [, dupId] = s.pages;
  await runReadAhead(); // read while it waits; nothing entered yet, so nothing is taken out
  const { sessionId } = await openSet(await toEnterSet(s));
  await runPhotoSets();
  assert.equal(s.photo_count, 2);

  // The SIV is entered elsewhere meanwhile; the review here takes its paper out, as the screen does.
  enter(SIV_DUP);
  let session = (await listSessions()).find((x) => x.id === sessionId);
  const seconds = await loadSeconds();
  const ctx = contextNow();
  session = rebuild(session, seconds);
  const found = cleanDuplicates(session, reviewState(session, ctx), { findDuplicate: ctx.findDuplicate, records: seconds.records });
  assert.equal(found.length, 1);
  const out = await dropEnteredPapers(session.set, found);
  assert.deepEqual(out.removed, [dupId]);
  session = await removePage(session, session.pages.find((pg) => pg.photo_id === dupId).id, seconds);
  await saveSession(session);
  await runPhotoSets();
  assert.equal(s.photo_count, s.pages.length, 'the count said is the photos the set has');

  // A photo added in the review goes up; the set is whole again once it is in.
  server.uploadDocs = [];
  session = addPhotos(session, [localPhoto(3)], 'gallery');
  await saveSession(session);
  await runPhotoSets();
  assert.equal(s.pages.length, 2, 'the added photo is in');
  assert.equal(s.photo_count, 2, 'and the count said is two, not three');
  assert.equal(server.list().sets.find((x) => x.id === s.id).arriving, false, 'never "still arriving" for good');
});

// ── Opened while it is being read ahead ─────────────────────────────────────

test('a set opened here while a pass is still reading it ahead: the pass stops, and no second copy of it is kept', async () => {
  const s = server.addSet([...docsOf(SIV_NEW), ...docsOf(SIV_DUP)]);
  let letGo;
  const gate = new Promise((res) => { letGo = res; });
  let reading;
  const started = new Promise((res) => { reading = res; });
  __setReadAheadIo({
    read: async (path) => {
      const id = Number(/(\d+)\.jpg$/.exec(path)[1]);
      reads.push(id);
      reading();
      await gate; // the tablet's reader takes its time over the first page
      return clone(server.photos.get(id).doc);
    },
  });
  const pass = runReadAhead();
  await started;
  // Opened here meanwhile: the copy read ahead so far becomes the session.
  const { sessionId } = await openSet({ key: s.client_key, id: s.id, arriving: false });
  assert.ok(sessionId);
  assert.equal((await listPrepared()).length, 0, 'the copy read ahead became the session');
  letGo();
  await pass;
  assert.equal((await listPrepared()).length, 0, 'the pass that was reading it does not keep its copy again');
  const session = (await listSessions()).find((x) => x.id === sessionId);
  assert.equal(session.pages.length, 2, 'the session has the set\'s pages');
  // Entered and closed: the next pass has no copy to throw away, so no file of the session's goes.
  removed.length = 0;
  s.closed_at = new Date().toISOString();
  await runReadAhead();
  assert.deepEqual(removed, [], 'no photo file the session shares is deleted');
});

// ── A photo that left the set is never sent again ───────────────────────────

test('a page read ahead whose photo another device took out: it is not sent again as a photo on its own, and not read again', async () => {
  // The page's file is on this device (it was downloaded to be read ahead).
  __setSecondReadingIo({
    online: () => server.online, request: (...a) => server.request(...a),
    readBytes: async () => new Blob(['x'], { type: 'image/jpeg' }),
  });
  const s = server.addSet([...docsOf(SIV_NEW), ...docsOf(SIV_DUP)]);
  const [, goneId] = s.pages;
  // Its second reading has not come yet: the reader is out of reach for now.
  server.readings.set(goneId, { no_reading: 'unreachable' });
  await runReadAhead();
  const [ahead] = await listPrepared();
  const page = ahead.pages.find((pg) => pg.photo_id === goneId);
  assert.equal((await loadSeconds()).records.get(page.id).state, 'waiting');

  // Another device takes that paper out (already entered there): its photo is gone.
  s.pages = s.pages.filter((id) => id !== goneId);
  s.photo_count = 1;
  server.photos.delete(goneId);
  server.readings.delete(goneId);
  const before = server.readCalls.length;
  await retrySecondReadings([page.id]); // its wait is over
  await runSecondReadings();
  await runSecondReadings();
  const uploads = server.calls.filter((c) => c.method === 'POST' && c.path.startsWith('/incoming/photos?')).map((c) => c.path);
  assert.deepEqual(uploads, [], 'the photo is not sent again');
  assert.deepEqual(server.strays, [], 'no photo is kept on its own');
  assert.equal(server.readCalls.length, before, 'no second reading is paid for again');
  const rec = (await loadSeconds()).records.get(page.id);
  assert.deepEqual([rec.state, rec.why], ['off', 'removed'], 'its record says the photo was removed');
});

// ── What a device reading ahead asks the paid reader ────────────────────────

test('a second reading asked for while reading ahead says so; the one asked for by the set opened here does not', async () => {
  const s = server.addSet(docsOf(SIV_NEW));
  server.readings.set(s.pages[0], { no_reading: 'unusable' });
  await runReadAhead();
  const asks = () => server.calls.filter((c) => /\/reading$/.test(c.path));
  assert.equal(asks().length, 1);
  assert.equal(asks()[0].body.ahead, true, 'read ahead: the server answers a failure it already paid for');
  const [ahead] = await listPrepared();
  assert.equal((await loadSeconds()).records.get(ahead.pages[0].id).state, 'stopped');

  // Opened here; the person taps Try again.
  await openSet(await toEnterSet(s));
  await retrySecondReadings([ahead.pages[0].id]);
  await runSecondReadings();
  assert.equal(asks().length, 2);
  assert.equal(asks()[1].body.ahead, undefined, 'the set opened here asks the reader itself');
});

// ── Asked once ──────────────────────────────────────────────────────────────

test('a paper the server kept is not sent to be taken out again on every pass', async () => {
  enter(SIV_DUP, (row) => ({ ...row, items: row.items.map((i, n) => (n === 1 ? { ...i, cases: 9 } : i)) }));
  const s = server.addSet([...docsOf(SIV_NEW), ...docsOf(SIV_DUP)]);
  await runReadAhead();
  await runReadAhead();
  await runReadAhead();
  assert.equal(dropCalls().length, 1, 'asked once: the server compared the figures and kept it');
  assert.ok(dropCalls()[0].timeoutMs >= 30_000, 'and given longer than the app\'s usual 5 seconds: the server deletes photos while it answers');
  assert.equal(s.pages.length, 2);
  assert.equal((await toEnterSet(s)).readAhead, true, 'and the set is read, ready to check');
});

test('one pass asks for the truckloads and the AR once, however many sets wait', async () => {
  server.addSet(docsOf(SIV_NEW));
  server.addSet(docsOf(SIV_DUP));
  server.addSet(docsOf(TRUCK.sivA));
  let asked = 0;
  __setReadAheadIo({ context: async () => { asked += 1; return contextNow(); } });
  await runReadAhead();
  assert.equal((await listPrepared()).length, 3);
  assert.equal(asked, 1);
});
