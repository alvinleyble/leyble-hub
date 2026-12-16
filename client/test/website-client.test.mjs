// ADR 0027 — the website build of the client (piece 1): sign-in only, never a station,
// its own pass through the version check, and a test print over the browser's serial
// port. The switch (config/website.js) reads off under the test loader, so each piece is
// driven through its explicit `website` argument, as features.js's callers are.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { render, React, act } from './render.mjs';
import { api, apiBase, holdsTokenInPage } from '../src/api/client.js';
import { __resetMemoryBackend } from '../src/offline/nativeStore.js';
import {
  ensureStationRegistered, issueReceiptNumber, getStation, getReceiptIdentity, __resetIssuance,
} from '../src/offline/station.js';
import { startOfflineCore, stopOfflineCore } from '../src/offline/index.js';
import { WEBSITE, WEBSITE_NO_ORDERS_MESSAGE } from '../src/config/website.js';
import {
  sendToSerialPrinter, serialResultText, describeSerialError,
  SERIAL_UNSUPPORTED, SERIAL_NOT_PICKED, SERIAL_SENT, SERIAL_FAILED,
} from '../src/utils/webSerialPrinter.js';
import { printerTestPageEscPos } from '../src/pages/shared/listEscPos.js';
import { ToastProvider } from '../src/components/ui/Toast.jsx';
import { AuthProvider } from '../src/context/AuthContext.jsx';

const { MemoryRouter, Routes, Route, useLocation } = await import('react-router-dom');
const { createRoot } = await import('react-dom/client');

// render.mjs wraps everything in its own router; a routed screen gets its own here.
function mount(element) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => { root.render(element); });
  return { container, unmount: () => act(() => { root.unmount(); }) };
}
const { AppRoutes } = await import('../src/App.jsx');
const LoginPage = (await import('../src/pages/LoginPage.jsx')).default;
const VersionGate = (await import('../src/components/version/VersionGate.jsx')).default;
const PrinterSection = (await import('../src/pages/settings/PrinterSection.jsx')).default;
const { WebSerialTestPanel } = await import('../src/pages/settings/PrinterSection.jsx');
const SettingsList = (await import('../src/pages/settings/SettingsList.jsx')).default;

const realPost = api.post;
const realGet = api.get;
let posts;

beforeEach(() => {
  __resetMemoryBackend();
  __resetIssuance();
  posts = [];
  api.post = async (path, body) => { posts.push({ path, body }); throw new Error('offline in test'); };
  api.get = async () => { throw new Error('offline in test'); };
});

afterEach(() => {
  api.post = realPost;
  api.get = realGet;
  stopOfflineCore();
});

const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });

// ── The switch ───────────────────────────────────────────────────────────────

test('the switch is off unless the build sets VITE_WEBSITE=on (off here, as in the Android build)', () => {
  assert.equal(WEBSITE, false);
});

test('the website asks its own address; every other build keeps VITE_API_URL', () => {
  assert.equal(apiBase({ website: true, apiUrl: 'https://example.invalid' }), '/api/v1');
  assert.equal(apiBase({ website: false, apiUrl: 'https://example.invalid' }), 'https://example.invalid/api/v1');
  assert.equal(apiBase({ website: false, apiUrl: '' }), '/api/v1');
});

test('the website keeps no token in the page; the developer preview still does; native keeps its own', () => {
  assert.equal(holdsTokenInPage({ native: false, website: true }), false);
  assert.equal(holdsTokenInPage({ native: false, website: false }), true);
  assert.equal(holdsTokenInPage({ native: true, website: false }), false);
});

// ── Never a station ──────────────────────────────────────────────────────────

test('on the website, registration refuses before anything is stored or sent', async () => {
  await assert.rejects(() => ensureStationRegistered({ website: true }), { message: WEBSITE_NO_ORDERS_MESSAGE });
  assert.deepEqual(posts, []);
  assert.equal(await getStation(), null, 'no device_key is stored');
  assert.equal(await getReceiptIdentity(), null, 'no device letter is held');
});

test('on the website, no receipt number is ever issued', async () => {
  await assert.rejects(() => issueReceiptNumber({ website: true }), { message: WEBSITE_NO_ORDERS_MESSAGE });
});

test('outside the website, registration still asks POST /stations/register (Android unchanged)', async () => {
  await assert.rejects(() => ensureStationRegistered({ website: false }));
  assert.deepEqual(posts.map((p) => p.path), ['/stations/register']);
  assert.ok((await getStation())?.device_key, 'the device_key is kept before the call, as before');
});

test('starting the signed-in shell on the website never calls POST /stations/register', async () => {
  await startOfflineCore({ website: true });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(posts.filter((p) => p.path === '/stations/register').length, 0);
  assert.equal(await getStation(), null);
});

test('starting the signed-in shell outside the website still registers (Android unchanged)', async () => {
  await startOfflineCore({ website: false });
  assert.equal(posts.filter((p) => p.path === '/stations/register').length, 1);
});

// ── Sign-in only ─────────────────────────────────────────────────────────────

function Where() {
  return React.createElement('span', { 'data-testid': 'where' }, useLocation().pathname);
}

function renderRoutes(at, website) {
  return mount(
    React.createElement(ToastProvider, null,
      React.createElement(AuthProvider, null,
        React.createElement(MemoryRouter, { initialEntries: [at] },
          React.createElement(AppRoutes, { website }),
          React.createElement(Where)))),
  );
}

test('the website has no sign-up route: /signup lands on the sign-in screen', async () => {
  api.get = async () => { const e = new Error('Unauthenticated'); e.status = 401; throw e; };
  const view = renderRoutes('/signup', true);
  await flush(); await flush();
  assert.equal(view.container.querySelector('[data-testid="where"]').textContent, '/login');
  assert.equal(view.container.querySelector('[data-testid="login-create-account"]'), null);
  assert.equal(view.container.querySelector('[data-testid="signup-form"]'), null);
  view.unmount();
});

test('outside the website /signup still opens the sign-up form (Android unchanged)', async () => {
  api.get = async () => { const e = new Error('Unauthenticated'); e.status = 401; throw e; };
  const view = renderRoutes('/signup', false);
  await flush(); await flush();
  assert.equal(view.container.querySelector('[data-testid="where"]').textContent, '/signup');
  view.unmount();
});

function renderLogin(website) {
  return mount(
    React.createElement(ToastProvider, null,
      React.createElement(AuthProvider, null,
        React.createElement(MemoryRouter, { initialEntries: ['/login'] },
          React.createElement(Routes, null,
            React.createElement(Route, { path: '/login', element: React.createElement(LoginPage, { website }) }))))),
  );
}

test('the website sign-in screen has no "Create an account"', async () => {
  const view = renderLogin(true);
  await flush();
  assert.equal(view.container.querySelector('[data-testid="login-create-account"]'), null);
  assert.match(view.container.textContent, /Sign in/);
  view.unmount();
});

test('the app sign-in screen keeps "Create an account"', async () => {
  const view = renderLogin(false);
  await flush();
  assert.ok(view.container.querySelector('[data-testid="login-create-account"]'));
  view.unmount();
});

// ── The version check ────────────────────────────────────────────────────────

test('on the website the version gate never asks the Android build question', async () => {
  const asked = [];
  api.get = async (path) => { asked.push(path); return { min_version: '999' }; };
  const view = render(React.createElement(VersionGate, { website: true },
    React.createElement('p', { 'data-testid': 'inside' }, 'app')));
  await flush();
  assert.deepEqual(asked, []);
  assert.ok(view.container.querySelector('[data-testid="inside"]'));
  view.unmount();
});

test('outside the website a build below the minimum is still blocked (Android unchanged)', async () => {
  api.get = async () => ({ min_version: '999' });
  const view = render(React.createElement(VersionGate, { website: false },
    React.createElement('p', { 'data-testid': 'inside' }, 'app')));
  await flush(); await flush();
  assert.equal(view.container.querySelector('[data-testid="inside"]'), null);
  view.unmount();
});

// ── The test print, up to the port ───────────────────────────────────────────

// A stand-in for navigator.serial and the port it hands back, recording what reached it.
function standInSerial({ pick = true, openError = null, writeError = null, closeError = null, pickError = null } = {}) {
  const log = { opened: null, written: [], writerClosed: false, released: false, closed: false };
  const port = {
    async open(options) { if (openError) throw openError; log.opened = options; },
    get writable() {
      return {
        getWriter() {
          return {
            async write(chunk) { if (writeError) throw writeError; log.written.push(chunk); },
            async close() { log.writerClosed = true; },
            releaseLock() { log.released = true; },
          };
        },
      };
    },
    async close() { if (closeError) throw closeError; log.closed = true; },
  };
  const serial = {
    async requestPort(options) {
      log.requestOptions = options;
      if (pickError) throw pickError;
      if (!pick) { const e = new Error('No port selected by the user.'); e.name = 'NotFoundError'; throw e; }
      return port;
    },
  };
  return { serial, log };
}

function domError(name, message) {
  const e = new Error(message);
  e.name = name;
  return e;
}

test('test print: the test page bytes reach the picked port, which is then closed', async () => {
  const { serial, log } = standInSerial();
  const bytes = printerTestPageEscPos();
  const result = await sendToSerialPrinter(bytes, { serial });
  assert.deepEqual(result, { status: SERIAL_SENT });
  assert.equal(log.requestOptions, undefined, 'no filters: Bluetooth SPP ports are listed too');
  assert.equal(log.opened.baudRate, 9600);
  assert.equal(log.written.length, 1);
  assert.deepEqual(Array.from(log.written[0]), Array.from(bytes));
  assert.equal(log.written[0][0], 0x1b, 'starts with ESC (printer reset)');
  assert.ok(log.writerClosed && log.released && log.closed);
  assert.equal(serialResultText(result), 'Sent to the printer.');
});

test('test print: a browser with no serial port access says so', async () => {
  assert.deepEqual(await sendToSerialPrinter(new Uint8Array([1]), { serial: undefined }), { status: SERIAL_UNSUPPORTED });
  assert.equal(
    serialResultText({ status: SERIAL_UNSUPPORTED }),
    'This browser cannot reach the printer. Use Chrome or Edge on a computer.',
  );
});

test('test print: closing the chooser with nothing picked says so and sends nothing', async () => {
  const { serial, log } = standInSerial({ pick: false });
  const result = await sendToSerialPrinter(new Uint8Array([1]), { serial });
  assert.deepEqual(result, { status: SERIAL_NOT_PICKED });
  assert.equal(log.opened, null);
  assert.equal(serialResultText(result), 'No printer picked. Nothing was sent.');
});

test('test print: an error is shown as the browser gave it, at every step', async () => {
  for (const [where, options] of [
    ['pick', { pickError: domError('SecurityError', 'Access to the feature "serial" is disallowed by permissions policy.') }],
    ['open', { openError: domError('NetworkError', 'Failed to open serial port.') }],
    ['write', { writeError: domError('NetworkError', 'The device has been lost.') }],
    ['close', { closeError: domError('InvalidStateError', 'The port is already closed.') }],
  ]) {
    const { serial } = standInSerial(options);
    const result = await sendToSerialPrinter(new Uint8Array([1]), { serial });
    assert.equal(result.status, SERIAL_FAILED, where);
    const err = Object.values(options)[0];
    assert.equal(result.message, `${err.name}: ${err.message}`, where);
    assert.equal(serialResultText(result), `Not sent. The browser said: ${err.name}: ${err.message}`, where);
  }
});

test('test print: a failed write still closes the port', async () => {
  const { serial, log } = standInSerial({ writeError: domError('NetworkError', 'lost') });
  await sendToSerialPrinter(new Uint8Array([1]), { serial });
  assert.equal(log.closed, true);
});

test('describeSerialError keeps the browser\'s own words', () => {
  assert.equal(describeSerialError(new Error('plain')), 'plain');
  assert.equal(describeSerialError(domError('NotAllowedError', 'denied')), 'NotAllowedError: denied');
  assert.equal(describeSerialError(null), 'Unknown error');
});

test('Settings > Printer on the website: Test print shows each answer on screen', async () => {
  const outcomes = [
    [{ serial: undefined }, 'This browser cannot reach the printer. Use Chrome or Edge on a computer.'],
    [standInSerial({ pick: false }), 'No printer picked. Nothing was sent.'],
    [standInSerial(), 'Sent to the printer.'],
    [standInSerial({ openError: domError('NetworkError', 'Failed to open serial port.') }),
      'Not sent. The browser said: NetworkError: Failed to open serial port.'],
  ];
  for (const [{ serial }, expected] of outcomes) {
    const view = render(React.createElement(WebSerialTestPanel, { serial }));
    const button = view.container.querySelector('[data-testid="settings-printer-web-test"]');
    assert.ok(button, 'the Test print button is there');
    assert.match(button.textContent, /Test print/);
    await act(async () => { button.click(); await new Promise((r) => setTimeout(r, 0)); });
    const status = view.container.querySelector('[data-testid="settings-printer-web-result"]');
    assert.equal(status.textContent, expected);
    assert.equal(status.getAttribute('role'), 'status');
    view.unmount();
  }
});

test('Settings > Printer: the website gets the test print; the plain browser keeps its note', async () => {
  const site = render(React.createElement(PrinterSection, { native: false, website: true }));
  assert.ok(site.container.querySelector('[data-testid="settings-printer-web-test"]'));
  assert.equal(site.container.querySelector('[data-testid="settings-printer-web-note"]'), null);
  site.unmount();
  const preview = render(React.createElement(PrinterSection, { native: false, website: false }));
  assert.ok(preview.container.querySelector('[data-testid="settings-printer-web-note"]'));
  assert.equal(preview.container.querySelector('[data-testid="settings-printer-web-test"]'), null);
  preview.unmount();
});

test('the Settings list names the website\'s printer row by what it does', async () => {
  const view = render(React.createElement(ToastProvider, null,
    React.createElement(SettingsList, { userName: 'Test', native: false, website: true, receiptSummary: null })));
  await flush();
  assert.equal(
    view.container.querySelector('[data-testid="settings-row-printer-summary"]').textContent,
    'Test print from this computer',
  );
  view.unmount();
});

// ── No way into a new order ──────────────────────────────────────────────────

const OrdersPage = (await import('../src/pages/orders/OrdersPage.jsx')).default;

async function renderOrders(website) {
  api.get = async (path) => (path.startsWith('/orders') ? [] : []);
  const view = render(React.createElement(ToastProvider, null,
    React.createElement(OrdersPage, { website })));
  await act(async () => { await new Promise((r) => setTimeout(r, 25)); });
  return view;
}

test('the website Orders page has no "+ New Order"', async () => {
  const view = await renderOrders(true);
  assert.ok(view.container.textContent.includes('Outgoing Orders'));
  assert.equal(view.container.textContent.includes('New Order'), false);
  view.unmount();
});

test('the app Orders page keeps "+ New Order"', async () => {
  const view = await renderOrders(false);
  assert.ok(view.container.textContent.includes('+ New Order'));
  view.unmount();
});

const DeviceSection = (await import('../src/pages/settings/DeviceSection.jsx')).default;

test('Settings > This device on the website says it has no receipt number; the app is unchanged', () => {
  const site = render(React.createElement(DeviceSection, { summary: null, website: true }));
  assert.equal(site.container.querySelector('[data-testid="settings-device-website"]').textContent, 'None');
  assert.match(site.text(), /Receipt number/);
  site.unmount();
  const app = render(React.createElement(DeviceSection, { summary: { series: null, lastReceiptNumber: null }, website: false }));
  assert.equal(app.container.querySelector('[data-testid="settings-device-website"]'), null);
  assert.ok(app.container.querySelector('[data-testid="settings-device-unregistered"]'));
  app.unmount();
});
