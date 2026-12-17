// ADR 0027 #5 — printing from the website (piece 5): receipts and lists go to the store's
// printer over the browser's serial port, as the same bytes the tablet hands its printer
// plugin. The build switch reads off under the test loader, so each hook is driven
// through its explicit stand-ins (native, website, printer, serial).
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { render, React, act } from './render.mjs';
import { api } from '../src/api/client.js';
import { ToastProvider } from '../src/components/ui/Toast.jsx';
import { __resetMemoryBackend } from '../src/offline/nativeStore.js';
import { generateEscPos } from '../src/pages/orders/escposReceipt.js';
import { productListEscPos, printerTestPageEscPos } from '../src/pages/shared/listEscPos.js';
import { productListHtml } from '../src/pages/shared/listPrintTemplate.js';
import { choosePrinter, rememberedPrinter, SERIAL_CHOSEN } from '../src/utils/webSerialPrinter.js';

const { usePrintReceipt } = await import('../src/pages/orders/usePrintReceipt.js');
const { usePrintList } = await import('../src/pages/shared/usePrintList.js');
const { WebSerialTestPanel } = await import('../src/pages/settings/PrinterSection.jsx');
const SettingsList = (await import('../src/pages/settings/SettingsList.jsx')).default;

// A made-up order: no real store data.
const ORDER = {
  id: 9001,
  order_type: 'delivery',
  status: 'pending',
  created_at: '2026-12-17T02:00:00Z',
  customer_name: 'Test Customer',
  customer_address: '1 Sample St',
  items: [
    { id: 1, sku: 'T-1', product_name: 'Test Cola', unit: 'cs', quantity: 3, unit_price: 500, unit_deposit_fee: 0, units_per_case: 24, bottles_returned: 0 },
    { id: 2, sku: 'T-2', product_name: 'Test Soda', unit: 'cs', quantity: 1.5, unit_price: 420, unit_deposit_fee: 0, units_per_case: 12, bottles_returned: 0 },
  ],
  adjustment: 0,
};

const PRODUCTS = [
  { id: 1, sku: 'T-1', name: 'Test Cola', category: 'Soft drinks', unit: 'cs', base_wholesale_price: 500, current_stock: 10, is_active: true },
  { id: 2, sku: 'T-2', name: 'Test Soda', category: 'Soft drinks', unit: 'cs', base_wholesale_price: 420, current_stock: 4, is_active: true },
];

// A stand-in for navigator.serial: `remembered` ports come back from getPorts(); a pick
// from the chooser hands back `picked`. Every port records what reached it.
function standInPort({ openError = null, writeError = null, info = {} } = {}) {
  const log = { opens: 0, closes: 0, written: [], forgotten: false };
  const port = {
    log,
    getInfo: () => info,
    async open() { if (openError) throw openError; log.opens += 1; },
    get writable() {
      return {
        getWriter: () => ({
          async write(chunk) { if (writeError) throw writeError; log.written.push(Array.from(chunk)); },
          async close() {},
          releaseLock() {},
        }),
      };
    },
    async close() { log.closes += 1; },
    async forget() { log.forgotten = true; serial.remembered = serial.remembered.filter((p) => p !== port); },
  };
  let serial;
  port.attach = (s) => { serial = s; };
  return port;
}

function standInSerial({ remembered = [], picked = null } = {}) {
  const serial = {
    remembered: [...remembered],
    chooserOpened: 0,
    async getPorts() { return [...this.remembered]; },
    async requestPort() {
      this.chooserOpened += 1;
      if (!picked) { const e = new Error('No port selected by the user.'); e.name = 'NotFoundError'; throw e; }
      if (!this.remembered.includes(picked)) this.remembered.push(picked);
      return picked;
    },
  };
  for (const p of [...remembered, picked]) p?.attach(serial);
  return serial;
}

function domError(name, message) { const e = new Error(message); e.name = name; return e; }

// A stand-in Android printer plugin recording what the tablet path hands it.
function standInPlugin() {
  const sent = [];
  return {
    sent,
    async getSelectedPrinter() { return { type: 'bluetooth', address: '00:00:00:00:00:00', name: 'Test printer' }; },
    async printBytes({ data }) { sent.push(Array.from(atob(data), (c) => c.charCodeAt(0))); },
  };
}

const realPost = api.post;
const realOpen = window.open;
const realWarn = console.warn;
let posts;
let popups;

beforeEach(() => {
  __resetMemoryBackend();
  posts = [];
  popups = 0;
  api.post = async (path, body) => { posts.push({ path, body }); return { ...ORDER, pending_receipt_printed_at: '2026-12-17T02:05:00Z' }; };
  window.open = () => { popups += 1; return null; };
  console.warn = () => {};
});

afterEach(() => {
  api.post = realPost;
  window.open = realOpen;
  console.warn = realWarn;
});

const settle = () => act(async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0)); });

// Renders a hook and hands back its latest answer.
function renderHook(useHook) {
  const box = { current: null };
  function Probe() { box.current = useHook(); return null; }
  const view = render(React.createElement(ToastProvider, null, React.createElement(Probe)));
  return { box, view, toasts: () => [...document.querySelectorAll('[aria-live] p')].map((p) => p.textContent) };
}

function receiptHook(options, tagged = []) {
  return renderHook(() => usePrintReceipt(ORDER, {}, (o) => tagged.push(o), undefined, { autoTag: true, ...options }));
}

// ── Receipts ─────────────────────────────────────────────────────────────────

test('the website sends exactly the bytes the tablet hands its printer plugin, both copies in one opening', async () => {
  const plugin = standInPlugin();
  const tablet = receiptHook({ native: true, website: false, printer: plugin });
  await act(async () => { await tablet.box.current.executePrint(2, ORDER); });
  tablet.view.unmount();
  assert.equal(plugin.sent.length, 2);

  const port = standInPort();
  const site = receiptHook({ native: false, website: true, serial: standInSerial({ remembered: [port] }) });
  await act(async () => { await site.box.current.executePrint(2, ORDER); });
  site.view.unmount();

  assert.deepEqual(port.log.written, plugin.sent, 'the same bytes, copy for copy');
  assert.deepEqual(port.log.written[0], Array.from(generateEscPos(ORDER, {}, {})));
  assert.equal(port.log.opens, 1, 'both copies in one opening of the port');
  assert.equal(port.log.closes, 1, 'the port is closed after the job');
  assert.equal(popups, 0, 'no popup, no print window');
});

test('"Print twice for your copy?" stays, and Yes sends two copies through one opening', async () => {
  const port = standInPort();
  const site = receiptHook({ native: false, website: true, serial: standInSerial({ remembered: [port] }) });
  act(() => { site.box.current.handlePrint(); });
  assert.equal(site.box.current.twicePrompt, true, 'a pending order still asks first');
  assert.equal(port.log.opens, 0, 'nothing is sent before the answer');
  await act(async () => { site.box.current.confirmTwice(true); });
  await settle();
  assert.equal(port.log.written.length, 2);
  assert.equal(port.log.opens, 1);
  assert.equal(port.log.closes, 1);
  site.view.unmount();
});

test('a remembered printer prints with no chooser; each job opens and closes the port', async () => {
  const port = standInPort();
  const serial = standInSerial({ remembered: [port] });
  const site = receiptHook({ native: false, website: true, serial });
  await act(async () => { await site.box.current.executePrint(1, ORDER); });
  await act(async () => { await site.box.current.executePrint(1, ORDER); });
  assert.equal(serial.chooserOpened, 0);
  assert.equal(port.log.opens, 2);
  assert.equal(port.log.closes, 2);
  site.view.unmount();
});

test('with no printer remembered, the chooser opens on the click and the print follows the pick', async () => {
  const port = standInPort();
  const serial = standInSerial({ picked: port });
  const tagged = [];
  const site = receiptHook({ native: false, website: true, serial }, tagged);
  await act(async () => { await site.box.current.executePrint(1, ORDER); });
  await settle();
  assert.equal(serial.chooserOpened, 1);
  assert.equal(port.log.written.length, 1);
  assert.equal(await rememberedPrinter({ serial }), port, 'the pick is remembered for the next print');
  assert.equal(posts.length, 1);
  site.view.unmount();
});

test('the order is marked printed only after the bytes went, through the existing path', async () => {
  const port = standInPort();
  const tagged = [];
  const site = receiptHook({ native: false, website: true, serial: standInSerial({ remembered: [port] }) }, tagged);
  await act(async () => { await site.box.current.executePrint(1, ORDER); });
  await settle();
  assert.deepEqual(posts, [{ path: `/orders/${ORDER.id}/receipt-printed`, body: { phase: 'pending' } }]);
  assert.equal(tagged.length, 1);
  assert.ok(site.toasts().includes('Printed successfully.'));
  site.view.unmount();
});

test('a failed print, an empty pick or a browser with no serial port marks nothing and says one short line', async () => {
  const cases = [
    [{ serial: standInSerial({ remembered: [standInPort({ openError: domError('NetworkError', 'Failed to open serial port.') })] }) },
      'Printer not answering. Nothing printed.'],
    [{ serial: standInSerial({ remembered: [standInPort({ writeError: domError('NetworkError', 'The device has been lost.') })] }) },
      'Printer not answering. Nothing printed.'],
    [{ serial: standInSerial({ picked: null }) }, 'No printer chosen. Nothing printed.'],
    [{ serial: null }, 'This browser cannot print. Use Chrome or Edge.'],
  ];
  for (const [options, line] of cases) {
    posts = [];
    const tagged = [];
    const site = receiptHook({ native: false, website: true, ...options }, tagged);
    await act(async () => { await site.box.current.executePrint(1, ORDER); });
    await settle();
    assert.equal(posts.length, 0, line);
    assert.equal(tagged.length, 0, line);
    assert.ok(site.toasts().includes(line), `${line} — got ${site.toasts()}`);
    assert.equal(site.box.current.printing, false);
    site.view.unmount();
  }
  assert.equal(popups, 0, 'never a fallback to the print window');
});

// ── Lists ────────────────────────────────────────────────────────────────────

test('a list print on the website sends the list bytes to the printer, no popup', async () => {
  const port = standInPort();
  const hook = renderHook(() => usePrintList({ native: false, website: true, serial: standInSerial({ remembered: [port] }) }));
  const bytes = productListEscPos(PRODUCTS, { stock: true });
  await act(async () => { await hook.box.current.printList(productListHtml(PRODUCTS, { stock: true }), bytes); });
  await settle();
  assert.deepEqual(port.log.written, [Array.from(bytes)]);
  assert.equal(port.log.opens, 1);
  assert.equal(port.log.closes, 1);
  assert.equal(popups, 0);
  assert.ok(hook.toasts().includes('Printed successfully.'));
  hook.view.unmount();
});

test('a list print that could not be sent says one short line', async () => {
  const hook = renderHook(() => usePrintList({ native: false, website: true, serial: standInSerial({ picked: null }) }));
  await act(async () => { await hook.box.current.printList('<p>list</p>', new Uint8Array([0x1b, 0x40])); });
  await settle();
  assert.ok(hook.toasts().includes('No printer chosen. Nothing printed.'));
  assert.equal(popups, 0);
  hook.view.unmount();
});

// ── The Android build is unchanged ───────────────────────────────────────────

test('Android: a receipt goes to the printer plugin, never to a serial port', async () => {
  const plugin = standInPlugin();
  const port = standInPort();
  const serial = standInSerial({ remembered: [port] });
  const tagged = [];
  // The website switch is off in the Android build; the serial stand-in is there to prove
  // it is never reached even when the browser offers one.
  const tablet = receiptHook({ native: true, printer: plugin, serial }, tagged);
  await act(async () => { await tablet.box.current.executePrint(1, ORDER); });
  await settle();
  assert.deepEqual(plugin.sent, [Array.from(generateEscPos(ORDER, {}, {}))]);
  assert.equal(port.log.opens, 0);
  assert.equal(serial.chooserOpened, 0);
  assert.equal(tagged.length, 1);
  tablet.view.unmount();
});

test('Android: a list goes to the printer plugin, never to a serial port', async () => {
  const plugin = standInPlugin();
  const port = standInPort();
  const hook = renderHook(() => usePrintList({ native: true, printer: plugin, serial: standInSerial({ remembered: [port] }) }));
  const bytes = productListEscPos(PRODUCTS, { stock: true });
  await act(async () => { await hook.box.current.printList('<p>list</p>', bytes); });
  await settle();
  assert.deepEqual(plugin.sent, [Array.from(bytes)]);
  assert.equal(port.log.opens, 0);
  hook.view.unmount();
});

test('the switch is off unless the website build sets it: the defaults never reach the serial port', async () => {
  // Under the test loader import.meta.env is {}, exactly as in the Android build: the
  // hooks' defaults read native from Capacitor (false here) and website off, so this is
  // the developer preview's print window, as before.
  const site = receiptHook({});
  await act(async () => { await site.box.current.executePrint(1, ORDER); });
  site.view.unmount();
  assert.equal(popups, 1, 'the plain browser keeps its print window');
  const list = renderHook(() => usePrintList());
  await act(async () => { await list.box.current.printList('<p>list</p>', new Uint8Array([1])); });
  list.view.unmount();
  assert.equal(popups, 2);
});

// ── Settings > Printer on the website ────────────────────────────────────────

test('choosing a printer forgets every other remembered port', async () => {
  const old = standInPort();
  const fresh = standInPort();
  const serial = standInSerial({ remembered: [old], picked: fresh });
  const answer = await choosePrinter({ serial });
  assert.equal(answer.status, SERIAL_CHOSEN);
  assert.equal(old.log.forgotten, true);
  assert.equal(fresh.log.forgotten, false);
  assert.deepEqual(await serial.getPorts(), [fresh]);
});

test('Settings > Printer: Choose printer, then it reads Chosen and Test print goes to it with no chooser', async () => {
  const port = standInPort({ info: { bluetoothServiceClassId: '00001101-0000-1000-8000-00805f9b34fb' } });
  const serial = standInSerial({ picked: port });
  const view = render(React.createElement(WebSerialTestPanel, { serial }));
  await settle();
  assert.ok(view.container.querySelector('[data-testid="settings-printer-web-none"]'));
  const choose = view.container.querySelector('[data-testid="settings-printer-web-choose"]');
  assert.equal(choose.textContent, 'Choose printer');
  await act(async () => { choose.click(); });
  await settle();
  assert.match(view.container.querySelector('[data-testid="settings-printer-web-chosen"]').textContent, /^Chosen\s*Bluetooth$/);
  assert.equal(view.container.querySelector('[data-testid="settings-printer-web-choose"]').textContent, 'Change printer');

  await act(async () => { view.container.querySelector('[data-testid="settings-printer-web-test"]').click(); });
  await settle();
  assert.equal(serial.chooserOpened, 1, 'the test print used the chosen printer');
  assert.deepEqual(port.log.written, [Array.from(printerTestPageEscPos())]);
  assert.equal(view.container.querySelector('[data-testid="settings-printer-web-result"]').textContent, 'Sent to the printer.');
  view.unmount();
});

test('the Settings list says whether the website has a printer chosen', async () => {
  for (const [remembered, expected] of [[[standInPort()], 'Chosen'], [[], 'Not set']]) {
    const view = render(React.createElement(ToastProvider, null,
      React.createElement(SettingsList, { userName: 'Test', native: false, website: true, receiptSummary: null, serial: standInSerial({ remembered }) })));
    await settle();
    assert.equal(view.container.querySelector('[data-testid="settings-row-printer-summary"]').textContent, expected);
    view.unmount();
  }
});
