// "To enter" on the device (offline/photoSets.js, migration 071): photos taken by
// "+ New SIV" → Camera or Gallery go up one by one as one set, wait here with no
// connection, and leave the device once sent; a set opened on another device is held
// there and downloaded into a read session; a session left by an older build becomes a
// set held here; closing a set sends the photos to throw away and is kept until the
// server has it; a set taken over elsewhere is never confirmed here.
//
// The server is a stand-in kept in this file: sets and photos in Maps. Every photo is a
// few invented bytes.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { __resetMemoryBackend } from '../src/offline/nativeStore.js';
import { __clearBackOfficeCache } from '../src/offline/backOfficeCache.js';
import { api } from '../src/api/client.js';
import { listSessions, loadSession, saveSession } from '../src/offline/paperPhotos.js';
import {
  __setPhotoSetIo, addTakenPhotos, closeSessionSet, finishTaking, listRecords, loadToEnter, newTakenSet,
  dropLostSession, openSet, removeTakenPhoto, runPhotoSets, sessionOffScreen, sessionOnScreen, stillHeld, throwAwaySet,
} from '../src/offline/photoSets.js';
import { removeSession } from '../src/offline/paperPhotos.js';
import { __setSecondReadingIo } from '../src/offline/secondReadings.js';
import { newSession } from '../src/pages/incoming/photo/photoSession.js';
import { render, React, act } from './render.mjs';
import { ToastProvider } from '../src/components/ui/Toast.jsx';

const ToEnterPage = (await import('../src/pages/incoming/ToEnterPage.jsx')).default;
const settle = (ms = 60) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });

let n = 0;
const photo = () => { n += 1; return { id: `f${n}`, path: `/data/files/photos/f${n}.jpg`, url: `file:///f${n}.jpg`, w: 2000, h: 3000 }; };

/** The stand-in server: { sets, photos, calls }, and whether the line is up. */
function fakeServer() {
  const sets = new Map();
  const photos = new Map();
  const calls = [];
  let nextSet = 1;
  let nextPhoto = 100;
  const err = (status, data = {}) => Object.assign(new Error(data.error || `HTTP ${status}`), { status, data });
  const shape = (s) => ({
    id: s.id, client_key: s.client_key, taken_at: s.taken_at, created_by_name: 'Father',
    holder: s.holder, closed_at: s.closed_at || null,
    photo_count: s.photo_count ?? null,
    arriving: s.photo_count != null && s.pages.length < s.photo_count,
    photos: s.pages.map((pid, i) => ({ id: pid, order: i + 1, kind: 'page', added_at: s.taken_at, removed_at: null })),
  });
  const server = {
    sets, photos, calls, online: true,
    async request(path, opts = {}) {
      const method = opts.method || 'GET';
      calls.push({ method, path, body: typeof opts.body === 'string' ? JSON.parse(opts.body) : undefined });
      if (!server.online) throw new TypeError('Failed to fetch');
      const url = new URL(path, 'http://x');
      const body = typeof opts.body === 'string' ? JSON.parse(opts.body) : null;
      if (method === 'POST' && url.pathname === '/incoming/photo-sets') {
        let s = [...sets.values()].find((x) => x.client_key === body.client_key);
        if (!s) {
          s = { id: nextSet++, client_key: body.client_key, taken_at: body.taken_at, holder: body.hold_device ? { device: body.hold_device, by_name: 'Josie' } : null, pages: [] };
          sets.set(s.id, s);
        }
        if (body.photo_count != null && !s.closed_at) s.photo_count = body.photo_count;
        return { set: shape(s) };
      }
      if (method === 'POST' && url.pathname === '/incoming/photos') {
        const s = sets.get(Number(url.searchParams.get('set_id')));
        if (s?.closed_at) throw err(409, { code: 'set_closed' });
        const id = nextPhoto++;
        photos.set(id, { id, bytes: opts.body });
        if (s) s.pages.push(id);
        return { id };
      }
      let m = /^\/incoming\/photos\/(\d+)$/.exec(url.pathname);
      if (m && method === 'GET') {
        if (!photos.has(Number(m[1]))) throw err(404);
        return new Blob([`bytes-${m[1]}`], { type: 'image/jpeg' });
      }
      if (m && method === 'DELETE') { photos.delete(Number(m[1])); return { discarded: true }; }
      m = /^\/incoming\/photo-sets\/(\d+)\/(hold|close)$/.exec(url.pathname);
      if (m) {
        const s = sets.get(Number(m[1]));
        if (!s) throw err(404);
        if (s.closed_at && m[2] === 'hold') throw err(409, { code: 'set_closed' });
        if (s.holder && s.holder.device !== body.device_key && !body.take_over) throw err(409, { code: 'held', holder: s.holder });
        if (m[2] === 'hold') { s.holder = { device: body.device_key, by_name: 'Luis' }; return { set: shape(s) }; }
        s.closed_at = new Date().toISOString();
        s.closed_how = body.how;
        s.discard = body.discard;
        return { set: shape(s), discarded: (body.discard || []).length };
      }
      throw err(404);
    },
    list() { return { sets: [...sets.values()].filter((s) => !s.closed_at).map(shape), kept_for_years: true }; },
  };
  return server;
}

let server;
let removed;
let savedGet;
beforeEach(async () => {
  await __resetMemoryBackend();
  await __clearBackOfficeCache();
  server = fakeServer();
  removed = [];
  savedGet = api.get;
  api.get = async (path) => {
    if (!server.online) throw new TypeError('Failed to fetch');
    if (path === '/incoming/photo-sets') return server.list();
    return [];
  };
  __setPhotoSetIo({
    request: (...a) => server.request(...a),
    online: () => server.online,
    readBytes: async (p) => new Blob([`file:${p.path}`], { type: 'image/jpeg' }),
    savePhoto: async (b64) => ({ ...photo(), from: atob(b64) }),
    removeFile: async (path) => { removed.push(path); },
  });
  __setSecondReadingIo({ online: () => false });
});
afterEach(() => {
  __setPhotoSetIo(null);
  __setSecondReadingIo(null);
  api.get = savedGet;
});

test('photos taken go up one by one as one set, and leave this device once the server has them', async () => {
  const set = newTakenSet({ byName: 'Father' });
  const [a, b] = [photo(), photo()];
  await addTakenPhotos(set, [a]);
  await addTakenPhotos(set, [b]);
  await runPhotoSets();
  assert.equal(server.sets.size, 1, 'one set');
  const s = [...server.sets.values()][0];
  assert.equal(s.client_key, set.key);
  assert.equal(s.holder, null, 'taken here, held by nobody: whoever enters opens it');
  assert.equal(s.pages.length, 2);
  const ups = server.calls.filter((c) => c.path.startsWith('/incoming/photos?'));
  assert.deepEqual(ups.map((c) => new URL(c.path, 'http://x').searchParams.get('set_order')), ['1', '2'], 'in the order taken');
  assert.ok(ups.every((c) => new URL(c.path, 'http://x').searchParams.get('kind') === 'page'), 'unread');
  assert.deepEqual(removed.sort(), [a.path, b.path].sort(), 'the files go once sent');
  await finishTaking(set);
  await runPhotoSets();
  assert.deepEqual(await listRecords(), [], 'nothing left to do here');
  const list = await loadToEnter();
  assert.equal(list.sets.length, 1);
  assert.equal(list.sets[0].photos.length, 2);
  assert.equal(list.sets[0].by, 'Father');
  assert.equal(list.keptForYears, true);
});

test('with no connection the photos wait here, are listed as not sent, and go when the line is back', async () => {
  server.online = false;
  const set = newTakenSet();
  await addTakenPhotos(set, [photo(), photo(), photo()]);
  await finishTaking(set);
  await runPhotoSets();
  assert.equal(server.sets.size, 0);
  assert.deepEqual(removed, [], 'kept on the device');
  const offline = await loadToEnter();
  assert.equal(offline.sets.length, 1, 'listed in To enter on this device');
  assert.deepEqual(offline.sets[0].uploading, { sent: 0, total: 3 });
  server.online = true;
  await runPhotoSets();
  assert.equal([...server.sets.values()][0].pages.length, 3);
  assert.equal(removed.length, 3);
  assert.deepEqual(await listRecords(), []);
});

test('a set opened on another device is held there, downloaded into a read session, and refused to a third', async () => {
  const set = newTakenSet();
  await addTakenPhotos(set, [photo(), photo()]);
  await finishTaking(set);
  await runPhotoSets();
  const listed = (await loadToEnter()).sets[0];
  const out = await openSet(listed);
  assert.ok(out.sessionId);
  const session = await loadSession(out.sessionId);
  assert.equal(session.pages.length, 2);
  assert.deepEqual(session.pages.map((p) => p.photo_id), [...server.sets.values()][0].pages, 'each page knows its photo on the server');
  assert.ok(session.pages.every((p) => p.state === 'waiting'), 'read here, from now');
  assert.equal(session.set.key, set.key);
  const held = [...server.sets.values()][0].holder;
  assert.ok(held.device.startsWith('dev-'));
  // Opening again here: the same session, nothing downloaded twice.
  const gets = server.calls.filter((c) => c.method === 'GET').length;
  assert.equal((await openSet(listed)).sessionId, out.sessionId);
  assert.equal(server.calls.filter((c) => c.method === 'GET').length, gets);
  // Another device holds it now: this one is refused, until it takes it over.
  [...server.sets.values()][0].holder = { device: 'dev-other', by_name: 'Luis' };
  assert.deepEqual(await stillHeld(session), { lost: { device: 'dev-other', by_name: 'Luis' } }, 'Confirm here is stopped');
});

test('closing after Confirm sends the photos not kept with an SIV, and waits for the line to send it', async () => {
  const set = newTakenSet();
  await addTakenPhotos(set, [photo(), photo()]);
  await finishTaking(set);
  await runPhotoSets();
  const { sessionId } = await openSet((await loadToEnter()).sets[0]);
  const s = await loadSession(sessionId);
  // The first page was entered as an SIV; the second was not a paper.
  const entered = { ...s, papers: [{ id: 'p1', kind: 'siv', pageIds: [s.pages[0].id], entered: { at: 'x' }, form: { delivery_no: '800000101' } }] };
  server.online = false;
  removed = []; // the taken files went when they were sent; only the close counts now
  await closeSessionSet(entered, 'entered');
  assert.equal(await loadSession(sessionId), null, 'the session goes here at once');
  assert.deepEqual(removed, [s.pages[1].photo.path], 'only the file of the page not kept');
  assert.equal([...server.sets.values()][0].closed_at, undefined, 'not closed yet: no line');
  assert.equal((await loadToEnter()).sets.length, 0, 'but it has left To enter here');
  server.online = true;
  await runPhotoSets();
  const closed = [...server.sets.values()][0];
  assert.equal(closed.closed_how, 'entered');
  assert.deepEqual(closed.discard, [s.pages[1].photo_id], 'the photo to throw away, never the SIV\'s');
  assert.deepEqual(await listRecords(), []);
});

test('a session an older build left unfinished becomes a set held here, its photos sent', async () => {
  const s = await saveSession({ ...newSession(), pages: [{ id: 'pg-a', photo: photo(), state: 'read', kind: 'siv', added_at: new Date().toISOString() }] });
  await runPhotoSets();
  const set = [...server.sets.values()][0];
  assert.equal(set.client_key, s.id, 'the session\'s own id is its key');
  assert.ok(set.holder?.device, 'held by this device: its reading and review are here');
  assert.equal(set.pages.length, 1);
  assert.deepEqual(removed, [], 'the file stays: the session uses it');
  const list = await loadToEnter();
  assert.equal(list.sets.length, 1);
  assert.equal(list.sets[0].here, true);
  assert.equal((await openSet(list.sets[0])).sessionId, s.id, 'opens the same session, as it was');
});

test('throwing a set away: one only here goes with its files; one on the server is closed as thrown', async () => {
  server.online = false;
  const local = newTakenSet();
  const f = photo();
  await addTakenPhotos(local, [f]);
  await finishTaking(local);
  await throwAwaySet((await loadToEnter()).sets[0]);
  assert.deepEqual(removed, [f.path]);
  assert.deepEqual(await listRecords(), []);

  server.online = true;
  const up = newTakenSet();
  await addTakenPhotos(up, [photo()]);
  await finishTaking(up);
  await runPhotoSets();
  await throwAwaySet((await loadToEnter()).sets[0]);
  await runPhotoSets();
  const s = [...server.sets.values()][0];
  assert.equal(s.closed_how, 'thrown');
  assert.equal(s.discard, undefined, 'no list: the server throws away every photo of it no SIV holds');
  assert.equal((await listSessions()).length, 0);
});

test('the To enter screen: sets by the day their photos were taken, the newest day on top, one card each', async () => {
  const at = (iso) => { const set = newTakenSet({ byName: 'Father' }); set.taken_at = iso; return set; };
  for (const [iso, pages] of [['2026-12-14T09:00:00+08:00', 2], ['2026-12-15T08:30:00+08:00', 1], ['2026-12-15T16:10:00+08:00', 3]]) {
    const set = at(iso);
    await addTakenPhotos(set, Array.from({ length: pages }, photo));
    await finishTaking(set);
  }
  await runPhotoSets();
  // Held on another device: it says so, and offers Take over instead of Open.
  [...server.sets.values()][0].holder = { device: 'dev-other', by_name: 'Luis' };
  const r = render(React.createElement(ToastProvider, null, React.createElement(ToEnterPage, { now: new Date('2026-12-15T18:00:00+08:00') })));
  await settle();
  const days = [...r.container.querySelectorAll('[data-testid="toenter-day"]')];
  assert.deepEqual(days.map((d) => d.dataset.day), ['2026-12-15', '2026-12-14']);
  assert.deepEqual(days.map((d) => d.querySelector('h2').textContent), ['Today', 'Yesterday']);
  const counts = days.map((d) => [...d.querySelectorAll('[data-testid="toenter-set-count"]')].map((c) => c.textContent));
  assert.deepEqual(counts, [['3 photos', '1 photo'], ['2 photos']], 'the newest set first within a day');
  assert.match(r.container.querySelector('h1').textContent, /To enter \(3\)/);
  const held = days[1].querySelector('[data-testid="toenter-set"]');
  assert.equal(held.querySelector('[data-testid="toenter-set-status"]').textContent, "Open on Luis's device");
  assert.ok(held.querySelector('[data-testid="toenter-takeover"]'));
  assert.equal(held.querySelector('[data-testid="toenter-open"]'), null);
  assert.equal(held.querySelector('[data-testid="toenter-throw"]'), null, 'not thrown away from here while another device has it');
  assert.equal(days[0].querySelectorAll('[data-testid="toenter-thumb"]').length, 4);
  r.unmount();
});

test('the last photo removed while the set is open on screen never closes it; leaving the screen then does', async () => {
  const set = newTakenSet();
  await addTakenPhotos(set, [photo()]);
  await finishTaking(set);
  await runPhotoSets();
  const { sessionId } = await openSet((await loadToEnter()).sets[0]);
  sessionOnScreen(sessionId);
  // The screen keeps nothing for a session with no photo: it is removed from storage.
  await removeSession(sessionId);
  await runPhotoSets();
  assert.equal([...server.sets.values()][0].closed_at, undefined, 'still open: more photos may be chosen on the same screen');
  sessionOffScreen([sessionId]);
  await new Promise((r) => setTimeout(r, 20));
  await runPhotoSets();
  assert.equal([...server.sets.values()][0].closed_how, 'thrown', 'the screen closed with nothing in it: thrown away');
});

// ── A set still arriving (migration 072) ────────────────────────────────────

/** Forget everything this device holds, so what follows is another device reading the same server. */
const becomeAnotherDevice = () => __resetMemoryBackend();
const renderToEnter = async () => {
  const r = render(React.createElement(ToastProvider, null, React.createElement(ToEnterPage, { now: new Date() })));
  await settle();
  return r;
};

test('a set sent after being offline is still arriving on another device until all its photos are in: it does not open there', async () => {
  server.online = false;
  const set = newTakenSet({ byName: 'Josie' });
  await addTakenPhotos(set, [photo(), photo()]);
  await finishTaking(set);
  // The line comes back and the first photo goes up; the second has not yet.
  server.online = true;
  const request = server.request;
  let ups = 0;
  __setPhotoSetIo({
    request: async (path, opts) => {
      if (String(path).startsWith('/incoming/photos?') && ++ups >= 2) throw new TypeError('Failed to fetch');
      return request(path, opts);
    },
  });
  await runPhotoSets();
  const s = [...server.sets.values()][0];
  assert.equal(s.pages.length, 1, 'one photo in so far');
  assert.equal(s.photo_count, 2, 'the server was told the set has 2, before any photo went up');
  // This device took them: it opens the set as before.
  assert.equal((await loadToEnter()).sets[0].arriving, false);

  await becomeAnotherDevice();
  const listed = (await loadToEnter()).sets[0];
  assert.equal(listed.arriving, true);
  const holds = server.calls.filter((c) => c.path.endsWith('/hold')).length;
  assert.deepEqual(await openSet(listed), { arriving: true });
  assert.equal(server.calls.filter((c) => c.path.endsWith('/hold')).length, holds, 'not held: nothing was downloaded');
  assert.equal(s.holder, null);
  const r = await renderToEnter();
  const card = r.container.querySelector('[data-testid="toenter-set"]');
  assert.equal(card.querySelector('[data-testid="toenter-set-status"]').textContent, 'Still arriving');
  assert.equal(card.querySelector('[data-testid="toenter-open"]').disabled, true);
  r.unmount();

  // The second photo arrives: the set opens with both.
  s.pages.push(999);
  server.photos.set(999, { id: 999 });
  const ready = (await loadToEnter()).sets[0];
  assert.equal(ready.arriving, false);
  const { sessionId } = await openSet(ready);
  assert.equal((await loadSession(sessionId)).pages.length, 2);
});

test('a set still being taken is never complete on another device between two photos; done, it is', async () => {
  const set = newTakenSet();
  await addTakenPhotos(set, [photo()]);
  await runPhotoSets();
  const s = [...server.sets.values()][0];
  assert.equal(s.pages.length, 1);
  assert.equal(s.photo_count, 2, 'one more than it has, while still taking');
  await addTakenPhotos(set, [photo()]);
  await runPhotoSets();
  assert.equal(s.pages.length, 2);
  assert.equal(s.photo_count, 3);
  await finishTaking(set);
  await runPhotoSets();
  assert.equal(s.photo_count, 2, 'the screen closed: the set has 2');
  await becomeAnotherDevice();
  assert.equal((await loadToEnter()).sets[0].arriving, false);
});

test('a photo removed while taking lowers the count', async () => {
  const set = newTakenSet();
  await addTakenPhotos(set, [photo(), photo(), photo()]);
  await runPhotoSets();
  const s = [...server.sets.values()][0];
  const rec = (await listRecords())[0];
  await removeTakenPhoto(set, rec.photos[0].id);
  const deletes = server.calls.filter((c) => c.method === 'DELETE');
  assert.equal(deletes.length, 1);
  assert.equal(new URL(deletes[0].path, 'http://x').searchParams.get('set_count'), null,
    'the tablet says its own count: its removal never asks the server to lower it');
  await finishTaking(set);
  await runPhotoSets();
  assert.equal(s.photo_count, 2);
  await becomeAnotherDevice();
  assert.equal((await loadToEnter()).sets[0].arriving, false, 'the 2 left are in');
});

test('a set an app left mid-photo (closed while taking) is done being taken on the next start', async () => {
  const set = newTakenSet();
  await addTakenPhotos(set, [photo()]);
  await runPhotoSets();
  assert.equal([...server.sets.values()][0].photo_count, 2);
  // The app is closed and started again: the record is still marked as being taken, by
  // a screen this app never opened.
  const { nativeStore } = await import('../src/offline/nativeStore.js');
  const { PHOTO_SET_PREFIX } = await import('../src/offline/keys.js');
  const other = { ...(await listRecords())[0], key: 'set-left-by-a-closed-app', server_id: null, told_count: undefined };
  await nativeStore.remove(`${PHOTO_SET_PREFIX}${set.key}`);
  await nativeStore.setJson(`${PHOTO_SET_PREFIX}${other.key}`, other);
  await runPhotoSets();
  const left = [...server.sets.values()].find((x) => x.client_key === other.key);
  assert.equal(left.photo_count, 1, 'its photos are all it will have');
});

test('the photos added while one is going up all reach the server', async () => {
  const set = newTakenSet();
  await addTakenPhotos(set, [photo()]);
  // A second photo is taken while the first is still on its way.
  const request = server.request;
  let added = null;
  __setPhotoSetIo({
    request: async (path, opts) => {
      if (!added && String(path).startsWith('/incoming/photos?')) added = addTakenPhotos(set, [photo()]).then(() => {});
      if (added && String(path).startsWith('/incoming/photos?')) await added;
      return request(path, opts);
    },
  });
  await runPhotoSets();
  await added;
  await runPhotoSets();
  await finishTaking(set);
  await runPhotoSets();
  const s = [...server.sets.values()][0];
  assert.equal(s.pages.length, 2, 'the second photo was not lost');
  assert.equal(s.photo_count, 2);
  assert.deepEqual(await listRecords(), []);
});

// ── Throwing away: the question and its buttons agree ───────────────────────

test('throwing away one photo asks about this photo and keeps it; several, these photos and keeps them', async () => {
  for (const [pages, ask, keep] of [[1, 'Throw away this photo?', 'Keep it'], [3, 'Throw away these 3 photos?', 'Keep them']]) {
    await __resetMemoryBackend();
    server.sets.clear();
    const set = newTakenSet();
    await addTakenPhotos(set, Array.from({ length: pages }, photo));
    await finishTaking(set);
    await runPhotoSets();
    const r = await renderToEnter();
    await act(async () => { r.container.querySelector('[data-testid="toenter-throw"]').click(); });
    const box = r.container.querySelector('[data-testid="toenter-throw-yes"]').parentElement.parentElement;
    assert.match(box.querySelector('p').textContent, new RegExp(`^${ask.replace('?', '\\?')}`));
    const buttons = [...box.querySelectorAll('button')].map((b) => b.textContent);
    assert.deepEqual(buttons, [keep, 'Yes, throw away']);
    r.unmount();
  }
});

test('a held set entered on another device stops sending its photos; the session still ends at its Confirm', async () => {
  const set = newTakenSet();
  await addTakenPhotos(set, [photo()]);
  await finishTaking(set);
  await runPhotoSets();
  const { sessionId } = await openSet((await loadToEnter()).sets[0]);
  // A page added here with no connection: it waits to go up.
  server.online = false;
  const s = await loadSession(sessionId);
  await saveSession({ ...s, pages: [...s.pages, { id: 'pg-new', photo: photo(), state: 'read', kind: 'siv', added_at: new Date().toISOString() }] });
  await runPhotoSets();
  // Meanwhile another device takes the set over and enters it.
  const onServer = [...server.sets.values()][0];
  onServer.holder = { device: 'dev-other', by_name: 'Luis' };
  onServer.closed_at = new Date().toISOString();
  server.online = true;
  let reads = 0;
  __setPhotoSetIo({ readBytes: async (p) => { reads += 1; return new Blob([`file:${p.path}`], { type: 'image/jpeg' }); } });
  await runPhotoSets();
  const ups = () => server.calls.filter((c) => c.path.startsWith('/incoming/photos?')).length;
  const afterFirst = { ups: ups(), reads, calls: server.calls.length };
  assert.equal(afterFirst.reads, 1, 'tried once, and refused: the set is closed');
  // Every later pass (the offline core's 30 s loop) sends nothing of it again.
  await runPhotoSets();
  await runPhotoSets();
  assert.equal(ups(), afterFirst.ups, 'the photo is never uploaded again');
  assert.equal(reads, afterFirst.reads, 'nor read again from its file');
  assert.equal(server.calls.length, afterFirst.calls, 'nothing of it goes to the server at all');
  const [rec] = await listRecords();
  assert.equal(rec.closed_elsewhere, true);
  const listed = (await loadToEnter()).sets.find((x) => x.key === set.key);
  assert.equal(listed?.uploading ?? null, null, 'not listed as still sending');
  // The session itself ends as before: Confirm finds it closed, and it goes.
  assert.deepEqual(await stillHeld(await loadSession(sessionId)), { closed: true });
  await dropLostSession(await loadSession(sessionId));
  assert.deepEqual(await listRecords(), []);
});
