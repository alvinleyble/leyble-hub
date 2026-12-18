// "To enter": one SIV's two pages photographed in two goes — page 1 in the 12:30 photos,
// page 2 in the 12:31 photos (a real case, Dec 16). Opening either set, the page it lacks
// comes into it from the other by itself (pageJoin.js, offline/photoSets.js
// joinMissingPages, web/webSets.js joinWebPages; the server moves it, lib/photoSets.js
// joinPages), and the paper says so once: "Page 2 joined from the 12:31 PM photos."
//
// The server is a stand-in kept in this file: two sets and their photos' second readings.
// Every number is invented.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { __resetMemoryBackend } from '../src/offline/nativeStore.js';
import { findSession, __setPhotoSetIo, deviceKey, joinMissingPages } from '../src/offline/photoSets.js';
import { saveSession } from '../src/offline/paperPhotos.js';
import { newSession, placePage, readWaiting, rebuild, reviewState } from '../src/pages/incoming/photo/photoSession.js';
import { missingPageWants, stillMissing, withJoinedPages } from '../src/pages/incoming/photo/pageJoin.js';
import {
  __clearWebSessions, __setWebSetIo, heldWebSession, joinWebPages, openWebSet, readWaitingWeb,
} from '../src/pages/incoming/photo/web/webSets.js';
import { TRUCK, paperRead, sivPages } from './fixtures/syntheticPapers.mjs';

const clone = (o) => JSON.parse(JSON.stringify(o));
const PHOTO_URL = 'data:image/gif;base64,R0lGODlhAQABAAAAACw=';
const AT_1230 = '2026-12-16T04:30:00.000Z'; // 12:30 PM in Manila
const AT_1231 = '2026-12-16T04:31:00.000Z';

// SIV A has two pages: what the tablet reads off each, and the second reader's reading.
const DOCS = sivPages(TRUCK.sivA).map((p) => paperRead(p));
const READINGS = DOCS.map((d) => { const pg = placePage(d); return { kind: pg.kind, ...clone(pg.placed) }; });

/**
 * The stand-in server: two open sets, page 1 (photo 101) in the 12:30 one and page 2
 * (photo 102) in the 12:31 one, each photo read by the second reader. join-pages moves a
 * photo as the real one does: by its reading's Delivery No and page, never from a set
 * another device holds; a set left empty closes.
 */
function fakeServer({ heldElsewhere = null, noAnswer = false } = {}) {
  const sets = new Map([
    [1, { id: 1, client_key: 'set-1230', taken_at: AT_1230, holder: null, closed: false, photos: [101] }],
    [2, { id: 2, client_key: 'set-1231', taken_at: AT_1231, holder: null, closed: false, photos: [102] }],
  ]);
  if (heldElsewhere) sets.get(heldElsewhere).holder = { device: 'dev-someone-else' };
  const readings = new Map([[101, READINGS[0]], [102, READINGS[1]]]);
  const calls = [];
  const err = (status, data = {}) => Object.assign(new Error(`HTTP ${status}`), { status, data });
  const shape = (s) => ({
    id: s.id, client_key: s.client_key, taken_at: s.taken_at, holder: s.holder, arriving: false, photo_count: s.photos.length,
    photos: s.photos.map((id, i) => ({ id, order: i + 1, kind: 'siv', added_at: s.taken_at, removed_at: null })),
  });
  return {
    sets, calls,
    async request(path, opts = {}) {
      const body = typeof opts.body === 'string' ? JSON.parse(opts.body) : null;
      calls.push({ path, body });
      let m = /^\/incoming\/photo-sets\/(\d+)\/hold$/.exec(path);
      if (m) {
        const s = sets.get(Number(m[1]));
        if (s.holder && s.holder.device !== body.device_key) throw err(409, { code: 'held', holder: s.holder });
        s.holder = { device: body.device_key };
        return { set: shape(s) };
      }
      m = /^\/incoming\/photo-sets\/(\d+)\/join-pages$/.exec(path);
      if (m) {
        const target = sets.get(Number(m[1]));
        if (target.holder && target.holder.device !== body.device_key) throw err(409, { code: 'held' });
        const moved = [];
        for (const w of body.wants) {
          for (const n of w.missing) {
            for (const s of sets.values()) {
              if (s === target || s.closed || (s.holder && s.holder.device !== body.device_key)) continue;
              const hit = s.photos.find((id) => w.delivery_nos.includes(readings.get(id)?.header.delivery_no)
                && readings.get(id)?.header.page?.n === n);
              if (!hit) continue;
              s.photos = s.photos.filter((id) => id !== hit);
              target.photos.push(hit);
              if (!s.photos.length) s.closed = true;
              moved.push({ photo_id: hit, page: n, of: w.of, delivery_no: readings.get(hit).header.delivery_no,
                from: { id: s.id, client_key: s.client_key, taken_at: s.taken_at, closed: s.closed } });
            }
          }
        }
        // The server moved it, but the answer never came back (the line dropped, or 15 s went by).
        if (noAnswer) throw new TypeError('Failed to fetch');
        return { set: shape(target), moved, unread: [] };
      }
      m = /^\/incoming\/photos\/(\d+)\/reading$/.exec(path);
      if (m) return { photo_id: Number(m[1]), reading: readings.get(Number(m[1])) };
      m = /^\/incoming\/photos\/(\d+)$/.exec(path);
      if (m) return new Blob([`bytes-${m[1]}`], { type: 'image/jpeg' });
      throw err(404);
    },
  };
}

let saved = 0;
beforeEach(async () => {
  await __resetMemoryBackend();
  __clearWebSessions();
});
afterEach(() => { __setPhotoSetIo(null); __setWebSetIo(null); });

// ── The tablet ──────────────────────────────────────────────────────────────

/** A set opened here, read on the device: its one page, read. */
async function tabletSession(key, id, photoId, doc, takenAt) {
  const s = rebuild({
    ...newSession(null), set: { key, id }, created_at: takenAt, day: '2026-12-02',
    pages: [{ id: `pg-${key}`, source: 'set', photo: { path: `/f/${key}.jpg`, url: PHOTO_URL }, photo_id: photoId,
      added_at: takenAt, ...placePage(doc) }],
  });
  return saveSession(s);
}

function tabletIo(server) {
  __setPhotoSetIo({
    request: server.request,
    online: () => true,
    savePhoto: async () => { saved += 1; return { id: `dl${saved}`, path: `/f/dl${saved}.jpg`, url: PHOTO_URL }; },
    removeFile: async () => {},
  });
}

/** Open one set and do what the screen does: ask for the missing page, add it, read it. */
async function openOnTablet(session, docOf) {
  const wants = missingPageWants(session);
  assert.equal(wants.length, 1, 'one SIV with a page missing');
  const out = await joinMissingPages(session, wants);
  let s = withJoinedPages(session, out.joined);
  const io = { get: () => s, update: async (fn) => { s = fn(s); return s; } };
  await readWaiting(io, { read: async () => docOf });
  return s;
}

const joinedMark = (st) => st.view[0].marks.find((m) => m.id === 'info:joined');

test('tablet: the 12:30 photos opened first — page 2 comes from the 12:31 photos, read, and the SIV is whole', async () => {
  const server = fakeServer();
  tabletIo(server);
  await server.request(`/incoming/photo-sets/1/hold`, { method: 'POST', body: JSON.stringify({ device_key: await deviceKey() }) });
  const a = await tabletSession('set-1230', 1, 101, DOCS[0], AT_1230);
  assert.ok(reviewState(a).view[0].marks.some((m) => m.id === 'pages:missing'), 'page 2 is not here, as today');

  const s = await openOnTablet(a, DOCS[1]);
  const st = reviewState(s);
  assert.equal(st.view.length, 1, 'one SIV');
  assert.deepEqual(st.view[0].paper.pages.map((p) => `${p.n} of ${p.of}`), ['1 of 2', '2 of 2']);
  assert.ok(!st.view[0].marks.some((m) => m.id === 'pages:missing'), 'no page missing');
  assert.equal(joinedMark(st).text, 'Page 2 joined from the 12:31 PM photos.');
  assert.equal(joinedMark(st).level, 'info', 'said, nothing to do');
  assert.deepEqual(server.sets.get(1).photos, [101, 102], 'the photo moved on the server');
  assert.equal(server.sets.get(2).closed, true, 'the set it left, empty, leaves "To enter"');
});

test('tablet: the 12:31 photos opened first — page 1 comes from the 12:30 photos, and leaves its session here too', async () => {
  const server = fakeServer();
  tabletIo(server);
  // This tablet opened the 12:30 photos before: it holds them, with a session of its own.
  const dev = await deviceKey();
  await server.request(`/incoming/photo-sets/1/hold`, { method: 'POST', body: JSON.stringify({ device_key: dev }) });
  await tabletSession('set-1230', 1, 101, DOCS[0], AT_1230);
  await server.request(`/incoming/photo-sets/2/hold`, { method: 'POST', body: JSON.stringify({ device_key: dev }) });
  const b = await tabletSession('set-1231', 2, 102, DOCS[1], AT_1231);

  const s = await openOnTablet(b, DOCS[0]);
  const st = reviewState(s);
  assert.equal(st.view.length, 1);
  assert.deepEqual(st.view[0].paper.pages.map((p) => p.n), [1, 2]);
  assert.equal(joinedMark(st).text, 'Page 1 joined from the 12:30 PM photos.');
  assert.equal(await findSession('set-1230'), null, 'the 12:30 session had only that page: it went with it');
});

test('tablet: the other set is held by another device — nothing moves, the page is still not here', async () => {
  const server = fakeServer({ heldElsewhere: 2 });
  tabletIo(server);
  const a = await tabletSession('set-1230', 1, 101, DOCS[0], AT_1230);
  const out = await joinMissingPages(a, missingPageWants(a));
  assert.deepEqual(out.joined, []);
  const st = reviewState(withJoinedPages(a, out.joined));
  assert.ok(st.view[0].marks.some((m) => m.id === 'pages:missing'));
  assert.equal(joinedMark(st), undefined);
});

// ── The website ─────────────────────────────────────────────────────────────

/** Open a set on the website and do what its screen does: read, ask for the missing page, add it, read it. */
async function openOnWebsite(server, set) {
  __setWebSetIo({ request: server.request, device: async () => 'web-browser-1' });
  const opened = await openWebSet(set);
  let s = opened.session;
  const screen = { get: () => s, update: async (fn) => { s = fn(s); return s; } };
  await readWaitingWeb(screen);
  const wants = missingPageWants(s);
  assert.equal(wants.length, 1, 'one SIV with a page missing');
  const out = await joinWebPages(s, wants);
  s = withJoinedPages(s, out.joined);
  await readWaitingWeb(screen);
  return s;
}

test('website: either set opened first, the other page joins it', async () => {
  for (const [first, other, n, time] of [[1, 2, 2, '12:31 PM'], [2, 1, 1, '12:30 PM']]) {
    __clearWebSessions();
    const server = fakeServer();
    const set = { key: server.sets.get(first).client_key, id: first, arriving: false };
    const s = await openOnWebsite(server, set);
    const st = reviewState(s);
    assert.equal(st.view.length, 1, 'one SIV');
    assert.deepEqual(st.view[0].paper.pages.map((p) => p.n), [1, 2]);
    assert.ok(!st.view[0].marks.some((m) => m.id === 'pages:missing'));
    assert.equal(joinedMark(st).text, `Page ${n} joined from the ${time} photos.`);
    assert.equal(server.sets.get(other).closed, true);
  }
});

test('website: a set open on this page that gives its page loses it from its session too', async () => {
  const server = fakeServer();
  __setWebSetIo({ request: server.request, device: async () => 'web-browser-1' });
  // The 12:31 photos opened first, the page not asked for (as before this change)…
  const b = await openWebSet({ key: 'set-1231', id: 2, arriving: false });
  assert.equal(b.session.pages.length, 1);
  // …then the 12:30 photos: page 2 comes from the 12:31 ones, which this page also holds.
  await openOnWebsite(server, { key: 'set-1230', id: 1, arriving: false });
  assert.equal(heldWebSession('set-1231').pages.length, 0, 'its page left with the photo');
});

test('tablet: the move answered nothing (no answer in time) — the set as the server has it brings the page, and it leaves the other session here', async () => {
  const server = fakeServer({ noAnswer: true });
  tabletIo(server);
  const dev = await deviceKey();
  await server.request(`/incoming/photo-sets/2/hold`, { method: 'POST', body: JSON.stringify({ device_key: dev }) });
  await tabletSession('set-1231', 2, 102, DOCS[1], AT_1231);
  await server.request(`/incoming/photo-sets/1/hold`, { method: 'POST', body: JSON.stringify({ device_key: dev }) });
  const a = await tabletSession('set-1230', 1, 101, DOCS[0], AT_1230);
  const out = await joinMissingPages(a, missingPageWants(a));
  assert.deepEqual(out.joined.map((j) => j.move.photo_id), [102], 'taken in from the set as the server has it');
  assert.equal(await findSession('set-1231'), null, 'never counted again in the set it left');
  let s = withJoinedPages(a, out.joined);
  const io = { get: () => s, update: async (fn) => { s = fn(s); return s; } };
  await readWaiting(io, { read: async () => DOCS[1] });
  const st = reviewState(s);
  assert.deepEqual(st.view[0].paper.pages.map((p) => p.n), [1, 2]);
  assert.equal(joinedMark(st).text, 'A page joined from the other photos.');
});

test('a page still missing after an ask is asked about again; one that joined is not', async () => {
  // Two SIVs here, each missing a page: the answer brought only SIV A's.
  const [a1, a2] = DOCS;
  const b = sivPages({ ...TRUCK.sivA, delivery_no: '800000777', pages: 2 }).map((p) => paperRead(p));
  const pg = (doc, id) => ({ id, source: 'set', photo: { path: `/f/${id}.jpg` }, photo_id: Number(id.slice(1)), ...placePage(doc) });
  const before = rebuild({ ...newSession(null), pages: [pg(a1, 'p1'), pg(b[0], 'p3')] });
  const wants = missingPageWants(before);
  assert.equal(wants.length, 2);
  const after = rebuild({ ...before, pages: [...before.pages, pg(a2, 'p2')] });
  assert.deepEqual(stillMissing(wants, after).map((w) => w.delivery_nos[0]), ['800000777']);
});
