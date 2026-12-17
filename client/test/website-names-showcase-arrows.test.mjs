// Three fixes seen on the staging website, all website only (ADR 0027):
//   1. orders are named by their receipt number (2C-00001), as on a tablet, not by row id;
//   2. "What's new" shows once in a browser, not again on every refresh;
//   3. Inventory's category row has left and right buttons, since a mouse cannot swipe it.
// Each website path is driven through its explicit `website` argument (the build switch
// reads off under the test loader), and each has its Android side pinned unchanged.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { render, React, act } from './render.mjs';
import { api } from '../src/api/client.js';
import { ToastProvider } from '../src/components/ui/Toast.jsx';
import { V25_OFFLINE_CORE } from '../src/config/features.js';
import { WEBSITE } from '../src/config/website.js';
import { orderRef, orderRefWith, orderRefFromId, showsReceiptNumbers } from '../src/utils/orderRef.js';
import { generateEscPos } from '../src/pages/orders/escposReceipt.js';
import { generateReceiptHtml } from '../src/pages/orders/receiptTemplate.js';
import {
  nativeStore, __resetMemoryBackend, __setBackend, __setWebsiteStore,
  detectLocalStorageBackend, freeWebsiteStorage, WEBSITE_KEPT_KEYS,
} from '../src/offline/nativeStore.js';
import { SESSION_KEY, WHATS_NEW_SEEN_KEY } from '../src/offline/keys.js';
import { hasSeenShowcase, markShowcaseSeen } from '../src/whatsNew/seen.js';
import { SHOWCASE } from '../src/whatsNew/showcase.js';
import { ChipRow, Chip } from '../src/components/ui/ChipRow.jsx';

const InventoryPage = (await import('../src/pages/inventory/InventoryPage.jsx')).default;

const settle = (ms = 40) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });

const NUMBERED = { id: 16211, receipt_number: '2C-00001', status: 'pending' };
const OLD = { id: 1240, receipt_number: null, status: 'done' };
const DRAFT = { id: 16300, receipt_number: null, status: 'draft' };

beforeEach(() => { __resetMemoryBackend(); });
afterEach(() => {
  document.body.innerHTML = '';
  localStorage.clear();
  __resetMemoryBackend();
});

// ── 1. Receipt numbers ───────────────────────────────────────────────────────

test('the test loader reads both build switches as off: that is the Android build here', () => {
  assert.equal(V25_OFFLINE_CORE, false);
  assert.equal(WEBSITE, false);
});

test('names: the website build names orders by receipt number, and the offline core stays off', () => {
  assert.equal(showsReceiptNumbers({ offlineCore: false, website: true }), true);
  const website = showsReceiptNumbers({ offlineCore: false, website: true });
  assert.equal(orderRefWith(NUMBERED, website), '2C-00001');
  assert.equal(orderRefWith({ id: 16213, receipt_number: '1A-00042', status: 'in_transit' }, website), '1A-00042');
  assert.equal(orderRefWith({ id: 9, receipt_number: '3-00061', status: 'done' }, website), '3-00061',
    'the pre-letter shape too');
  assert.equal(orderRefWith(OLD, website), '#1240', 'an old order with no receipt number keeps #<id>');
  assert.equal(orderRefWith(DRAFT, website), 'Draft', 'a draft is still named Draft');
});

test('names: the website names an order exactly as a tablet with the offline core on does', () => {
  const tablet = showsReceiptNumbers({ offlineCore: true, website: false });
  const website = showsReceiptNumbers({ offlineCore: false, website: true });
  for (const order of [NUMBERED, OLD, DRAFT, { id: 7, receipt_number: '2C-00002', status: 'draft' }]) {
    assert.equal(orderRefWith(order, website), orderRefWith(order, tablet), JSON.stringify(order));
  }
});

test('names, Android unchanged: with the website switch off the offline core alone decides, as before', () => {
  assert.equal(showsReceiptNumbers({ offlineCore: false, website: false }), false);
  assert.equal(showsReceiptNumbers({ offlineCore: true, website: false }), true);
  // As this build reads (both switches off): exactly what orderRef answered before.
  assert.equal(orderRef(NUMBERED), '#16211');
  assert.equal(orderRef(OLD), '#1240');
  assert.equal(orderRef(DRAFT), 'Draft');
  assert.equal(orderRefFromId(16211, '2C-00001'), '#16211');
  assert.equal(orderRef(NUMBERED), orderRefWith(NUMBERED, false));
});

test('receipts: the printed bytes and the HTML receipt of a numbered order carry its receipt number', () => {
  const order = {
    ...NUMBERED, order_type: 'delivery', customer_name: 'Sample Store', created_at: '2026-12-17T06:15:00.000Z',
    total_amount: 220, adjustment: 0, delivery_fee_charged: null,
    items: [{ product_id: 1, product_name: 'Sample drink', product_sku: 'S1-1', quantity: 1, unit: 'case',
      unit_price: 110, unit_deposit_fee: 0, units_per_case: 24, bottles_returned: 0 }],
  };
  const bytes = new TextDecoder('latin1').decode(generateEscPos(order));
  assert.ok(bytes.includes('2C-00001'), 'the ESC/POS bytes carry 2C-00001');
  assert.ok(!bytes.includes('16211'), 'and not the row id');
  assert.ok(generateReceiptHtml(order).includes('2C-00001'));
  const old = new TextDecoder('latin1').decode(generateEscPos({ ...order, ...OLD }));
  assert.ok(old.includes('01240'), 'an old order still prints its padded id');
});

// ── 2. "What's new" once ─────────────────────────────────────────────────────

// A browser's storage with a size limit, like the real one (about 5 MB in Chrome): a
// write past it throws QuotaExceededError, as the probe in nativeStore.js met it.
function storageWithLimit(limit) {
  const map = new Map();
  const used = () => [...map].reduce((n, [k, v]) => n + k.length + v.length, 0);
  return {
    get length() { return map.size; },
    key: (i) => [...map.keys()][i] ?? null,
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem(k, v) {
      const s = String(v);
      const next = used() - (map.has(k) ? k.length + map.get(k).length : 0) + k.length + s.length;
      if (next > limit) {
        const err = new Error('The quota has been exceeded.');
        err.name = 'QuotaExceededError';
        throw err;
      }
      map.set(k, s);
    },
    removeItem: (k) => { map.delete(k); },
    has: (k) => map.has(k),
  };
}

// What an earlier website build left behind: the order history its first setup stored,
// filling the storage until it refused one more byte. The sign-in keys and an unrelated
// key were written first.
function fullFromAnEarlierBuild() {
  const ls = storageWithLimit(20000);
  ls.setItem(SESSION_KEY, JSON.stringify({ id: 41, email: 'owner@example.test' }));
  ls.setItem('cookieAccount', 'owner@example.test');
  let i = 0;
  try { for (;; i += 1) ls.setItem(`v25.receipt.${i}`, 'x'.repeat(400)); } catch { /* full */ }
  try { for (;; i += 1) ls.setItem(`v25.r${i}`, ''); } catch { /* to the last byte */ }
  assert.throws(() => ls.setItem('v25.__probe__', '1'), /quota/i, 'the storage is full');
  return ls;
}

const ANA = { id: 41, email: 'owner@example.test' };

test('showcase: on the website a storage left full by an earlier build is freed at the start, so "seen" lasts', async () => {
  const ls = fullFromAnEarlierBuild();
  const backend = detectLocalStorageBackend(ls, { website: true });
  assert.ok(backend, 'the browser storage is used, not memory');
  assert.equal(ls.has('v25.receipt.0'), false, 'the old copies are gone');
  assert.ok(ls.has(SESSION_KEY), 'the sign-in key is kept');
  assert.ok(ls.has('cookieAccount'), 'keys outside the store are left alone');

  __setBackend(backend);
  __setWebsiteStore(true);
  assert.equal(await hasSeenShowcase(ANA, SHOWCASE.id), false, 'not seen yet: it opens');
  await markShowcaseSeen(ANA, SHOWCASE.id);

  // A refresh, a new tab or a new sign-in: the module starts again on the same storage.
  __setBackend(detectLocalStorageBackend(ls, { website: true }));
  assert.equal(await hasSeenShowcase(ANA, SHOWCASE.id), true, 'seen: it does not open again');
  assert.deepEqual(JSON.parse(ls.getItem(WHATS_NEW_SEEN_KEY)), { [ANA.id]: SHOWCASE.id });
});

test('showcase: the website start keeps every kept key and removes only the store\'s other keys', () => {
  const ls = storageWithLimit(1e6);
  for (const k of WEBSITE_KEPT_KEYS) ls.setItem(k, '1');
  ls.setItem('v25.catalogue.products', '[]');
  ls.setItem('v25.receipt.2C-00001', '{}');
  ls.setItem('activeProfile', 'x');
  assert.equal(freeWebsiteStorage(ls), 2);
  for (const k of WEBSITE_KEPT_KEYS) assert.ok(ls.has(k), k);
  assert.ok(ls.has('activeProfile'));
});

test('showcase, Android and dev preview unchanged: no website step, nothing removed, same fallback', () => {
  const full = fullFromAnEarlierBuild();
  const before = full.length;
  assert.equal(detectLocalStorageBackend(full, { website: false }), null, 'a full storage still means memory');
  assert.equal(full.length, before, 'and nothing was removed from it');

  const roomy = storageWithLimit(1e6);
  roomy.setItem('v25.receipt.1A-00001', '{}');
  roomy.setItem('v25.catalogue.products', '[]');
  const backend = detectLocalStorageBackend(roomy, { website: false });
  assert.ok(backend, 'a storage with room is used, as before');
  assert.ok(roomy.has('v25.receipt.1A-00001') && roomy.has('v25.catalogue.products'), 'every copy kept');
  assert.equal(detectLocalStorageBackend(null, { website: false }), null, 'no storage at all: memory');
});

// ── 3. The category row's arrows ─────────────────────────────────────────────

// jsdom lays nothing out, so the row is given a size: 1000px of chips in a 400px row.
// `scrollBy` moves it and fires the scroll event, as a browser does.
const proto = window.HTMLElement.prototype;
let restore;
function giveRowsASize({ content = 1000, box = 400 } = {}) {
  const saved = ['scrollWidth', 'clientWidth', 'scrollLeft', 'scrollBy']
    .map((name) => [name, Object.getOwnPropertyDescriptor(proto, name)]);
  const pos = new WeakMap();
  const isRow = (el) => el.getAttribute('role') === 'group';
  Object.defineProperty(proto, 'scrollWidth', { configurable: true, get() { return isRow(this) ? content : 0; } });
  Object.defineProperty(proto, 'clientWidth', { configurable: true, get() { return isRow(this) ? box : 0; } });
  Object.defineProperty(proto, 'scrollLeft', {
    configurable: true,
    get() { return pos.get(this) || 0; },
    set(v) { pos.set(this, Math.max(0, Math.min(v, content - box))); },
  });
  Object.defineProperty(proto, 'scrollBy', {
    configurable: true, writable: true,
    value(opts) {
      this.scrollLeft += opts.left;
      this.dispatchEvent(new window.Event('scroll'));
    },
  });
  restore = () => {
    for (const [name, desc] of saved) {
      if (desc) Object.defineProperty(proto, name, desc);
      else delete proto[name];
    }
  };
}
afterEach(() => { restore?.(); restore = null; });

const chips = (n = 12) => Array.from({ length: n }, (_, i) =>
  React.createElement(Chip, { key: i, selected: i === 0, onClick: () => {} }, `Category ${i}`));
const left = () => document.body.querySelector('[data-testid="chip-row-scroll-left"]');
const right = () => document.body.querySelector('[data-testid="chip-row-scroll-right"]');

test('arrows: each shows only while more of the row lies that way, and scrolls it', async () => {
  giveRowsASize();
  const view = render(React.createElement(ChipRow, { label: 'Category', arrows: true, className: 'mb-3' }, chips()));
  await settle();
  const row = view.container.querySelector('[role="group"][aria-label="Category"]');
  assert.equal(left(), null, 'at the start: no left button');
  assert.ok(right(), 'and a right button');

  await view.click(right());
  await settle();
  assert.ok(row.scrollLeft > 0, 'the right button scrolled the row');
  assert.ok(left(), 'now there is more to the left');
  assert.ok(right(), 'and still more to the right');

  await view.click(right());
  await settle();
  assert.equal(row.scrollLeft, 600, 'at the end');
  assert.equal(right(), null, 'no right button at the end');

  await view.click(left());
  await view.click(left());
  await settle();
  assert.equal(row.scrollLeft, 0, 'the left button scrolls back');
  assert.equal(left(), null);
  view.unmount();
});

test('arrows: icons only, named for a screen reader, 48px, in the chips\' style', async () => {
  giveRowsASize();
  const view = render(React.createElement(ChipRow, { label: 'Category', arrows: true }, chips()));
  await settle();
  await view.click(right());
  await settle();
  for (const [button, side] of [[left(), 'left'], [right(), 'right']]) {
    assert.equal(button.textContent.trim(), '', `${side}: no words`);
    assert.ok(button.querySelector('svg[aria-hidden="true"]'), `${side}: an icon`);
    assert.equal(button.getAttribute('aria-label'), `Scroll category ${side}`);
    assert.equal(button.type, 'button');
    for (const cls of ['h-12', 'w-12', 'rounded-full', 'border-slate-300', 'bg-white', 'focus-visible:ring-2']) {
      assert.ok(button.className.includes(cls), `${side}: ${cls}`);
    }
  }
  view.unmount();
});

test('arrows: no buttons when the whole row fits', async () => {
  giveRowsASize({ content: 300, box: 400 });
  const view = render(React.createElement(ChipRow, { label: 'Category', arrows: true }, chips(2)));
  await settle();
  assert.equal(left(), null);
  assert.equal(right(), null);
  view.unmount();
});

test('arrows, Android unchanged: without `arrows` the row renders exactly as before, with no buttons', async () => {
  giveRowsASize();
  const view = render(React.createElement(ChipRow, { label: 'Category', className: 'mb-3' }, chips()));
  await settle();
  const root = view.container.firstElementChild;
  assert.equal(root.getAttribute('role'), 'group', 'the row itself is the outermost element');
  assert.equal(root.getAttribute('aria-label'), 'Category');
  assert.equal(root.className, 'flex flex-nowrap gap-2 overflow-x-auto no-scrollbar mb-3');
  assert.equal(root.children.length, 12, 'only the chips inside');
  assert.equal(view.container.querySelectorAll('button').length, 12, 'no buttons besides the chips');
  view.unmount();
});

const PRODUCTS = ['Beer', 'Bottled Water', 'Coffee', 'Juices', 'Milk', 'Softdrinks'].map((category, i) => ({
  id: i + 1, name: `Sample ${category}`, sku: `S${i}-1`, category, unit: 'case', base_wholesale_price: 100,
  deposit_fee: 0, current_stock: 10, units_per_case: 24, is_active: true,
}));

async function mountInventory(props) {
  api.get = async (path) => (path.startsWith('/products') ? PRODUCTS : []);
  const view = render(React.createElement(ToastProvider, null, React.createElement(InventoryPage, props)));
  await settle(80);
  return view;
}

let savedGet;
beforeEach(() => { savedGet = api.get; });
afterEach(() => { api.get = savedGet; });

test('Inventory on the website: the category row carries the arrows', async () => {
  giveRowsASize();
  const view = await mountInventory({ website: true });
  const row = document.body.querySelector('[role="group"][aria-label="Category"]');
  assert.ok(row, 'the category row');
  assert.ok(right(), 'with its right button');
  assert.equal(left(), null);
  await view.click(right());
  await settle();
  assert.ok(row.scrollLeft > 0);
  assert.ok(left());
  const stock = document.body.querySelector('[role="group"][aria-label="Stock"]');
  if (stock) assert.equal(stock.parentElement.querySelector('[data-testid^="chip-row-scroll"]'), null, 'the stock row has none');
  view.unmount();
});

test('Inventory, Android unchanged: the category row has no arrows, as before', async () => {
  giveRowsASize();
  const view = await mountInventory({ website: false });
  const row = document.body.querySelector('[role="group"][aria-label="Category"]');
  assert.ok(row, 'the category row');
  assert.equal(left(), null);
  assert.equal(right(), null);
  assert.ok(row.className.startsWith('flex flex-nowrap gap-2 overflow-x-auto no-scrollbar '), 'the same row as before');
  view.unmount();
});
