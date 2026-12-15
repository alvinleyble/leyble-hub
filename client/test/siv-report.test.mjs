// The Report button on an SIV that differs from the AR (grill of 2026-12-15, Q11 to Q14):
// the message, exactly as agreed; the button only on Differs; WhatsApp opened with the
// text and every page; "Reported <day>" on the SIV and its line, kept through the outbox
// while offline. Every number here is invented, except the agreed example's.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { render, React, act } from './render.mjs';
import { api } from '../src/api/client.js';
import { ToastProvider } from '../src/components/ui/Toast.jsx';
import { __resetMemoryBackend } from '../src/offline/nativeStore.js';
import { __clearOutbox, listRecords } from '../src/offline/outbox.js';
import { __resetIssuance } from '../src/offline/station.js';
import { __clearBackOfficeCache } from '../src/offline/backOfficeCache.js';
import { canReport, messageDate, messagePeso, reportMessage, reportedWords } from '../src/pages/incoming/sivReport.js';
import { __setWhatsAppShare, photosForReport, shareToWhatsApp } from '../src/pages/incoming/whatsAppShare.js';
import { laterTime, queuedSivReports, recordSivReported } from '../src/offline/sivReports.js';

const TruckloadPanel = (await import('../src/pages/incoming/TruckloadPanel.jsx')).default;
const { default: SivSheet, sheetLines } = await import('../src/pages/incoming/SivSheet.jsx');

const settle = (ms = 40) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const click = (el) => act(() => { el.dispatchEvent(new MouseEvent('click', { bubbles: true })); });

let saved = {};
beforeEach(async () => {
  saved = { get: api.get, post: api.post, request: api.request };
  await __resetMemoryBackend();
  __resetIssuance();
  await __clearOutbox();
  await __clearBackOfficeCache();
  localStorage.setItem('activeProfile', 'josie');
});
afterEach(() => {
  Object.assign(api, saved);
  __setWhatsAppShare(null);
  localStorage.clear();
});

// ── The message ───────────────────────────────────────────────────────────────

// The agreed example: printed Total 35,331.70 less empties 10,080.00 less BO 706.63.
const EXAMPLE_AMOUNT = {
  printed: 3533170, emptiesTotal: 1008000, goodsTotal: 70663, depositsTotal: 0,
  goods: [{ bo: 3, cancelled: 0 }], amount: 2454507, due: '2026-12-25',
};
const EXAMPLE_CHECK = {
  outcome: 'differs', should_ask: 2454507, pk_total: 2525170, gap: 70663,
  amount_differs: true, due_differs: false, pk_due_date: '2026-12-25',
};
const EXAMPLE_SIV = { delivery_no: '801319259', truck_day: '2026-12-15' };

test('the message is the agreed one, word for word', () => {
  assert.equal(reportMessage({ siv: EXAMPLE_SIV, check: EXAMPLE_CHECK, amount: EXAMPLE_AMOUNT, attached: true }), [
    'Good day. Please verify Delivery No. 0801319259 (Dec 15, 2026).',
    '',
    'Our computation: ₱24,545.07',
    '(Total ₱35,331.70 − empties ₱10,080.00 − BO ₱706.63)',
    'AR: ₱25,251.70',
    'Difference: ₱706.63 more in the AR',
    '',
    'Due in the AR: Dec 25, 2026.',
    'SIV attached. Thank you.',
  ].join('\n'));
});

test('less in the AR; a part that is zero is left out; no photo, no "SIV attached"', () => {
  const text = reportMessage({
    siv: EXAMPLE_SIV,
    check: { ...EXAMPLE_CHECK, pk_total: 2354507, gap: -100000 },
    amount: { ...EXAMPLE_AMOUNT, goodsTotal: 0, goods: [], amount: 2525170, printed: 3533170 },
    attached: false,
  });
  assert.match(text, /Difference: ₱1,000\.00 less in the AR/);
  // The parts no longer come to our computation: the line goes rather than lie.
  assert.doesNotMatch(text, /\(Total/);
  const fits = reportMessage({
    siv: EXAMPLE_SIV,
    check: { ...EXAMPLE_CHECK, should_ask: 2525170, pk_total: 2425170, gap: -100000 },
    amount: { ...EXAMPLE_AMOUNT, goodsTotal: 0, goods: [], amount: 2525170 },
  });
  assert.match(fits, /\(Total ₱35,331\.70 − empties ₱10,080\.00\)/, 'no BO part when nothing went back full');
  assert.match(fits, /\nThank you\.$/);
  assert.doesNotMatch(fits, /SIV attached/);
});

test('cancelled goods are named as such, and a deposit back is its own part', () => {
  const text = reportMessage({
    siv: EXAMPLE_SIV,
    check: { ...EXAMPLE_CHECK, should_ask: 2434507 },
    amount: { ...EXAMPLE_AMOUNT, goods: [{ bo: 1, cancelled: 2 }], depositsTotal: 20000, amount: 2434507 },
  });
  assert.match(text, /\(Total ₱35,331\.70 − empties ₱10,080\.00 − BO and cancelled ₱706\.63 − deposits ₱200\.00\)/);
});

test('only the due date differs: the two due dates in place of the amounts', () => {
  const text = reportMessage({
    siv: EXAMPLE_SIV,
    check: {
      outcome: 'differs', should_ask: 2454507, pk_total: 2454507, gap: 0, amount_differs: false,
      due_differs: true, pk_due_date: '2026-12-22', due_date: '2026-12-25',
    },
    amount: EXAMPLE_AMOUNT,
    attached: true,
  });
  assert.equal(text, [
    'Good day. Please verify Delivery No. 0801319259 (Dec 15, 2026).',
    '',
    'Our due date: Dec 25, 2026.',
    'Due in the AR: Dec 22, 2026.',
    '',
    'SIV attached. Thank you.',
  ].join('\n'));
  assert.doesNotMatch(text, /computation|Difference/);
});

test('both differ: the amounts, then our due date beside the AR\'s', () => {
  const text = reportMessage({
    siv: EXAMPLE_SIV,
    check: { ...EXAMPLE_CHECK, due_differs: true, pk_due_date: '2026-12-22', due_date: '2026-12-25' },
    amount: EXAMPLE_AMOUNT,
    attached: true,
  });
  assert.match(text, /Difference: ₱706\.63 more in the AR\n\nOur due date: Dec 25, 2026\.\nDue in the AR: Dec 22, 2026\.\nSIV attached\. Thank you\.$/);
});

test('figures and dates as the example writes them', () => {
  assert.equal(messagePeso(123456789), '₱1,234,567.89');
  assert.equal(messagePeso(-5), '₱0.05');
  assert.equal(messagePeso(0), '₱0.00');
  assert.equal(messageDate('2026-01-05'), 'Jan 5, 2026');
  assert.equal(messageDate('nope'), '');
  assert.equal(canReport({ outcome: 'differs' }), true);
  for (const outcome of ['matches', 'not_seen', 'cant_compare', 'not_checked']) assert.equal(canReport({ outcome }), false, outcome);
  assert.equal(canReport(null), false);
  assert.equal(reportedWords('2026-12-15T17:00:00.000Z'), `Reported ${new Date(Date.UTC(2026, 11, 16)).toLocaleDateString('en-PH', { day: 'numeric', month: 'short', timeZone: 'UTC' })}`,
    'by the Manila day: 1 a.m. on the 16th there');
});

// ── Photos and the share ─────────────────────────────────────────────────────

test('the photos: this device\'s first, in page order; else the server\'s, the removed ones left out', async () => {
  const held = await photosForReport({
    devicePhotos: [
      { id: 'b', page: { n: 2, of: 2 }, photo: { path: '/files/photos/b.jpg' } },
      { id: 'a', page: { n: 1, of: 2 }, photo: { path: '/files/photos/a.jpg' } },
      { id: 'c', removedDay: '2026-12-01', photo: null },
    ],
    deliveryId: 70,
  });
  assert.deepEqual(held, [{ path: '/files/photos/a.jpg' }, { path: '/files/photos/b.jpg' }]);

  const asked = [];
  api.get = async (path) => {
    asked.push(path);
    return [
      { id: 12, page_n: 2, page_of: 3 }, { id: 11, page_n: 1, page_of: 3 },
      { id: 13, page_n: 3, page_of: 3, removed_at: '2026-12-01T00:00:00Z' },
    ];
  };
  api.request = async (path) => { asked.push(path); return new Blob([path.endsWith('11') ? 'one' : 'two'], { type: 'image/jpeg' }); };
  const fetched = await photosForReport({ devicePhotos: [], deliveryId: 70 });
  assert.deepEqual(asked, ['/incoming/photos?delivery_id=70', '/incoming/photos/11', '/incoming/photos/12']);
  assert.deepEqual(fetched, [{ data: btoa('one'), mime: 'image/jpeg' }, { data: btoa('two'), mime: 'image/jpeg' }]);

  api.get = async () => { throw new Error('Failed to fetch'); };
  assert.deepEqual(await photosForReport({ deliveryId: 70 }), [], 'no connection: the message goes alone');
  assert.deepEqual(await photosForReport({ deliveryId: 'local-3' }), [], 'an SIV with no server id has none');
});

test('no WhatsApp on the device is said, not swallowed', async () => {
  __setWhatsAppShare({ share: async () => { const e = new Error('WhatsApp is not on this device.'); e.code = 'not_installed'; throw e; } });
  assert.deepEqual(await shareToWhatsApp({ text: 'x', files: [] }), { ok: false, reason: 'not_installed' });
  __setWhatsAppShare({ share: async () => { throw new Error('boom'); } });
  assert.deepEqual(await shareToWhatsApp({ text: 'x', files: [] }), { ok: false, reason: 'failed' });
});

test('outside the app: WhatsApp\'s link with the text only, in a new tab', async () => {
  const opened = [];
  const realOpen = window.open;
  window.open = (...args) => { opened.push(args); return null; };
  try {
    assert.deepEqual(await shareToWhatsApp({ text: 'Good day.\nAR: ₱1.00', files: [{ path: '/x' }] }), { ok: true });
  } finally {
    window.open = realOpen;
  }
  assert.equal(opened.length, 1);
  assert.equal(opened[0][0], `https://wa.me/?text=${encodeURIComponent('Good day.\nAR: ₱1.00')}`);
  assert.equal(opened[0][1], '_blank');
});

// ── "Reported": the outbox ───────────────────────────────────────────────────

test('a tap is queued with the device\'s time and shown from the outbox until it syncs', async () => {
  api.post = async () => { throw new Error('Failed to fetch'); };
  const at = await recordSivReported(70, { now: new Date('2026-12-15T02:30:00.000Z') });
  await recordSivReported(70, { now: new Date('2026-12-16T03:00:00.000Z') });
  assert.equal(at, '2026-12-15T02:30:00.000Z');
  const records = (await listRecords()).filter((r) => r.entity_type === 'siv_reported');
  assert.equal(records.length, 2);
  assert.equal(records[0].endpoint, '/incoming/70/reported');
  assert.equal(records[0].method, 'POST');
  assert.equal(records[0].profile_key, 'josie');
  assert.deepEqual((await queuedSivReports()).get('70'), '2026-12-16T03:00:00.000Z', 'the later tap');
  assert.equal(laterTime('2026-12-15T00:00:00Z', null), '2026-12-15T00:00:00Z');
  assert.equal(laterTime('2026-12-15T00:00:00Z', '2026-12-16T00:00:00Z'), '2026-12-16T00:00:00Z');
});

// ── On screen ────────────────────────────────────────────────────────────────

const SIV_DIFFERS = {
  id: 70, delivery_no: '801319259', load_no: '0051001', supplier_name: 'Coca-Cola', printed_total: '35331.70',
  total_rule: 'plain', payment_terms_days: 10, received_at: '2026-12-14T16:00:00Z',
  items: [{ id: 1, article_no: '900001', cases: 10, unit_cost: '3533.17', quantity_received: '10', product_name: 'Test Cola 1L', unit: 'case' }],
  returned_empties: [{ id: 1, size_name: '1L', cases: 4, deposit_per_case: '2520.00' }],
  history: [],
};
const SIV_MATCHES = { ...SIV_DIFFERS, id: 71, delivery_no: '801319260', returned_empties: [] };
const DETAIL = {
  id: 7, received_at: '2026-12-14T16:00:00Z', status: 'incomplete', client_keys: [],
  sivs: [SIV_DIFFERS, SIV_MATCHES], voided_sivs: [], history: [],
};
const ROWS = {
  70: { id: 70, truck_day: '2026-12-15', due_date: '2026-12-25', pk_check: { outcome: 'differs', should_ask: 2525170, pk_total: 2595170, gap: 70000, amount_differs: true, due_differs: false, pk_due_date: '2026-12-25' } },
  71: { id: 71, truck_day: '2026-12-15', due_date: '2026-12-25', pk_check: { outcome: 'matches', should_ask: 3533170, pk_total: 3533150, gap: -20, amount_differs: false, due_differs: false } },
};

function mountPanel(props = {}) {
  api.get = async (path) => (path === `/incoming/truckloads/${DETAIL.id}` ? DETAIL : []);
  const row = { id: DETAIL.id, received_at: DETAIL.received_at, status: DETAIL.status, sivs: [], client_keys: [] };
  return render(React.createElement(ToastProvider, null, React.createElement(TruckloadPanel, {
    target: row, truckloads: [row], queued: { sivs: [], manifests: [] },
    findDuplicate: () => () => null, onClose: () => {}, onChanged: async () => {},
    sivRowFor: (id) => ROWS[id] || null, ...props,
  })));
}

async function openSiv(view, n) {
  await click(view.all('[data-testid="truckload-siv-toggle"]')[n]);
  await settle();
}

test('Report shows on the SIV that differs, with the WhatsApp mark, and not on one that matches', async () => {
  const view = mountPanel();
  await settle();
  await openSiv(view, 0);
  await openSiv(view, 1);
  const details = view.all('[data-testid="siv-detail"]');
  assert.equal(details.length, 2);
  const reportIn = (d) => d.querySelector('[data-testid="siv-report"]');
  assert.ok(reportIn(details[0]), 'Differs: Report');
  assert.match(reportIn(details[0]).textContent, /^Report$/);
  assert.ok(reportIn(details[0]).querySelector('[data-testid="whatsapp-mark"]'), 'the WhatsApp mark beside it');
  assert.equal(reportIn(details[1]), null, 'Matches (under 1.00 peso apart): no button');
  view.unmount();
});

test('tapping Report opens WhatsApp with the message and every page, then shows "Reported"', async () => {
  const shared = [];
  __setWhatsAppShare({ share: async (o) => { shared.push(o); return { app: 'com.whatsapp' }; } });
  let reported = null;
  const view = mountPanel({ onReported: (id, at) => { reported = { id, at }; } });
  await settle();
  api.get = async (path) => {
    if (path === `/incoming/truckloads/${DETAIL.id}`) return DETAIL;
    if (path === '/incoming/photos?delivery_id=70') return [{ id: 2, page_n: 2, page_of: 2 }, { id: 1, page_n: 1, page_of: 2 }];
    return [];
  };
  // The photos come; the record of the tap cannot go yet (offline after the photos).
  api.request = async (path) => {
    if (path.startsWith('/incoming/photos/')) return new Blob(['jpeg'], { type: 'image/jpeg' });
    throw new Error('Failed to fetch');
  };
  api.post = async () => { throw new Error('Failed to fetch'); };
  await openSiv(view, 0);
  await click(view.container.querySelector('[data-testid="siv-report"]'));
  await settle(80);
  assert.equal(shared.length, 1);
  assert.equal(shared[0].files.length, 2, 'both pages');
  assert.equal(shared[0].text, [
    'Good day. Please verify Delivery No. 0801319259 (Dec 15, 2026).',
    '',
    'Our computation: ₱25,251.70',
    '(Total ₱35,331.70 − empties ₱10,080.00)',
    'AR: ₱25,951.70',
    'Difference: ₱700.00 more in the AR',
    '',
    'Due in the AR: Dec 25, 2026.',
    'SIV attached. Thank you.',
  ].join('\n'));
  assert.equal(reported?.id, 70);
  const queued = (await listRecords()).filter((r) => r.entity_type === 'siv_reported');
  assert.equal(queued.length, 1, 'recorded through the outbox, offline too');
  view.unmount();

  const after = mountPanel({ reportedFor: (id) => (id === 70 ? reported.at : null) });
  await settle();
  await openSiv(after, 0);
  assert.match(after.container.querySelector('[data-testid="siv-detail-reported"]').textContent, /^Reported [A-Z][a-z]{2} \d{1,2}$/);
  after.unmount();
});

test('no WhatsApp: a short message, and nothing recorded', async () => {
  __setWhatsAppShare({ share: async () => { const e = new Error('no'); e.code = 'not_installed'; throw e; } });
  const view = mountPanel();
  await settle();
  api.get = async (path) => (path === `/incoming/truckloads/${DETAIL.id}` ? DETAIL : []);
  await openSiv(view, 0);
  await click(view.container.querySelector('[data-testid="siv-report"]'));
  await settle(80);
  assert.match(view.text(), /WhatsApp is not on this device\./);
  assert.equal((await listRecords()).filter((r) => r.entity_type === 'siv_reported').length, 0);
  view.unmount();
});

test('the SIV\'s line on the sheet says "Reported <day>"; one never reported says nothing', () => {
  const base = {
    delivery_no_key: '801319259', load_no: '0051001', truckload_id: 7, received_at: '2026-12-15T00:00:00+08:00',
    truck_day: '2026-12-15', archive_day: '2026-12-15', printed_total: '35331.70', total_rule: 'plain',
    amount: 2525170, due_date: '2026-12-25', missing: [], pk_check: ROWS[70].pk_check,
  };
  const lines = sheetLines([
    { ...base, id: 70, delivery_no: '801319259', reported_at: '2026-12-15T02:30:00.000Z' },
    { ...base, id: 71, delivery_no: '801319260', pk_check: ROWS[71].pk_check },
  ], []);
  const view = render(React.createElement(SivSheet, { lines, onOpen: () => {} }));
  const rows = view.all('[data-testid="siv-list-row"]').filter((r) => r.tagName === 'BUTTON');
  const reportedOn = (r) => r.querySelector('[data-testid="siv-list-reported"]');
  const first = rows.find((r) => r.getAttribute('data-delivery-no') === '801319259');
  const second = rows.find((r) => r.getAttribute('data-delivery-no') === '801319260');
  assert.match(reportedOn(first).textContent, /^Reported Dec 15$/);
  assert.equal(reportedOn(second), null);
  view.unmount();
});
