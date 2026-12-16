// ADR 0027 #7 (piece 5) — the WhatsApp Report on the website: Report opens WhatsApp in a
// new tab with the message typed in (wa.me's link), and Save photos saves the SIV's
// photos from the server, named in page order, to drag into the chat. An SIV with no
// photo has no Save photos and its message goes alone. A read or a save that fails says
// one short line. The Android build is unchanged: the tablet still hands the text and
// every photo to the WhatsApp app, and shows no Save photos. The website side is driven
// through the explicit `website` argument (the switch reads off in the test loader).
// Every value here is invented.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { render, React, act } from './render.mjs';
import { api } from '../src/api/client.js';
import { ToastProvider } from '../src/components/ui/Toast.jsx';
import { __resetMemoryBackend } from '../src/offline/nativeStore.js';
import { __clearOutbox, listRecords } from '../src/offline/outbox.js';
import {
  __setWhatsAppShare, photoFileName, savePhotosToComputer, serverPhotosOf, whatsAppLink,
} from '../src/pages/incoming/whatsAppShare.js';

const { SivDetail, SAVE_PHOTOS, PHOTOS_NOT_READ, PHOTOS_NOT_SAVED } = await import('../src/pages/incoming/SivDetail.jsx');

const h = React.createElement;
const settle = (ms = 40) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const click = (el) => act(() => { el.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
const jpeg = (s) => new Blob([s], { type: 'image/jpeg' });

let saved = {};
let opened = [];
let clicked = [];
let realOpen;
let realClick;
beforeEach(async () => {
  saved = { get: api.get, post: api.post, request: api.request };
  await __resetMemoryBackend();
  await __clearOutbox();
  localStorage.setItem('activeProfile', 'josie');
  opened = [];
  clicked = [];
  realOpen = window.open;
  window.open = (...args) => { opened.push(args); return null; };
  // A saved file is an <a download> clicked: catch the click instead of navigating.
  realClick = window.HTMLAnchorElement.prototype.click;
  window.HTMLAnchorElement.prototype.click = function click() { clicked.push({ name: this.download, href: this.href }); };
});
afterEach(() => {
  Object.assign(api, saved);
  window.open = realOpen;
  window.HTMLAnchorElement.prototype.click = realClick;
  __setWhatsAppShare(null);
  localStorage.clear();
});

// ── The link and the files ───────────────────────────────────────────────────

test('the link is wa.me\'s with the message typed in and no chat picked', () => {
  assert.equal(whatsAppLink('Good day.\nAR: ₱1.00'), 'https://wa.me/?text=Good%20day.%0AAR%3A%20%E2%82%B11.00');
});

test('the server\'s photos in page order, the removed ones left out; none for an SIV with no server id', async () => {
  const asked = [];
  api.get = async (path) => {
    asked.push(path);
    return [
      { id: 12, page_n: 2, page_of: 3 }, { id: 11, page_n: 1, page_of: 3 },
      { id: 13, page_n: 3, page_of: 3, removed_at: '2026-12-01T00:00:00Z' },
    ];
  };
  assert.deepEqual((await serverPhotosOf(70)).map((p) => p.id), [11, 12]);
  assert.deepEqual(asked, ['/incoming/photos?delivery_id=70']);
  assert.deepEqual(await serverPhotosOf('local-3'), []);
  assert.deepEqual(asked.length, 1, 'nothing asked for an SIV with no server id');
  api.get = async () => { throw new Error('Failed to fetch'); };
  await assert.rejects(serverPhotosOf(70), 'no connection is a failed read, not "no photos"');
});

test('the files are named so their page order is plain', () => {
  assert.equal(photoFileName('801319259', 1, 2, 'image/jpeg'), 'SIV 0801319259 page 1 of 2.jpg');
  assert.equal(photoFileName('801319259', 2, 2, 'image/png'), 'SIV 0801319259 page 2 of 2.png');
  assert.equal(photoFileName('801319259', 1, 1, 'image/jpeg'), 'SIV 0801319259.jpg');
  assert.equal(photoFileName(null, 1, 1, ''), 'SIV.jpg');
});

test('saving reads every photo first, then saves them in order; one that fails saves nothing', async () => {
  const downloads = [];
  api.request = async (path) => jpeg(path);
  const out = await savePhotosToComputer({
    photos: [{ id: 11 }, { id: 12 }], deliveryNo: '801319259', gapMs: 0,
    download: (blob, name) => downloads.push(name),
  });
  assert.deepEqual(out, { ok: true, names: ['SIV 0801319259 page 1 of 2.jpg', 'SIV 0801319259 page 2 of 2.jpg'] });
  assert.deepEqual(downloads, out.names);

  downloads.length = 0;
  api.request = async (path) => { if (path.endsWith('12')) throw Object.assign(new Error('Gone'), { status: 410 }); return jpeg(path); };
  assert.deepEqual(await savePhotosToComputer({
    photos: [{ id: 11 }, { id: 12 }], deliveryNo: '801319259', gapMs: 0, download: (b, n) => downloads.push(n),
  }), { ok: false });
  assert.deepEqual(downloads, [], 'no half set left behind');
  assert.deepEqual(await savePhotosToComputer({ photos: [] }), { ok: false });
});

// ── On screen ────────────────────────────────────────────────────────────────

const SIV = {
  id: 70, delivery_no: '801319259', load_no: '0051001', supplier_name: 'Coca-Cola', printed_total: '35331.70',
  total_rule: 'plain', payment_terms_days: 10, received_at: '2026-12-14T16:00:00Z',
  items: [{ id: 1, article_no: '900001', cases: 10, unit_cost: '3533.17', quantity_received: '10', product_name: 'Test Cola 1L', unit: 'case' }],
  returned_empties: [{ id: 1, size_name: '1L', cases: 4, deposit_per_case: '2520.00' }],
  history: [],
};
const ROW = {
  id: 70, truck_day: '2026-12-15', due_date: '2026-12-25',
  pk_check: { outcome: 'differs', should_ask: 2525170, pk_total: 2595170, gap: 70000, amount_differs: true, due_differs: false, pk_due_date: '2026-12-25' },
};
const MESSAGE = [
  'Good day. Please verify Delivery No. 0801319259 (Dec 15, 2026).',
  '',
  'Our computation: ₱25,251.70',
  '(Total ₱35,331.70 − empties ₱10,080.00)',
  'AR: ₱25,951.70',
  'Difference: ₱700.00 more in the AR',
  '',
  'Due in the AR: Dec 25, 2026.',
];
const TWO_PAGES = [{ id: 2, page_n: 2, page_of: 2 }, { id: 1, page_n: 1, page_of: 2 }];

function mount(props = {}) {
  return render(h(ToastProvider, null, h(SivDetail, { delivery: SIV, sheetRow: ROW, ...props })));
}
const q = (view, id) => view.container.querySelector(`[data-testid="${id}"]`);

test('website: Report and Save photos, two short labels and nothing explaining', async () => {
  api.get = async (path) => (path === '/incoming/photos?delivery_id=70' ? TWO_PAGES : []);
  const view = mount({ website: true });
  await settle();
  assert.match(q(view, 'siv-report').textContent, /^Report$/);
  assert.equal(q(view, 'siv-save-photos').textContent, SAVE_PHOTOS);
  assert.equal(SAVE_PHOTOS, 'Save photos');
  assert.equal(q(view, 'siv-photos-not-read'), null);
  view.unmount();
});

test('website: Report opens WhatsApp in a new tab with the message typed in, "SIV attached." for the photos dragged in', async () => {
  api.get = async (path) => (path === '/incoming/photos?delivery_id=70' ? TWO_PAGES : []);
  api.request = async () => { throw new Error('photos are not read for the message on the website'); };
  api.post = async () => ({ ok: true });
  let reported = null;
  const view = mount({ website: true, onReported: (id, at) => { reported = { id, at }; } });
  await settle();
  await click(q(view, 'siv-report'));
  await settle(80);
  assert.equal(opened.length, 1);
  assert.equal(opened[0][0], whatsAppLink([...MESSAGE, 'SIV attached. Thank you.'].join('\n')));
  assert.equal(opened[0][1], '_blank');
  assert.equal(reported?.id, 70, 'the tap is recorded as on the tablet');
  assert.equal(clicked.length, 0, 'Report saves no file');
  view.unmount();
});

test('website: Save photos saves both pages from the server, in page order', async () => {
  api.get = async (path) => (path === '/incoming/photos?delivery_id=70' ? TWO_PAGES : []);
  const fetched = [];
  api.request = async (path) => { fetched.push(path); return jpeg(path); };
  const view = mount({ website: true });
  await settle();
  await click(q(view, 'siv-save-photos'));
  await settle(500);
  assert.deepEqual(fetched, ['/incoming/photos/1', '/incoming/photos/2']);
  assert.deepEqual(clicked.map((c) => c.name), ['SIV 0801319259 page 1 of 2.jpg', 'SIV 0801319259 page 2 of 2.jpg']);
  assert.ok(clicked.every((c) => c.href.startsWith('blob:')));
  assert.equal(opened.length, 0, 'Save photos opens no WhatsApp');
  view.unmount();
});

test('website: an SIV with no photo shows no Save photos, and its message goes alone', async () => {
  api.get = async () => [];
  api.post = async () => ({ ok: true });
  const view = mount({ website: true });
  await settle();
  assert.equal(q(view, 'siv-save-photos'), null);
  await click(q(view, 'siv-report'));
  await settle(80);
  assert.equal(opened[0][0], whatsAppLink([...MESSAGE, 'Thank you.'].join('\n')));
  view.unmount();
});

test('website: a failed read says one short line; a failed save says one short line', async () => {
  api.get = async () => { throw new Error('Failed to fetch'); };
  const failed = mount({ website: true });
  await settle();
  assert.equal(q(failed, 'siv-photos-not-read').textContent, PHOTOS_NOT_READ);
  assert.equal(PHOTOS_NOT_READ, 'Photos could not be read.');
  assert.equal(q(failed, 'siv-save-photos'), null);
  assert.ok(q(failed, 'siv-report'), 'the message can still go alone');
  failed.unmount();

  api.get = async (path) => (path === '/incoming/photos?delivery_id=70' ? TWO_PAGES : []);
  api.request = async () => { throw new Error('Failed to fetch'); };
  const view = mount({ website: true });
  await settle();
  await click(q(view, 'siv-save-photos'));
  await settle(80);
  assert.match(view.text(), new RegExp(PHOTOS_NOT_SAVED.replace('.', '\\.')));
  assert.equal(PHOTOS_NOT_SAVED, 'Photos could not be saved.');
  assert.equal(clicked.length, 0);
  view.unmount();
});

test('website: no photos are read for an SIV that matches the AR (no Report there)', async () => {
  const asked = [];
  api.get = async (path) => { asked.push(path); return TWO_PAGES; };
  const view = mount({ website: true, sheetRow: { ...ROW, pk_check: { ...ROW.pk_check, outcome: 'matches' } } });
  await settle();
  assert.equal(q(view, 'siv-report'), null);
  assert.equal(q(view, 'siv-save-photos'), null);
  assert.deepEqual(asked, []);
  view.unmount();
});

// ── The Android build is unchanged ───────────────────────────────────────────

test('Android: Report hands the text and every photo to the WhatsApp app; no Save photos, no tab, nothing read beforehand', async () => {
  const shared = [];
  __setWhatsAppShare({ share: async (o) => { shared.push(o); return { app: 'com.whatsapp' }; } });
  const asked = [];
  api.get = async (path) => { asked.push(path); return path === '/incoming/photos?delivery_id=70' ? TWO_PAGES : []; };
  api.request = async (path) => {
    if (path.startsWith('/incoming/photos/')) return jpeg('page');
    throw new Error('Failed to fetch');
  };
  api.post = async () => { throw new Error('Failed to fetch'); };
  const view = mount({ website: false });
  await settle();
  assert.deepEqual(asked, [], 'the tablet reads no photos until Report is tapped');
  assert.equal(q(view, 'siv-save-photos'), null);
  assert.equal(q(view, 'siv-report').disabled, false);
  await click(q(view, 'siv-report'));
  await settle(80);
  assert.equal(shared.length, 1);
  assert.equal(shared[0].files.length, 2, 'both pages go with it');
  assert.equal(shared[0].text, [...MESSAGE, 'SIV attached. Thank you.'].join('\n'));
  assert.equal(opened.length, 0, 'no browser tab');
  assert.equal(clicked.length, 0, 'no file saved');
  assert.equal((await listRecords()).filter((r) => r.entity_type === 'siv_reported').length, 1, 'recorded through the outbox');
  view.unmount();
});

test('Android: the build reads the switch off, so SivDetail takes the tablet\'s path by default', async () => {
  const { WEBSITE } = await import('../src/config/website.js');
  assert.equal(WEBSITE, false);
  const shared = [];
  __setWhatsAppShare({ share: async (o) => { shared.push(o); return {}; } });
  api.get = async (path) => (path === '/incoming/photos?delivery_id=70' ? TWO_PAGES : []);
  api.request = async () => jpeg('page');
  api.post = async () => ({ ok: true });
  const view = mount();
  await settle();
  assert.equal(q(view, 'siv-save-photos'), null);
  await click(q(view, 'siv-report'));
  await settle(80);
  assert.equal(shared.length, 1);
  assert.equal(shared[0].files.length, 2);
  view.unmount();
});
