// ADR 0027 piece 3 — entering SIVs from "To enter" on the website: the sets listed by the
// tablet's rules and held under this browser's own id; the form filled from the server's
// reading alone, each page asked once; the printed-sum checks still marking; an empty
// form to type when there is no reading; the photo shown from the server and never kept;
// Confirm saving at once with no device reference, or saying so and saving nothing; the
// set closing for every device; no photo added anywhere; and the typed SIV working.
// The last tests are the Android build's: it still downloads a set, reads with its own
// reader, and compares two readings.
//
// The server is a stand-in kept in this file. Every number is invented and every photo
// is a few made-up bytes.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { render, React, act } from './render.mjs';
import { api } from '../src/api/client.js';
import { ToastProvider } from '../src/components/ui/Toast.jsx';
import { __resetMemoryBackend, nativeStore } from '../src/offline/nativeStore.js';
import { __clearBackOfficeCache } from '../src/offline/backOfficeCache.js';
import { __clearOutbox, listRecords } from '../src/offline/outbox.js';
import { __resetIssuance, ensureStationRegistered } from '../src/offline/station.js';
import { STATION_KEY } from '../src/offline/keys.js';
import { SIV_SAVE_TIMEOUT_MS, logDeliveryLocalFirst } from '../src/offline/deliveries.js';
import { listSessions } from '../src/offline/paperPhotos.js';
import { __setPhotoSetIo, deviceKey } from '../src/offline/photoSets.js';
import { __setSecondReadingIo } from '../src/offline/secondReadings.js';
import { readerAvailable } from '../src/pages/incoming/photo/textReader.js';
import { placePage, rebuild, reviewState, newSession } from '../src/pages/incoming/photo/photoSession.js';
import { buildReviewPapers } from '../src/pages/incoming/photo/truckloadRead.js';
import { readerNotes, sivMarks } from '../src/pages/incoming/photo/reviewMarks.js';
import {
  __clearWebSessions, __setWebSetIo, askAgain, askReading, closeWebSet, fetchWebPhoto, heldWebSession, maySayKind, openWebSet,
  placeAnswer, readWaitingWeb, removeWebPage, sayKind, throwAwayWebSet,
} from '../src/pages/incoming/photo/web/webSets.js';
import { NOT_READ_TEXT } from '../src/pages/incoming/photo/web/WebSetScreen.jsx';
import { sivToFormState, formToPayload } from '../src/pages/incoming/sivForm.js';
import { TRUCK, manifestPage, paperRead, sivPages } from './fixtures/syntheticPapers.mjs';

const ToEnterPage = (await import('../src/pages/incoming/ToEnterPage.jsx')).default;
const DeliveryFormModal = (await import('../src/pages/incoming/DeliveryFormModal.jsx')).default;

const settle = (ms = 30) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
async function until(pred, tries = 150) {
  for (let i = 0; i < tries; i += 1) {
    if (pred()) return;
    await settle(20);
  }
  throw new Error('waited too long');
}
const clone = (o) => JSON.parse(JSON.stringify(o));

// The server's reading of a page: the same shape the tablet's own reader places a page into.
const readingOf = (paperPage) => {
  const page = placePage(paperRead(paperPage));
  return { kind: page.kind, ...clone(page.placed) };
};
const SIV_B = () => readingOf(sivPages(TRUCK.sivB)[0]);
const SIV_A = () => sivPages(TRUCK.sivA).map(readingOf);
const MANIFEST = () => readingOf(manifestPage(TRUCK.manifest));

const PRODUCTS = [
  { id: 1, name: 'Sample Cola 8oz', sku: 'SC-8', category: 'Softdrinks', unit: 'case', current_stock: 0, is_active: true },
  { id: 2, name: 'Sample Orange 8oz', sku: 'SO-8', category: 'Softdrinks', unit: 'case', current_stock: 0, is_active: true },
  { id: 3, name: 'Sample Lemon 1.5L', sku: 'SL-15', category: 'Softdrinks', unit: 'case', current_stock: 0, is_active: true },
  { id: 4, name: 'Sample Water 500ml', sku: 'SW-5', category: 'Water', unit: 'case', current_stock: 0, is_active: true },
];
const MATCHES = [
  { article_no: '900101', product_id: 1 }, { article_no: '900102', product_id: 2 },
  { article_no: '900103', product_id: 3 }, { article_no: '900104', product_id: 4 },
];

/** The stand-in server: sets, photos with what the server reads from each, SIVs entered. */
function fakeServer() {
  const sets = new Map();
  const photos = new Map(); // id → { id, kind, reading(kind) | no_reading, delivery_id }
  const calls = [];
  const sivs = [];
  let nextSet = 1;
  let nextPhoto = 100;
  let nextSiv = 500;
  const err = (status, data = {}) => Object.assign(new Error(data.error || `HTTP ${status}`), { status, data });
  const shape = (s) => {
    const live = s.pages.filter((id) => photos.has(id));
    return {
      id: s.id, client_key: s.client_key, taken_at: s.taken_at, created_by_name: 'Father',
      holder: s.holder, closed_at: s.closed_at || null, photo_count: s.photo_count,
      arriving: s.photo_count != null && live.length < s.photo_count,
      entered_removed: 0,
      photos: live.map((pid, i) => ({ id: pid, order: i + 1, kind: photos.get(pid).kind, added_at: s.taken_at, removed_at: null })),
    };
  };
  const server = {
    sets, photos, calls, sivs, online: true, hang: false, truckloads: [], saveTakesMs: 0, lostReplies: 0,
    /** A set a tablet took: one photo per `pages` entry ({ kind, reading, no_reading }). */
    addSet(pages, over = {}) {
      const s = { id: nextSet++, client_key: `set-${nextSet}`, taken_at: '2026-12-10T02:00:00.000Z', holder: null, pages: [], ...over };
      for (const pg of pages) {
        const id = nextPhoto++;
        photos.set(id, { id, kind: pg.kind || 'page', reading: pg.reading || null, no_reading: pg.no_reading || null, asked: 0 });
        s.pages.push(id);
      }
      if (s.photo_count === undefined) s.photo_count = s.pages.length;
      sets.set(s.id, s);
      return s;
    },
    list: () => ({ sets: [...sets.values()].filter((s) => !s.closed_at).map(shape), kept_for_years: true }),
    count: (method, re) => calls.filter((c) => c.method === method && re.test(c.path)).length,
    async request(path, opts = {}) {
      const method = opts.method || 'GET';
      const body = typeof opts.body === 'string' ? JSON.parse(opts.body) : null;
      calls.push({ method, path, body, opts });
      if (!server.online) throw new TypeError('Failed to fetch');
      if (server.hang) throw Object.assign(new Error('aborted'), { name: 'AbortError', timedOut: true });
      const url = new URL(path, 'http://x');
      const p = url.pathname;
      if (method === 'GET') {
        if (p === '/incoming/photo-sets') return server.list();
        if (p === '/products') return PRODUCTS;
        if (p === '/incoming/article-matches') return MATCHES;
        if (p === '/incoming/truckloads') return server.truckloads;
        if (p === '/partnerkonnect/check') return null;
        const m = /^\/incoming\/photos\/(\d+)$/.exec(p);
        if (m) {
          if (!photos.has(Number(m[1]))) throw err(404);
          return new Blob([`bytes-${m[1]}`], { type: 'image/jpeg' });
        }
        return [];
      }
      let m = /^\/incoming\/photos\/(\d+)\/reading$/.exec(p);
      if (m && method === 'POST') {
        const ph = photos.get(Number(m[1]));
        if (!ph) throw err(404);
        ph.asked += 1;
        // A guess is read as the paper named and teaches the server nothing.
        const guess = body.guess && ph.kind === 'page';
        if (body.rekind && !ph.delivery_id) ph.kind = body.kind;
        else if (ph.kind === 'page' && !guess) ph.kind = body.kind;
        if (ph.no_reading) return { photo_id: ph.id, reading: null, no_reading: ph.no_reading };
        const reading = typeof ph.reading === 'function' ? ph.reading(guess ? body.kind : ph.kind) : ph.reading;
        return { photo_id: ph.id, reading };
      }
      m = /^\/incoming\/photos\/(\d+)$/.exec(p);
      if (m && method === 'DELETE') {
        // As the server does (lib/paperPhotos.js discardUnlinked): asked with
        // set_count=lower, the photo and its open sets' count come down in one call; a
        // photo already gone changes nothing. Not asked, the count is left alone.
        const id = Number(m[1]);
        const ph = photos.get(id);
        if (!ph || ph.delivery_id) return { discarded: false };
        photos.delete(id);
        if (url.searchParams.get('set_count') === 'lower') {
          for (const x of sets.values()) {
            if (!x.closed_at && x.photo_count != null && x.pages.includes(id)) x.photo_count = Math.max(x.photo_count - 1, 0);
          }
        }
        return { discarded: true };
      }
      if (p === '/incoming/photo-sets' && method === 'POST') {
        const s = [...sets.values()].find((x) => x.client_key === body.client_key);
        if (s && body.photo_count != null) s.photo_count = body.photo_count;
        return { set: s ? shape(s) : null };
      }
      m = /^\/incoming\/photo-sets\/(\d+)\/(hold|close)$/.exec(p);
      if (m && method === 'POST') {
        const s = sets.get(Number(m[1]));
        if (!s) throw err(404);
        if (s.closed_at && m[2] === 'hold') throw err(409, { code: 'set_closed' });
        if (s.holder && s.holder.device !== body.device_key && !body.take_over) throw err(409, { code: 'held', holder: s.holder });
        if (m[2] === 'hold') { s.holder = { device: body.device_key, by: 7, by_name: 'Luis' }; return { set: shape(s) }; }
        s.closed_at = '2026-12-10T03:00:00.000Z';
        s.closed_how = body.how;
        s.discard = body.discard;
        for (const id of (body.discard || s.pages)) if (!photos.get(id)?.delivery_id) photos.delete(id);
        return { set: shape(s), discarded: 0 };
      }
      if (p === '/incoming' && method === 'POST') {
        // As the server does: a key it holds is answered with the SIV it saved.
        let row = body.request_key && sivs.find((x) => x.request_key === body.request_key);
        if (!row) {
          if (sivs.some((x) => x.delivery_no === body.delivery_no)) {
            throw err(409, { code: 'duplicate_delivery_no', error: `SIV ${body.delivery_no} is already entered.` });
          }
          row = { ...body, id: nextSiv++, truckload_id: 900 };
          sivs.push(row);
          for (const id of body.photo_ids || []) if (photos.has(id)) photos.get(id).delivery_id = row.id;
        }
        // A slow save: the server finishes it, but the browser stopped waiting first
        // (its deadline shorter than the save), or the answer was lost on the way.
        const deadline = opts.timeoutMs ?? 5000;
        if (deadline < server.saveTakesMs || server.lostReplies > 0) {
          server.lostReplies = Math.max(0, server.lostReplies - 1);
          throw Object.assign(new Error('aborted'), { name: 'AbortError', timedOut: true });
        }
        return row;
      }
      throw err(404);
    },
  };
  return server;
}

let server;
let saved;
beforeEach(async () => {
  await __resetMemoryBackend();
  await __clearBackOfficeCache();
  await __clearOutbox();
  __resetIssuance();
  __clearWebSessions();
  localStorage.clear();
  server = fakeServer();
  saved = { get: api.get, post: api.post, del: api.del, request: api.request, getActiveProfile: api.getActiveProfile };
  api.request = (path, opts) => server.request(path, opts);
  api.get = (path, opts) => server.request(path, { ...opts });
  api.post = (path, body, opts) => server.request(path, { ...opts, method: 'POST', body: JSON.stringify(body) });
  api.del = (path, opts) => server.request(path, { ...opts, method: 'DELETE' });
  api.getActiveProfile = async () => 'tester';
});
afterEach(() => {
  Object.assign(api, saved);
  __setWebSetIo(null);
  __setPhotoSetIo(null);
  __setSecondReadingIo(null);
});

const listed = (s) => ({ key: s.client_key, id: s.id, arriving: false });
/** Open a set and read its pages, as the screen does. */
async function openAndRead(s, opts) {
  const out = await openWebSet(listed(s), opts);
  if (!out.session) return out;
  let session = out.session;
  await readWaitingWeb({ get: () => session, update: async (fn) => { session = fn(session); return session; } });
  return { session };
}
const withMatches = (session) => ({
  ...session,
  papers: session.papers.map((p) => (p.kind !== 'siv' ? p : {
    ...p, form: { ...p.form, lines: p.form.lines.map((l) => ({ ...l, product_id: String(MATCHES.find((m) => m.article_no === l.article_no)?.product_id || '') })) },
  })),
});
const open = (marks) => marks.filter((m) => !m.resolved);
const storedKeys = async () => (await nativeStore.keys()).filter((k) => !/photoSetDevice|device/i.test(k));

// ── 1. To enter, and holding a set ─────────────────────────────────────────────

test('opening a set holds it under this browser\'s own id, the one a tablet would see it held by', async () => {
  const s = server.addSet([{ kind: 'siv', reading: SIV_B() }]);
  const out = await openWebSet(listed(s));
  const me = await deviceKey();
  assert.ok(me);
  const hold = server.calls.find((c) => /\/hold$/.test(c.path));
  assert.deepEqual(hold.body, { device_key: me, take_over: false });
  assert.equal(server.sets.get(s.id).holder.device, me);
  assert.equal(out.session.web, true);
  assert.deepEqual(out.session.pages.map((p) => [p.photo_id, p.state, p.asked, p.guessed]), [[100, 'waiting', 'siv', false]]);
  assert.equal(await deviceKey(), me, 'the same id on the next open');
});

test('a set still arriving does not open; one another device holds is refused until taken over', async () => {
  const arriving = server.addSet([{ kind: 'siv', reading: SIV_B() }], { photo_count: 3 });
  assert.deepEqual(await openWebSet({ ...listed(arriving), arriving: true }), { arriving: true });
  assert.equal(server.count('POST', /\/hold$/), 0, 'nothing is asked of the server');

  const held = server.addSet([{ kind: 'siv', reading: SIV_B() }], { holder: { device: 'tablet-1', by: 2, by_name: 'Josie' } });
  const refused = await openWebSet(listed(held));
  assert.equal(refused.held.by_name, 'Josie');
  const taken = await openWebSet(listed(held), { takeOver: true });
  assert.ok(taken.session);
  assert.equal(server.sets.get(held.id).holder.device, await deviceKey());

  server.online = false;
  assert.deepEqual(await openWebSet(listed(server.addSet([{ kind: 'siv' }]))), { offline: true });
});

// ── 2. The server's reading alone ──────────────────────────────────────────────

test('the form is filled from the server\'s reading and nothing else, and each page is asked for once', async () => {
  const s = server.addSet([{ kind: 'siv', reading: SIV_B() }]);
  const { session } = await openAndRead(s);
  const [paper] = session.papers;
  assert.equal(paper.form.delivery_no, '800000102');
  assert.equal(paper.form.load_no, '5550001');
  assert.deepEqual(paper.form.lines.filter((l) => l.article_no).map((l) => [l.article_no, String(l.cases)]), [['900103', '4'], ['900104', '8']]);
  assert.equal(paper.form.printed_total, '3500.00');
  assert.equal(paper.oneReader, true);
  assert.equal(paper.typed, undefined);
  assert.equal(server.photos.get(100).asked, 1);
  assert.deepEqual(server.calls.find((c) => /\/reading$/.test(c.path)).body, { kind: 'siv' }, 'no read-ahead, no page count of its own');
  assert.equal(server.count('POST', /drop-entered/), 0);
  assert.equal(readerAvailable(), false, 'there is no reader in a browser');

  // Nothing here is "agreed between two readers": there is one.
  assert.notEqual(paper.second?.state, 'both');
  assert.deepEqual(open(sivMarks(paper)), []);
  assert.equal(readerNotes(paper).some((n) => /agree/i.test(n.text || '')), false);
});

test('closing the review and opening the set again keeps what was typed and asks for no reading again', async () => {
  const s = server.addSet([{ kind: 'siv', reading: SIV_B() }]);
  const { session } = await openAndRead(s);
  const typed = { ...session, papers: session.papers.map((p) => ({ ...p, form: { ...p.form, notes: 'checked' } })) };
  const { keepWebSession } = await import('../src/pages/incoming/photo/web/webSets.js');
  keepWebSession(typed);
  const again = await openAndRead(s);
  assert.equal(again.session.papers[0].form.notes, 'checked');
  assert.equal(server.photos.get(100).asked, 1);
});

test('a two-page SIV joins into one paper from its two readings; a load manifest is set aside, never entered', async () => {
  const [a1, a2] = SIV_A();
  const s = server.addSet([{ kind: 'siv', reading: a1 }, { kind: 'manifest', reading: MANIFEST() }, { kind: 'siv', reading: a2 }]);
  const { session } = await openAndRead(s);
  assert.equal(session.papers.length, 1);
  assert.equal(session.papers[0].pageIds.length, 2);
  assert.equal(session.papers[0].form.delivery_no, '800000101');
  assert.equal(session.setAside.length, 1);
  assert.deepEqual(server.calls.filter((c) => /\/reading$/.test(c.path)).map((c) => c.body.kind).sort(), ['manifest', 'siv', 'siv']);
});

test('a page nobody read is asked for as an SIV; a person says it is a load manifest, and back', async () => {
  const s = server.addSet([{ kind: 'page', reading: (kind) => (kind === 'manifest' ? MANIFEST() : SIV_B()) }]);
  let { session } = await openAndRead(s);
  assert.equal(session.pages[0].guessed, true);
  assert.equal(session.papers.length, 1);
  assert.deepEqual(server.calls.find((c) => /\/reading$/.test(c.path)).body, { kind: 'siv', guess: true });
  assert.equal(server.photos.get(100).kind, 'page', 'a guess teaches the server nothing: the page is still unread there');
  assert.equal(maySayKind(session, [session.pages[0].id], 'manifest'), true);

  const reread = async (next) => {
    let cur = next;
    await readWaitingWeb({ get: () => cur, update: async (fn) => { cur = fn(cur); return cur; } });
    return cur;
  };
  session = await reread(sayKind(session, [session.pages[0].id], 'manifest'));
  assert.deepEqual(server.calls.filter((c) => /\/reading$/.test(c.path)).at(-1).body, { kind: 'manifest', rekind: true });
  assert.equal(session.papers.length, 0);
  assert.equal(session.setAside.length, 1);
  assert.equal(server.photos.get(100).kind, 'manifest', 'a person\'s say is kept');

  session = await reread(sayKind(session, [session.pages[0].id], 'siv'));
  assert.equal(session.papers[0].form.delivery_no, '800000102');
  assert.equal(session.setAside.length, 0);

  // An SIV page a tablet's reader named, and read, is not offered as a load manifest;
  // one with no reading is (nobody can tell from a reading), and a load manifest set
  // aside can always be said to be an SIV.
  const known = server.addSet([{ kind: 'siv', reading: SIV_B() }, { kind: 'siv', no_reading: 'off' }, { kind: 'manifest', reading: MANIFEST() }]);
  const b = (await openAndRead(known)).session;
  const [read, unread, aside] = b.pages.map((pg) => pg.id);
  assert.equal(maySayKind(b, [read], 'manifest'), false);
  assert.equal(sayKind(b, [read], 'manifest'), b, 'unchanged');
  assert.equal(maySayKind(b, [unread], 'manifest'), true);
  assert.equal(maySayKind(b, [aside], 'siv'), true);
  assert.equal(maySayKind(b, [read], 'siv'), false, 'it already is one');
});

// ── 3. The marks ──────────────────────────────────────────────────────────────

test('the printed sums still mark what does not add up, and stand in Confirm\'s way', async () => {
  const wrong = SIV_B();
  wrong.items[0].amount += 10000; // an amount that is not cases × price,
  wrong.summary.total += 10000;   // and a Total that does not add up: the sums speak
  const s = server.addSet([{ kind: 'siv', reading: wrong }]);
  const { session } = await openAndRead(s);
  const st = reviewState(withMatches(session), { truckloads: [] });
  const marks = st.view[0].blocking;
  assert.ok(marks.some((m) => m.type === 'sum'), 'a printed-sum mark');
  assert.equal(st.canConfirm, false);
  assert.equal(st.clean.length, 0);

  const right = server.addSet([{ kind: 'siv', reading: SIV_B() }]);
  const ok = reviewState(withMatches((await openAndRead(right)).session), { truckloads: [] });
  assert.deepEqual(ok.view[0].blocking, []);
  assert.equal(ok.clean.length, 1);
});

test('an SIV already entered is marked and left out by a person\'s say only: never taken out of the set', async () => {
  const s = server.addSet([{ kind: 'siv', reading: SIV_B() }]);
  const { session } = await openAndRead(s);
  const st = reviewState(withMatches(session), {
    truckloads: [], findDuplicate: (key) => (String(key).includes('800000102') ? { id: 9, delivery_no: '800000102' } : null),
  });
  assert.equal(st.view.length, 1, 'the paper is still in the set');
  assert.ok(st.view[0].marks.some((m) => m.type === 'duplicate'));
  assert.equal(st.clean.length, 0);
  assert.equal(server.count('POST', /drop-entered/), 0);
});

test('what the reader worked out is said as the reader\'s, and the AR never "matches on two readings"', async () => {
  const noted = SIV_B();
  noted.concluded = [{ path: 'header.load_no', reason: 'the last digit is faint' }];
  const s = server.addSet([{ kind: 'siv', reading: noted }]);
  const { session } = await openAndRead(s);
  const notes = readerNotes(session.papers[0]);
  assert.ok(notes.length > 0);
  assert.ok(notes.every((n) => !/Second reader/.test(n.text)));
  assert.ok(notes.some((n) => /^Load No: 5550001\. Reader: the last digit is faint\.$/.test(n.text)));
});

// ── 4. No reading ─────────────────────────────────────────────────────────────

test('with no reading the form opens empty, to type with the photo beside it', async () => {
  for (const why of ['off', 'limit', 'key_refused', 'unusable', 'unreachable']) {
    const s = server.addSet([{ kind: 'siv', no_reading: why }]);
    const { session } = await openAndRead(s);
    const [paper] = session.papers;
    assert.equal(session.pages[0].noReading, why);
    assert.equal(paper.typed, true, why);
    assert.equal(paper.form.delivery_no, '');
    assert.equal(paper.form.lines.filter((l) => l.article_no).length, 0);
    const st = reviewState(session, { truckloads: [] });
    assert.equal(st.clean.length, 0, 'an empty form is never entered');
    // Nothing was read, so nothing "could not be read": it says only what to do.
    const unread = st.view[0].marks.filter((m) => m.type === 'unread');
    assert.deepEqual(unread.map((m) => m.text), ['Type the Delivery No from the paper.'], why);
    __clearWebSessions();
  }
  // One short line, only where the tablet says why its reader stopped; with the reader off, none.
  assert.equal(NOT_READ_TEXT.off, undefined);
  assert.equal(NOT_READ_TEXT.limit, 'Not read: this month\'s limit for the reader is reached.');
  assert.equal(NOT_READ_TEXT.key_refused, 'Not read: the reader refused the key.');
  assert.equal(NOT_READ_TEXT.unusable, 'Not read: the reader could not read this photo.');
});

test('the server not reached: the form is empty and says so; Try again asks once more and fills it', async () => {
  const s = server.addSet([{ kind: 'siv', reading: SIV_B() }]);
  const out = await openWebSet(listed(s));
  server.online = false;
  assert.equal((await askReading(out.session.pages[0])).noReading, 'no_connection');
  server.online = true;
  server.hang = true;
  const hung = await askReading(out.session.pages[0]);
  assert.equal(hung.noReading, 'no_answer');
  server.hang = false;

  let session = placeAnswer(out.session, out.session.pages[0].id, hung);
  assert.equal(session.papers[0].typed, true);
  session = askAgain(session, [session.pages[0].id]);
  assert.equal(session.pages[0].state, 'waiting');
  await readWaitingWeb({ get: () => session, update: async (fn) => { session = fn(session); return session; } });
  assert.equal(session.papers.length, 1);
  assert.equal(session.papers[0].form.delivery_no, '800000102', 'the empty form is replaced by the reading');
  assert.equal(session.papers[0].typed, undefined);
});

// ── 5. The photo ──────────────────────────────────────────────────────────────

test('the photo comes from the server and is kept nowhere in the browser', async () => {
  const s = server.addSet([{ kind: 'siv', reading: SIV_B() }]);
  await openAndRead(s);
  const before = await storedKeys();
  const blob = await fetchWebPhoto(100);
  assert.ok(blob instanceof Blob);
  const call = server.calls.find((c) => c.method === 'GET' && c.path === '/incoming/photos/100');
  assert.equal(call.opts.cache, 'no-store', 'not into the browser\'s own cache either');
  assert.equal(call.opts.binary, true);
  assert.deepEqual(await storedKeys(), before);
  assert.deepEqual(await listSessions(), [], 'no read session on this device');
  for (let i = 0; i < localStorage.length; i += 1) {
    assert.doesNotMatch(String(localStorage.getItem(localStorage.key(i))), /bytes-100|blob:/);
  }
});

// ── 6. Removing a photo, closing a set ────────────────────────────────────────

test('a photo removed goes from the server now, and the set\'s count comes down with it', async () => {
  const s = server.addSet([{ kind: 'siv', reading: SIV_B() }, { kind: 'siv', reading: SIV_A()[0] }]);
  const { session } = await openAndRead(s);
  const callsBefore = server.calls.length;
  const next = await removeWebPage(session, session.pages[1].id);
  assert.equal(server.photos.has(101), false);
  assert.equal(server.sets.get(s.id).photo_count, 1);
  assert.equal(next.pages.length, 1);
  assert.equal(server.list().sets[0].arriving, false);
  // One call: the server lowers the count with the photo, so the two never come apart.
  assert.deepEqual(server.calls.slice(callsBefore).map((c) => `${c.method} ${c.path}`), ['DELETE /incoming/photos/101?set_count=lower']);
});

test('a photo removal with no answer, tried again: the count still matches the photos', async () => {
  const s = server.addSet([{ kind: 'siv', reading: SIV_B() }, { kind: 'siv', reading: SIV_A()[0] }]);
  const { session } = await openAndRead(s);
  // The server removed the photo but the answer never came back.
  const realRequest = server.request;
  let lost = true;
  server.request = async (path, opts = {}) => {
    const out = await realRequest(path, opts);
    if (lost && opts.method === 'DELETE') { lost = false; throw Object.assign(new Error('aborted'), { name: 'AbortError', timedOut: true }); }
    return out;
  };
  await assert.rejects(() => removeWebPage(session, session.pages[1].id));
  server.request = realRequest;
  const next = await removeWebPage(session, session.pages[1].id);
  assert.equal(next.pages.length, 1);
  assert.equal(server.sets.get(s.id).photo_count, 1, 'lowered once, not twice');
  assert.equal(server.list().sets[0].arriving, false);
});

test('closing a set tells the server at once; not reached, it says so and the set stays', async () => {
  const s = server.addSet([{ kind: 'siv', reading: SIV_B() }]);
  const { session } = await openAndRead(s);
  server.online = false;
  await assert.rejects(() => closeWebSet(session, 'thrown'));
  assert.equal(server.sets.get(s.id).closed_at, undefined);
  assert.ok(heldWebSession(s.client_key), 'still open here');
  server.online = true;
  await closeWebSet(session, 'thrown');
  assert.equal(server.sets.get(s.id).closed_how, 'thrown');
  assert.deepEqual(server.sets.get(s.id).discard, [100]);
  assert.equal(heldWebSession(s.client_key), null);
  assert.deepEqual(await listRecords(), [], 'nothing waits in the browser');

  // From the list, a set never opened here: thrown away on the server, on the spot.
  const other = server.addSet([{ kind: 'page' }]);
  await throwAwayWebSet(listed(other));
  assert.equal(server.sets.get(other.id).closed_how, 'thrown');
  const held = server.addSet([{ kind: 'page' }], { holder: { device: 'tablet-1', by_name: 'Josie' } });
  await assert.rejects(() => throwAwayWebSet(listed(held)), 'a set another device holds is not thrown away from here');
});

// ── On screen ────────────────────────────────────────────────────────────────

function show() {
  const view = render(React.createElement(ToastProvider, null, React.createElement(ToEnterPage, { website: true })));
  const $ = (id) => view.container.querySelector(`[data-testid="${id}"]`);
  const $$ = (id) => [...view.container.querySelectorAll(`[data-testid="${id}"]`)];
  return { view, $, $$ };
}

test('on screen: To enter lists the sets; one opens with its photo beside the filled form; Confirm enters it and the set leaves', async () => {
  const s = server.addSet([{ kind: 'siv', reading: SIV_B() }]);
  const arriving = server.addSet([{ kind: 'page' }], { photo_count: 4, taken_at: '2026-12-09T02:00:00.000Z' });
  const held = server.addSet([{ kind: 'page' }], { holder: { device: 'tablet-1', by: 2, by_name: 'Josie' }, taken_at: '2026-12-09T03:00:00.000Z' });
  const { view, $, $$ } = show();
  await until(() => $$('toenter-set').length === 3);
  const cardOf = (set) => $$('toenter-set').find((c) => c.getAttribute('data-set-key') === set.client_key);
  assert.equal(cardOf(arriving).querySelector('[data-testid="toenter-open"]').disabled, true, 'a set still arriving does not open');
  assert.equal(cardOf(arriving).querySelector('[data-testid="toenter-set-status"]').textContent, 'Still arriving');
  assert.equal(cardOf(held).querySelector('[data-testid="toenter-set-status"]').textContent, "Open on Josie's device");
  assert.equal(cardOf(held).querySelector('[data-testid="toenter-open"]'), null);
  assert.ok(cardOf(held).querySelector('[data-testid="toenter-takeover"]'), 'only taken over');

  view.click(cardOf(s).querySelector('[data-testid="toenter-open"]'));
  await until(() => $('webset-paper'));
  // The photo beside the form.
  const paper = $('webset-paper');
  assert.match(paper.className, /lg:grid-cols-2/);
  await until(() => paper.querySelector('[data-testid="webset-photo-image"]'));
  assert.match(paper.querySelector('[data-testid="webset-photo-image"]').getAttribute('src'), /^blob:/);
  assert.ok(paper.querySelector('[data-testid="webset-photo-zoom-in"]'));
  assert.ok(paper.querySelector('[data-testid="webset-photo-full"]'));
  assert.equal(paper.getAttribute('data-delivery-no'), '800000102');
  assert.ok([...paper.querySelectorAll("input")].some((i) => i.value === "800000102"), "the Delivery No is in the form");

  // No photo can be added, and nothing of the two-reader review shows.
  assert.equal(view.container.querySelector('input[type="file"]'), null);
  assert.equal($('photofill-take'), null);
  assert.equal($('photofill-choose'), null);
  assert.doesNotMatch(view.container.textContent, /Take photo|Choose photo|Add a photo|second read|agree/i);
  assert.equal($('webset-not-read'), null);

  await until(() => $('webset-confirm') && !$('webset-confirm').disabled);
  view.click($('webset-confirm'));
  await until(() => server.sets.get(s.id).closed_at);
  assert.equal(server.sivs.length, 1);
  const sent = server.calls.find((c) => c.method === 'POST' && c.path === '/incoming').body;
  assert.equal(sent.delivery_no, '800000102');
  assert.deepEqual(sent.photo_ids, [100], 'its photo goes with it, as the tablet sends it');
  assert.equal('delivery_ref' in sent, false, 'no device reference, none invented');
  assert.ok(sent.request_key, 'its own retry key');
  assert.equal(sent.received_at, '2026-12-02', 'the truck\'s day: the printed date less one');
  assert.equal(server.sets.get(s.id).closed_how, 'entered');
  assert.deepEqual(await listRecords(), [], 'nothing waits in the browser');
  assert.deepEqual(await listSessions(), []);
  await until(() => /Entered/.test(view.container.textContent));

  view.click($('webset-close'));
  await until(() => $$('toenter-set').length === 2);
  assert.equal(cardOf(s), undefined, 'gone from To enter');
  view.unmount();
});

test('on screen: a printed sum that does not add up is marked and Confirm waits', async () => {
  const wrong = SIV_B();
  wrong.summary.total += 5000;
  server.addSet([{ kind: 'siv', reading: wrong }]);
  const { view, $ } = show();
  await until(() => $('toenter-open'));
  view.click($('toenter-open'));
  await until(() => $('webset-paper') && $('webset-confirm'));
  await settle(80);
  assert.equal($('webset-confirm').disabled, true);
  assert.ok(view.container.querySelector('[data-testid="review-mark"], [data-testid^="review-mark"]'), 'a mark on the paper');
  assert.match($('webset-summary').textContent, /to check before Confirm/);
  assert.equal(server.sivs.length, 0);
  view.unmount();
});

test('on screen: Answer on an SIV that is not ready to Confirm opens the question, and the answer pairs the line', async () => {
  // Its printed Total does not add up, so Confirm waits; its water article is new here.
  const wrong = SIV_B();
  wrong.summary.total += 5000;
  server.addSet([{ kind: 'siv', reading: wrong }]);
  const known = server.request;
  server.request = async (path, opts = {}) => (path === '/incoming/article-matches'
    ? MATCHES.filter((m) => m.article_no !== '900104') : known(path, opts));
  const { view, $, $$ } = show();
  await until(() => $('toenter-open'));
  view.click($('toenter-open'));
  await until(() => $('webset-paper') && $('webset-confirm'));
  await until(() => $('review-answer-match'));
  assert.equal($('webset-confirm').disabled, true, 'not ready to Confirm');
  view.click($('review-answer-match'));
  await settle();
  const q = $('siv-match-question');
  assert.ok(q, 'Answer opens the question');
  assert.match(q.textContent, /Article 900104/);
  // The likely product is offered from the printed name: tap it.
  view.click([...q.querySelectorAll('[data-testid="siv-match-candidate"]')].find((b) => /SW-5/.test(b.textContent)));
  await settle();
  assert.equal($('siv-match-remember').textContent.trim(), 'Remember');
  view.click($('siv-match-remember'));
  await until(() => !$('siv-match-question'));
  await until(() => /Our product: SW-5 · Sample Water 500ml/.test($('webset-paper').textContent));
  assert.equal($('review-answer-match'), null);
  assert.equal(server.sivs.length, 0, 'nothing is entered');
  assert.equal($$('webset-paper').length, 1);
  view.unmount();
});

test('on screen: the reader off: an empty form to type, the photo beside it, and no line about it', async () => {
  server.addSet([{ kind: 'siv', no_reading: 'off' }]);
  const { view, $ } = show();
  await until(() => $('toenter-open'));
  view.click($('toenter-open'));
  await until(() => $('webset-paper'));
  await until(() => $('webset-photo-image'));
  assert.equal($('webset-not-read'), null, 'no line with the reader off');
  assert.equal($('webset-paper').getAttribute('data-delivery-no'), '');
  assert.ok($('webset-paper').querySelector('input'), 'the form is open to type');
  assert.equal($('webset-confirm').disabled, true);
  view.unmount();
});

test('on screen: the reader over its limit says so in one line; not reached, it offers Try again', async () => {
  const s = server.addSet([{ kind: 'siv', no_reading: 'limit' }]);
  const { view, $ } = show();
  await until(() => $('toenter-open'));
  view.click($('toenter-open'));
  await until(() => $('webset-not-read'));
  assert.equal($('webset-not-read').querySelector('p').textContent, 'Not read: this month\'s limit for the reader is reached.');
  // The reader is back: Try again fills the form.
  const ph = server.photos.get(s.pages[0]);
  ph.no_reading = null;
  ph.reading = SIV_B();
  view.click($('webset-read-again'));
  await until(() => $('webset-paper')?.getAttribute('data-delivery-no') === '800000102');
  assert.equal($('webset-not-read'), null);
  view.unmount();
});

test('on screen: a save that does not reach the server says so and saves nothing; the set stays open', async () => {
  const s = server.addSet([{ kind: 'siv', reading: SIV_B() }]);
  const { view, $ } = show();
  await until(() => $('toenter-open'));
  view.click($('toenter-open'));
  await until(() => $('webset-confirm') && !$('webset-confirm').disabled);
  server.online = false;
  view.click($('webset-confirm'));
  await until(() => /No connection\. Nothing was saved\./.test(view.container.textContent));
  assert.equal(server.sivs.length, 0);
  assert.equal(server.sets.get(s.id).closed_at, undefined);
  assert.deepEqual(await listRecords(), [], 'nothing sits unsent in the browser');
  assert.ok($('webset-paper'), 'the paper is still there to confirm again');

  server.online = true;
  await until(() => $('webset-confirm') && !$('webset-confirm').disabled);
  view.click($('webset-confirm'));
  await until(() => server.sets.get(s.id).closed_at);
  assert.equal(server.sivs.length, 1);
  view.unmount();
});

test('on screen: a set taken over by a tablet is never confirmed here', async () => {
  const s = server.addSet([{ kind: 'siv', reading: SIV_B() }]);
  const { view, $ } = show();
  await until(() => $('toenter-open'));
  view.click($('toenter-open'));
  await until(() => $('webset-confirm') && !$('webset-confirm').disabled);
  server.sets.get(s.id).holder = { device: 'tablet-1', by: 2, by_name: 'Josie' };
  view.click($('webset-confirm'));
  await until(() => !$('webset-screen'));
  assert.equal(server.sivs.length, 0);
  assert.match(view.container.textContent, /Josie took these photos over\. Nothing was entered here\./);
  view.unmount();
});

// ── An SIV save slower than the browser waits ─────────────────────────────────
//
// Production, Dec 18 2026: on the website, Confirm of a two-SIV and a four-SIV set each
// showed its first SIV as "No answer from the server", then "Left out: Already entered"
// and its photo as one to throw away. The server had saved every SIV, photo linked: the
// first save of each set (which also makes the truckload) ran past the 5 seconds every
// request got, the browser stopped waiting, and the list read back afterwards held the
// SIV that save made, so the screen took it for one entered before.

/** The entered SIVs as the Incoming list shows them, as production's did after Confirm. */
function listEnteredSivs() {
  Object.defineProperty(server, 'truckloads', {
    configurable: true,
    get: () => (server.sivs.length ? [{
      id: 900, status: 'open', received_at: '2026-12-02',
      sivs: server.sivs.map((x) => ({ id: x.id, delivery_no: x.delivery_no, created_at: '2026-12-18T00:26:53.000Z' })),
    }] : []),
  });
}
const twoSivSet = () => server.addSet([
  { kind: 'siv', reading: SIV_B() }, ...SIV_A().map((reading) => ({ kind: 'siv', reading })),
]);
const sivPosts = () => server.calls.filter((c) => c.method === 'POST' && c.path === '/incoming');

async function confirmSet(s) {
  const { view, $ } = show();
  await until(() => $('toenter-open'));
  view.click($('toenter-open'));
  await until(() => $('webset-confirm') && !$('webset-confirm').disabled);
  view.click($('webset-confirm'));
  await until(() => server.sets.get(s.id).closed_at || /No answer|Left out/.test(view.container.textContent));
  await settle(80);
  return { view, $ };
}

test('on screen: an SIV save slower than 5 seconds is waited for: every SIV entered, none left out, no photo thrown away', async () => {
  listEnteredSivs();
  server.saveTakesMs = 5500; // the first SIV of a set in production: 4.6 to 5 seconds and more
  const s = twoSivSet();
  const { view, $ } = await confirmSet(s);
  assert.equal(server.sets.get(s.id).closed_how, 'entered', 'Confirm entered the set and closed it');
  assert.deepEqual(server.sets.get(s.id).discard, [], 'no photo of the set is thrown away');
  assert.equal(server.sivs.length, 2);
  assert.equal(sivPosts().length, 2, 'each SIV sent once');
  assert.ok(sivPosts().every((c) => c.opts.timeoutMs === SIV_SAVE_TIMEOUT_MS), 'an SIV save has its own deadline');
  assert.equal($('webset-left-out'), null);
  assert.doesNotMatch(view.container.textContent, /No answer|Left out|thrown away/);
  view.unmount();
});

test('on screen: an SIV save whose answer is lost is asked again under its key: shown entered, never left out', async () => {
  listEnteredSivs();
  server.lostReplies = 1; // saved, and the answer never came
  const s = twoSivSet();
  const { view, $ } = await confirmSet(s);
  assert.equal(server.sets.get(s.id).closed_how, 'entered');
  assert.deepEqual(server.sets.get(s.id).discard, []);
  assert.equal(server.sivs.length, 2, 'never entered twice');
  const [first, again] = sivPosts();
  assert.equal(again.body.delivery_no, first.body.delivery_no, 'the lost one is asked for again');
  assert.equal(again.body.request_key, first.body.request_key, 'under the same key, which the server answers with what it saved');
  // The result says what happened: both SIVs entered, on their truckload.
  await until(() => /800000101/.test(view.container.textContent) && /800000102/.test(view.container.textContent));
  assert.match(view.container.textContent, /SIV 800000102, 800000101|SIV 800000101, 800000102/);
  assert.equal($('webset-left-out'), null);
  assert.doesNotMatch(view.container.textContent, /No answer|Left out|thrown away/);
  view.unmount();
});

test('on screen: no answer even when asked again: never "Left out"; Confirm again goes under its key and shows it entered', async () => {
  listEnteredSivs();
  server.lostReplies = 2; // the first SIV saved, and both answers lost
  const s = twoSivSet();
  const { view, $ } = await confirmSet(s);
  await until(() => /No answer from the server/.test(view.container.textContent));
  assert.equal(server.sivs.length, 2, 'the server holds both');
  assert.equal(server.sets.get(s.id).closed_at, undefined, 'the set stays open');
  assert.equal($('webset-left-out'), null, 'its own SIV on the list is not taken for one entered before');
  assert.doesNotMatch(view.container.textContent, /Left out|thrown away/);

  await until(() => $('webset-confirm') && !$('webset-confirm').disabled);
  view.click($('webset-confirm'));
  await until(() => server.sets.get(s.id).closed_at);
  assert.equal(server.sets.get(s.id).closed_how, 'entered');
  assert.deepEqual(server.sets.get(s.id).discard, []);
  assert.equal(server.sivs.length, 2, 'never entered twice');
  const posts = sivPosts();
  assert.equal(posts.at(-1).body.request_key, posts[0].body.request_key, 'Confirm again under the first key');
  assert.doesNotMatch(view.container.textContent, /No answer|Left out|thrown away/);
  view.unmount();
});

test('an SIV save with no answer even when asked again says so; the server keeps one SIV; no connection is not asked again', async () => {
  server.lostReplies = 2;
  await assert.rejects(
    () => logDeliveryLocalFirst(sivPayload(), { profileKey: 'tester', website: true }),
    (err) => err.message === 'No answer from the server. Try again.',
  );
  assert.equal(sivPosts().length, 2);
  assert.equal(server.sivs.length, 1, 'saved once');
  // Save again (Try again): the same key, answered with the SIV saved.
  const out = await logDeliveryLocalFirst(sivPayload(), { profileKey: 'tester', website: true });
  assert.equal(out.synced, true);
  assert.equal(server.sivs.length, 1);
  assert.equal(new Set(sivPosts().map((c) => c.body.request_key)).size, 1);

  server.online = false;
  await assert.rejects(() => logDeliveryLocalFirst(sivPayload({ delivery_no: '0061002' }), { profileKey: 'tester', website: true }));
  assert.equal(sivPosts().length, 4, 'nothing was sent, so it is not asked again');
});

// ── 7. The typed SIV, with no reference ───────────────────────────────────────

const sivPayload = (over = {}) => formToPayload(sivToFormState({
  delivery_no: '0061001', received_at: '2026-12-09', printed_total: '1,000.00',
  lines: [{ article_no: '900001', cases: 10, unit_price: '100.00', product_id: 1 }],
  ...over,
}));

test('an SIV saved on the website asks for no device reference: sent at once, with none', async () => {
  const out = await logDeliveryLocalFirst(sivPayload(), { profileKey: 'tester', website: true });
  assert.equal(out.synced, true);
  assert.equal(out.deliveryRef, null);
  const sent = server.calls.find((c) => c.method === 'POST' && c.path === '/incoming').body;
  assert.equal('delivery_ref' in sent, false);
  assert.ok(sent.request_key);
  assert.equal(server.count('POST', /stations\/register/), 0, 'never a station');
  assert.deepEqual(await listRecords(), []);

  // Refused by the server: its own words. Not reached: it says so, and nothing is saved.
  const dup = await logDeliveryLocalFirst(sivPayload(), { profileKey: 'tester', website: true });
  assert.equal(dup.refused, 'SIV 0061001 is already entered.');
  server.online = false;
  await assert.rejects(
    () => logDeliveryLocalFirst(sivPayload({ delivery_no: '0061002' }), { profileKey: 'tester', website: true }),
    (err) => err.message === 'No connection. Nothing was saved.' && err.websiteNotSaved === true,
  );
  assert.equal(server.sivs.length, 1);
  assert.deepEqual(await listRecords(), []);
});

// ── The Android build: unchanged ──────────────────────────────────────────────

test('Android unchanged: an SIV saved on a tablet still carries its device reference and goes through the outbox', async () => {
  await nativeStore.setJson(STATION_KEY, { device_key: 'test-device', station_number: 1 });
  const post = api.post;
  api.post = async () => ({ registered_at: '2026-12-01T00:00:00.000Z' });
  await ensureStationRegistered();
  api.post = post;
  server.online = false; // blind: it waits on the device, as before
  const out = await logDeliveryLocalFirst(sivPayload(), { profileKey: 'tester' });
  assert.match(out.deliveryRef, /^1-DEL-\d{5}$/);
  assert.equal(out.synced, false);
  const [rec] = await listRecords();
  assert.equal(rec.payload.delivery_ref, out.deliveryRef);
  assert.equal(rec.entity_type, 'delivery');
});

test('Android unchanged: To enter on a tablet opens a set into a read session on the device, read by its own reader', async () => {
  const s = server.addSet([{ kind: 'page' }]);
  const files = [];
  __setPhotoSetIo({
    request: (...a) => server.request(...a), online: () => true,
    readBytes: async () => new Blob(['x']), removeFile: async () => {},
    savePhoto: async () => { files.push(1); return { id: `f${files.length}`, path: `/data/f${files.length}.jpg`, url: 'file:///f.jpg', w: 10, h: 10 }; },
  });
  __setSecondReadingIo({ online: () => false });
  const view = render(React.createElement(ToastProvider, null, React.createElement(ToEnterPage)));
  const $ = (id) => view.container.querySelector(`[data-testid="${id}"]`);
  await until(() => $('toenter-open'));
  view.click($('toenter-open'));
  await until(() => files.length === 1);
  await until(() => $('photofill-screen') || view.container.querySelector('[role="dialog"]'));
  assert.equal($('webset-screen'), null, 'never the website\'s review');
  const get = server.calls.find((c) => c.method === 'GET' && /^\/incoming\/photos\/\d+$/.test(c.path));
  assert.notEqual(get.opts.cache, 'no-store', 'downloaded to keep on the device, as before');
  assert.equal((await listSessions()).length, 1, 'a read session on the device');
  assert.equal(server.count('POST', /\/reading$/), 0, 'the page asks the server for nothing: the tablet reads it itself first');
  view.unmount();
});

test('Android unchanged: a tablet\'s own reading is never taken for the only one, and two readings are still compared', () => {
  const device = { id: 'pg-1', photo: { id: 'p1' }, ...placePage(paperRead(sivPages(TRUCK.sivB)[0])) };
  assert.equal(device.placed.only_reading, undefined);
  const second = clone(device.placed);
  second.header.load_no = '5550007';
  const records = new Map([[device.id, { page_id: device.id, page_kind: 'siv', state: 'done', reading: second, photo_id: 1, at: 't1' }]]);
  const [paper] = buildReviewPapers([device], [], { records, serverOff: false }).papers;
  assert.equal(paper.second.state, 'both');
  assert.equal(paper.oneReader, undefined);
  assert.equal(paper.typed, undefined);
  assert.ok(open(sivMarks(paper)).some((m) => m.type === 'differ'), 'the two readings differ: marked, as before');

  // With no second reading the tablet's paper is built exactly as before this piece.
  const alone = rebuild({ ...newSession(), pages: [device] }).papers[0];
  assert.equal(alone.oneReader, undefined);
  assert.equal(alone.returnsRead ?? null, null);
});
