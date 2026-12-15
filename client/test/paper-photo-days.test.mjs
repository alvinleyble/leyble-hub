// Paper photos kept 14 days (ADR 0023) — the device's half: a waiting paper goes with its
// photos on the day after its oldest photo's fourteenth day and "To enter" says how many in
// one line (unless the server keeps photos for years, ADR 0026); a waiting paper's card says the day its photo is kept until; a photo removed
// shows one plain line, never a broken picture, from the device's copy or the server's;
// and a removed photo is never sent to the server or its second reader again. Every
// number and paper here is invented (fixtures/syntheticPapers).
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { render, React, act } from './render.mjs';
import { api } from '../src/api/client.js';
import { ToastProvider } from '../src/components/ui/Toast.jsx';
import { __resetMemoryBackend, nativeStore } from '../src/offline/nativeStore.js';
import { PHOTOS_KEPT_FOR_YEARS_KEY, SECOND_READER_OFF_KEY } from '../src/offline/keys.js';
import { __clearOutbox } from '../src/offline/outbox.js';
import { __resetIssuance } from '../src/offline/station.js';
import { __clearBackOfficeCache } from '../src/offline/backOfficeCache.js';
import {
  keepPhotos, listKeptPhotos, listSessions, loadSession, photosForTruckload, saveSession,
} from '../src/offline/paperPhotos.js';
import { __setPhotoExpiryIo, expireOldPhotos } from '../src/offline/photoExpiry.js';
import { __setSecondReadingIo, loadSecondReadings, runSecondReadings } from '../src/offline/secondReadings.js';
import {
  expiringPageIds, newSession, onlyRemovedNotice, paperKeptUntil, placePage, rebuild, sessionKeptUntil, waitingGroups,
} from '../src/pages/incoming/photo/photoSession.js';
import { manilaDay } from '../src/utils/sivArchive.js';
import { TRUCK, paperRead, sivPages } from './fixtures/syntheticPapers.mjs';

const IncomingPage = (await import('../src/pages/incoming/IncomingPage.jsx')).default;
const ToEnterPage = (await import('../src/pages/incoming/ToEnterPage.jsx')).default;
const { PaperPhotoStrip, ServerPaperPhoto } = await import('../src/pages/incoming/photo/PaperPhotos.jsx');
const { SivReviewCard } = await import('../src/pages/incoming/photo/ReviewPaperCard.jsx');
const { reviewState } = await import('../src/pages/incoming/photo/photoSession.js');

const settle = (ms = 40) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const $ = (root, id) => root.querySelector(`[data-testid="${id}"]`);
const $$ = (root, id) => [...root.querySelectorAll(`[data-testid="${id}"]`)];

// A moment on a Manila day.
const manila = (day, time = '09:00:00') => `${day}T${time}+08:00`;
const DAY0 = manila('2026-11-01', '15:00:00'); // kept until Nov 15, gone from Nov 16
const DAY14 = new Date(manila('2026-11-15', '22:00:00'));
const DAY15 = new Date(manila('2026-11-16', '07:00:00'));

let n = 0;
const PHOTO_URL = 'data:image/gif;base64,R0lGODlhAQABAAAAACw=';
function page(doc, addedAt, over = {}) {
  n += 1;
  return {
    id: `pd-${n}`, added_at: addedAt, photo: { id: `p${n}`, path: `/data/files/photos/${n}.jpg`, url: PHOTO_URL, w: 1800, h: 2600 },
    ...placePage(doc), ...over,
  };
}
const sivDocs = (spec) => sivPages(spec).map((p) => paperRead(p));
/** A set of papers by photo holding these pages, as photoSession builds it. */
const setOf = (pages, over = {}) => rebuild({ ...newSession(), created_at: DAY0, day: '2026-12-02', pages, ...over });

let filesRemoved = [];
let serverDiscards = [];
let saved = {};
beforeEach(async () => {
  saved = { get: api.get, post: api.post, request: api.request, del: api.del };
  await __resetMemoryBackend();
  __resetIssuance();
  await __clearOutbox();
  await __clearBackOfficeCache();
  localStorage.setItem('activeProfile', 'josie@leyblestore.com');
  filesRemoved = [];
  serverDiscards = [];
  __setPhotoExpiryIo({
    removeFile: async (path) => { filesRemoved.push(path); },
    discardServer: async (ids, keep) => { serverDiscards.push({ ids, keep }); },
  });
  api.get = async (path) => {
    if (path === '/partnerkonnect/check') throw Object.assign(new Error('not found'), { status: 404 });
    return [];
  };
});
afterEach(() => {
  __setPhotoExpiryIo(null);
  __setSecondReadingIo(null);
  Object.assign(api, saved);
  localStorage.clear();
});

// ── The rule on a set ────────────────────────────────────────────────────────

test('a waiting paper goes whole, on the day after its OLDEST photo\'s fourteenth day', () => {
  const [a1, a2] = sivDocs(TRUCK.sivA);
  const [b1] = sivDocs(TRUCK.sivB);
  // SIV A's second page was added five days after its first; SIV B a week later.
  const s = setOf([page(a1, DAY0), page(a2, manila('2026-11-06')), page(b1, manila('2026-11-08'))]);
  const [paperA, paperB] = ['800000101', '800000102'].map((no) => s.papers.find((p) => p.form.delivery_no === no));
  assert.equal(paperA.pageIds.length, 2);
  assert.equal(paperKeptUntil(s, paperA), '2026-11-15', 'counted from its first page');
  assert.equal(paperKeptUntil(s, paperB), '2026-11-22');
  assert.equal(sessionKeptUntil(s), '2026-11-15', 'the set: the first day any of it goes');

  assert.deepEqual(expiringPageIds(s, DAY14), [], 'day 14: everything stays');
  assert.deepEqual(expiringPageIds(s, DAY15).sort(), [...paperA.pageIds].sort(), 'day 15: SIV A, both its pages, and only it');
  assert.deepEqual(expiringPageIds(s, new Date(manila('2026-11-23'))).length, 3);
});

test('an entered paper\'s photos are not waiting: they are kept with the paper, not taken out of the set', () => {
  const [b1] = sivDocs(TRUCK.sivB);
  const [a1] = sivDocs(TRUCK.sivA);
  const s0 = setOf([page(b1, DAY0), page(a1, DAY0)]);
  const s = { ...s0, papers: s0.papers.map((p) => (p.form.delivery_no === '800000102' ? { ...p, entered: { at: DAY0, synced: true } } : p)) };
  assert.equal(waitingGroups(s).length, 1);
  assert.deepEqual(expiringPageIds(s, DAY15), s.papers.find((p) => !p.entered).pageIds);
});

// ── Applying it on the device ────────────────────────────────────────────────

test('day 15: the waiting papers go with their photos, their files and the server\'s copies too; To enter says how many', async () => {
  const [a1, a2] = sivDocs(TRUCK.sivA);
  const s = await saveSession(setOf([page(a1, DAY0), page(a2, DAY0)]));
  const paths = s.pages.map((p) => p.photo.path);

  assert.deepEqual(await expireOldPhotos({ now: DAY14 }), { kept: 0, waiting: 0 });
  assert.equal((await loadSession(s.id)).pages.length, 2, 'day 14: still there');
  assert.deepEqual(filesRemoved, []);

  assert.deepEqual(await expireOldPhotos({ now: DAY15 }), { kept: 0, waiting: 2 });
  const after = await loadSession(s.id);
  assert.equal(after.pages.length, 0);
  assert.equal(after.papers.length, 0, 'no card left that cannot be entered');
  assert.equal(after.removed.count, 2);
  assert.ok(onlyRemovedNotice(after));
  assert.deepEqual(filesRemoved.sort(), paths.sort(), 'the photo files are deleted');
  assert.deepEqual(serverDiscards, [{ ids: s.pages.map((p) => p.id), keep: [] }], 'the server\'s copies thrown away as for a set thrown away');
  assert.deepEqual(await expireOldPhotos({ now: DAY15 }), { kept: 0, waiting: 0 }, 'never twice');

  // To enter: the one line, and OK takes it away. No set to open: nothing is left.
  const r = render(React.createElement(ToastProvider, null, React.createElement(ToEnterPage, { now: DAY15 })));
  await settle(80);
  const notice = $(r.container, 'photofill-removed-notice');
  assert.ok(notice);
  assert.equal($(notice, 'photofill-removed').textContent, '2 photos not entered within 14 days were removed.');
  assert.equal($(r.container, 'toenter-open'), null);
  await act(async () => { $(notice, 'photofill-removed-ok').click(); });
  await settle(40);
  assert.equal($(r.container, 'photofill-removed-notice'), null);
  assert.deepEqual(await listSessions(), []);
  r.unmount();
});

test('To enter runs the 14 days itself, and a set still waiting says the day its photos are kept until', async () => {
  const [a1] = sivDocs(TRUCK.sivA);
  const [b1] = sivDocs(TRUCK.sivB);
  // SIV A from Nov 1 goes on Nov 16; SIV B from Nov 8 stays, kept until Nov 22.
  await saveSession(setOf([page(a1, DAY0), page(b1, manila('2026-11-08'))]));
  const r = render(React.createElement(ToastProvider, null, React.createElement(ToEnterPage, { now: DAY15 })));
  await settle(80);
  const card = $(r.container, 'toenter-set');
  assert.ok($(card, 'toenter-open'), 'the rest of the set is still there to open');
  assert.equal($(card, 'photofill-kept-until').textContent, 'Photos kept until Nov 22');
  assert.equal($(card, 'photofill-removed').textContent, '1 photo not entered within 14 days was removed.');
  assert.equal($(card, 'toenter-set-count').textContent, '1 photo');
  assert.equal($(card, 'toenter-set-status').textContent, 'Open here');
  assert.equal(filesRemoved.length, 1);
  r.unmount();
  // Incoming Supplies counts it on its button.
  const inc = render(React.createElement(ToastProvider, null, React.createElement(IncomingPage, { now: DAY15 })));
  await settle(80);
  assert.equal($(inc.container, 'incoming-to-enter').textContent, 'To enter (1)');
  assert.equal($(inc.container, 'photofill-unfinished'), null, 'no list of sets on Incoming itself');
  inc.unmount();
});

test('a server that keeps photos for years (R2): a waiting paper is never removed, and no "kept until" is shown', async () => {
  await nativeStore.setJson(PHOTOS_KEPT_FOR_YEARS_KEY, true);
  const [a1] = sivDocs(TRUCK.sivA);
  const s = await saveSession(setOf([page(a1, DAY0)]));
  assert.deepEqual(await expireOldPhotos({ now: new Date(manila('2027-06-01')) }), { kept: 0, waiting: 0 });
  assert.equal((await loadSession(s.id)).pages.length, 1, 'still there months later');
  assert.deepEqual(filesRemoved, []);
  const r = render(React.createElement(ToastProvider, null, React.createElement(ToEnterPage, { now: DAY15 })));
  await settle(80);
  assert.ok($(r.container, 'toenter-set'));
  assert.equal($(r.container, 'photofill-kept-until'), null);
  r.unmount();
});

test('a waiting paper\'s card says, in one small line, the day its photo is kept until; an entered one does not', () => {
  const [b1] = sivDocs(TRUCK.sivB);
  const s = setOf([page(b1, manila('2026-12-14', '10:00:00'))]);
  const state = reviewState(s, { truckloads: [] });
  const card = (view, extra = {}) => render(React.createElement(SivReviewCard, {
    view, onPaper: () => {}, onAccept: () => {}, productById: new Map(), onAnswer: () => {}, onChangeMatch: () => {},
    onPhotos: () => {}, actions: null, keptUntil: paperKeptUntil(s, view.paper), ...extra,
  }));
  const r = card(state.view[0]);
  const line = $(r.container, 'review-photo-kept-until');
  assert.equal(line.textContent, 'Photo kept until Dec 28');
  assert.match(line.className, /text-sm/);
  assert.match(line.className, /text-slate-700/);
  r.unmount();
  const entered = { ...state.view[0], paper: { ...state.view[0].paper, entered: { at: 'x', synced: true } } };
  const r2 = card(entered, { photosRemoved: true });
  assert.equal($(r2.container, 'review-photo-kept-until'), null);
  assert.equal($(r2.container, 'review-siv-photos'), null, 'no button to open a photo that is gone');
  assert.equal($(r2.container, 'review-siv-photos-removed').textContent, 'Photo removed 14 days after it was added');
  r2.unmount();
});

test('this device\'s kept photo of an entered SIV goes on day 15 too: the record stays and the truckload says so', async () => {
  await keepPhotos([
    { id: 'k1', photo: { path: '/data/files/photos/k1.jpg', url: PHOTO_URL }, added_at: DAY0, page: { n: 1, of: 1 },
      paper: { kind: 'siv', number: '800000101' }, truckload: { id: 41, number: '5550001' } },
    { id: 'k2', photo: { path: '/data/files/photos/k2.jpg', url: PHOTO_URL }, added_at: DAY0, page: { n: null, of: null },
      paper: { kind: 'manifest', number: '5550001' }, truckload: { id: 41, number: '5550001' } },
  ]);
  const sivs = [{ delivery_no: '800000101', load_no: '5550001' }];
  // Shown as removed from its day on, even before the files are deleted.
  const early = await photosForTruckload({ sivs, truckload: { id: 41 }, now: DAY15 });
  assert.deepEqual([early.count, early.removed], [0, 2]);
  assert.equal((await photosForTruckload({ sivs, truckload: { id: 41 }, now: DAY14 })).count, 2, 'day 14: both there');

  assert.deepEqual(await expireOldPhotos({ now: DAY15 }), { kept: 2, waiting: 0 });
  assert.deepEqual(filesRemoved.sort(), ['/data/files/photos/k1.jpg', '/data/files/photos/k2.jpg']);
  const held = await listKeptPhotos();
  assert.equal(held.length, 2, 'the records stay');
  assert.ok(held.every((p) => p.photo === null && p.removed_at === DAY15.toISOString()));

  const photos = await photosForTruckload({ sivs, truckload: { id: 41 }, now: DAY15 });
  const strip = render(React.createElement(PaperPhotoStrip, {
    photos: [...photos.manifest.map((p) => ({ ...p, paperName: 'Load manifest' })), ...photos.sivs.get('800000101')],
    name: 'Photo',
  }));
  assert.equal(strip.container.querySelector('img'), null, 'never a broken picture');
  assert.deepEqual($$(strip.container, 'paper-photo-removed').map((p) => p.textContent),
    ['2 photos removed 14 days after they were added (Nov 16, 2026)']);
  strip.unmount();
});

test('the server\'s photo of an SIV: a removed page is one plain line and is never fetched', async () => {
  const fetched = [];
  api.get = async (path) => {
    if (path === '/incoming/photos?delivery_id=7') {
      return [
        { id: 901, page_n: 1, page_of: 2, added_at: DAY0, removed_at: DAY15.toISOString() },
        { id: 902, page_n: 2, page_of: 2, added_at: manila('2026-11-10'), removed_at: null },
      ];
    }
    if (path === '/incoming/photos?delivery_id=8') return [{ id: 903, page_n: 1, page_of: 1, added_at: DAY0, removed_at: DAY15.toISOString() }];
    return [];
  };
  api.request = async (path) => { fetched.push(path); return new Blob(['jpeg'], { type: 'image/jpeg' }); };
  const both = render(React.createElement(ServerPaperPhoto, { deliveryId: 7, name: 'SIV 800000101' }));
  await settle(60);
  assert.equal($(both.container, 'siv-server-photo-removed').textContent, 'Photo removed 14 days after it was added (Nov 16, 2026)');
  assert.ok($(both.container, 'siv-server-photo-thumb').querySelector('img'), 'the page still kept shows');
  assert.deepEqual(fetched, ['/incoming/photos/902'], 'the removed one is never asked for');
  both.unmount();

  fetched.length = 0;
  const gone = render(React.createElement(ServerPaperPhoto, { deliveryId: 8, name: 'SIV 800000102' }));
  await settle(60);
  assert.equal($(gone.container, 'siv-server-photo-removed').textContent, 'Photo removed 14 days after it was added (Nov 16, 2026)');
  assert.equal(gone.container.querySelector('img'), null);
  assert.equal($(gone.container, 'siv-server-photo-thumb'), null);
  assert.deepEqual(fetched, []);
  gone.unmount();
});

// ── Never sent again ─────────────────────────────────────────────────────────

test('a page past its fourteen days is never sent; a photo the server removed is not read, and the reader is not taken for off', async () => {
  const [b1] = sivDocs(TRUCK.sivB);
  const [a1] = sivDocs(TRUCK.sivA);
  const old = page(b1, DAY0);
  const fresh = page(a1, new Date().toISOString());
  const session = { ...setOf([old, fresh]), created_at: DAY0 };
  const sent = [];
  __setSecondReadingIo({
    online: () => true,
    sessions: async () => [session],
    readBytes: async () => new Blob(['jpeg'], { type: 'image/jpeg' }),
    request: async (path, opts = {}) => {
      sent.push(path);
      // The server already removed this photo (sent again after its fourteen days).
      if (path.startsWith('/incoming/photos?')) throw Object.assign(new Error('removed'), { status: 410 });
      return {};
    },
  });
  await nativeStore.setJson(SECOND_READER_OFF_KEY, false);
  await runSecondReadings();
  assert.equal(sent.length, 1, 'only the page within its fourteen days was sent');
  const records = await loadSecondReadings();
  assert.equal(records.has(old.id), false, 'the old page was never sent');
  assert.deepEqual([records.get(fresh.id).state, records.get(fresh.id).why], ['off', 'removed']);
  assert.equal(await nativeStore.getJson(SECOND_READER_OFF_KEY), false, 'the second reader is not taken for off');

  // And a page whose photo is kept but answered "removed" by the reading route stops too.
  sent.length = 0;
  const later = page(sivDocs(TRUCK.sivB)[0], new Date().toISOString());
  const s2 = { ...setOf([later]), created_at: new Date().toISOString() };
  __setSecondReadingIo({
    online: () => true,
    sessions: async () => [s2],
    readBytes: async () => new Blob(['jpeg'], { type: 'image/jpeg' }),
    request: async (path) => {
      sent.push(path);
      if (path.startsWith('/incoming/photos?')) return { id: 77 };
      return { photo_id: 77, reading: null, no_reading: 'removed' };
    },
  });
  await runSecondReadings();
  const r = (await loadSecondReadings()).get(later.id);
  assert.deepEqual([r.state, r.why, r.photo_id], ['off', 'removed', 77]);
  await runSecondReadings();
  assert.equal(sent.length, 2, 'asked once, never again');
  assert.equal(manilaDay(DAY15), '2026-11-16');
});
