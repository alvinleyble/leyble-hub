// An SIV (or a load manifest) the server refused, in the attention list.
//
// The card used to offer what an order refusal gets — "select customer to re-point",
// a customer search and Confirm & Re-point — which means nothing for a supplier paper.
// The server refused the paper itself (most often a Delivery No already entered), so it
// holds nothing of it and added nothing to stock: the way out is to send it again as is
// (a resend of a save that did go in is answered as that SIV and clears itself) or to
// remove it from the list.
//
// Every number here is invented.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { render, React, act } from './render.mjs';

import { api } from '../src/api/client.js';
import { __resetMemoryBackend } from '../src/offline/nativeStore.js';
import {
  enqueue, drainOutbox, listRecords, removeRefusedPaper, isRefusedPaper,
  __clearOutbox, NEEDS_ATTENTION, QUEUED,
} from '../src/offline/outbox.js';
import { markOnline, stopReachabilityWatcher, __resetStatusState } from '../src/offline/status.js';
import { ToastProvider } from '../src/components/ui/Toast.jsx';

import { queuedSivReports, recordSivReported, refusedSivReports } from '../src/offline/sivReports.js';

const NeedsAttentionModal = (await import('../src/components/pos/NeedsAttentionModal.jsx')).default;

const DUPLICATE = 'SIV with Delivery No 900000001 is already entered. '
  + 'Open that one to correct it — this copy was not added to stock.';

let savedRequest;
let savedGet;
let answer; // (path, body) → an Error to throw, or the body to answer with
let sent;

beforeEach(async () => {
  __resetMemoryBackend();
  await __clearOutbox();
  __resetStatusState();
  markOnline();
  savedRequest = api.request;
  savedGet = api.get;
  sent = [];
  api.request = async (path, options = {}) => {
    const body = options.body ? JSON.parse(options.body) : null;
    sent.push({ path, body });
    const out = answer(path, body);
    if (out instanceof Error) throw out;
    return out;
  };
  api.get = async () => [{ id: 7, name: 'Mang Tonyo', is_active: true }];
});

afterEach(() => {
  api.request = savedRequest;
  api.get = savedGet;
  stopReachabilityWatcher();
  __resetStatusState();
});

function refusedWith(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

const siv = (ref) => enqueue({
  entityType: 'delivery', endpoint: '/incoming', profileKey: 'admin',
  receiptNumber: ref,
  payload: { supplier_name: 'Coca-Cola', delivery_no: '900000001', delivery_ref: ref,
    items: [{ product_id: 3, cases: 4, unit_price: '100.00' }] },
});
const order = () => enqueue({
  entityType: 'order', endpoint: '/orders', profileKey: 'admin', receiptNumber: '9Z-00001',
  payload: { customer_id: 7, items: [{ product_id: 3, quantity: 1, unit_price: 100 }] },
});

async function settle() {
  for (let i = 0; i < 5; i++) {
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  }
}
const buttonIn = (card, label) => [...card.querySelectorAll('button')].find((b) => b.textContent.trim() === label);
const stored = async (id) => (await listRecords()).find((r) => r.id === id);

async function refuseAll() {
  answer = (path) => (path === '/incoming'
    ? refusedWith(409, DUPLICATE)
    : refusedWith(422, 'Customer is inactive'));
  await drainOutbox();
}

function openList() {
  return render(React.createElement(ToastProvider, null, React.createElement(NeedsAttentionModal, { onClose: () => {} })));
}

test('a refused SIV is offered Send again and Remove, never the customer re-point', async () => {
  const paper = await siv('9Z-DEL-00002');
  const sale = await order();
  await refuseAll();
  assert.equal((await stored(paper.id)).status, NEEDS_ATTENTION);
  assert.equal((await stored(sale.id)).status, NEEDS_ATTENTION);

  const view = openList();
  await settle();
  const card = view.container.querySelector(`[data-testid="attention-record-${paper.id}"]`);
  const saleCard = view.container.querySelector(`[data-testid="attention-record-${sale.id}"]`);

  // One title whether or not an AR reading failed; it counts what is listed.
  assert.equal(view.container.querySelector('#attention-list-title').textContent.trim(), 'Needs Attention (2)');
  assert.match(card.textContent, /9Z-DEL-00002/);
  assert.match(card.textContent, /The server did not take this SIV: SIV with Delivery No 900000001 is already entered/);
  assert.match(card.textContent, /Nothing from it was added to stock/);
  assert.doesNotMatch(card.textContent, /customer/i, 'nothing about a customer');
  assert.equal(card.querySelector('input'), null, 'no customer search');
  assert.equal(buttonIn(card, 'Confirm & Re-point'), undefined);
  assert.ok(buttonIn(card, 'Remove'));
  assert.ok(buttonIn(card, 'Send again as is'));

  // An order refusal keeps its re-point, as before.
  assert.ok(buttonIn(saleCard, 'Confirm & Re-point'));
  assert.ok(saleCard.querySelector('input'));
  assert.equal(buttonIn(saleCard, 'Remove'), undefined);
  view.unmount();
});

test('Remove asks once more, then takes only that SIV off the list', async () => {
  const paper = await siv('9Z-DEL-00002');
  const sale = await order();
  await refuseAll();

  const view = openList();
  await settle();
  const card = () => view.container.querySelector(`[data-testid="attention-record-${paper.id}"]`);

  view.click(buttonIn(card(), 'Remove'));
  await settle();
  assert.match(card().textContent, /Remove this SIV from the list\? Anything already entered stays as it is\./);
  view.click(buttonIn(card(), 'Keep it'));
  await settle();
  assert.equal((await stored(paper.id)).status, NEEDS_ATTENTION, 'Keep it removes nothing');
  assert.ok(buttonIn(card(), 'Remove'));

  view.click(buttonIn(card(), 'Remove'));
  await settle();
  view.click(buttonIn(card(), 'Yes, remove'));
  await settle();

  assert.equal(await stored(paper.id), undefined, 'the refused SIV is gone from the device');
  assert.equal(card(), null, 'and from the list');
  assert.equal((await stored(sale.id)).status, NEEDS_ATTENTION, 'the order refusal is left as it was');
  assert.ok(sent.every((s) => s.path !== '/incoming' || s.body?.delivery_ref === '9Z-DEL-00002'));
  view.unmount();
});

test('Send again as is resends under the same key; a save that did go in clears itself', async () => {
  const paper = await siv('9Z-DEL-00002');
  await refuseAll();
  const before = await stored(paper.id);

  const view = openList();
  await settle();
  const card = view.container.querySelector(`[data-testid="attention-record-${paper.id}"]`);
  view.click(buttonIn(card, 'Send again as is'));
  await settle();
  const requeued = await stored(paper.id);
  assert.equal(requeued.status, QUEUED);
  assert.equal(requeued.request_key, before.request_key, 'the same key, so the server knows it');

  // The server, now answering the resend as the SIV it already holds.
  answer = () => ({ id: 46, delivery_ref: '9Z-DEL-00002' });
  sent = [];
  await drainOutbox();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].body.request_key, before.request_key);
  assert.equal(await stored(paper.id), undefined, 'cleared');
  view.unmount();
});

test('removeRefusedPaper takes nothing but a refused paper', async () => {
  const sale = await order();
  const waiting = await siv('9Z-DEL-00003');
  // Only the order is refused; the SIV is still waiting behind a line that dropped.
  api.request = async (path) => {
    if (path === '/orders') throw refusedWith(422, 'Customer is inactive');
    throw new TypeError('Failed to fetch');
  };
  await drainOutbox();
  assert.equal((await stored(sale.id)).status, NEEDS_ATTENTION);
  assert.equal((await stored(waiting.id)).status, QUEUED);

  assert.equal(isRefusedPaper(await stored(sale.id)), false);
  assert.equal(isRefusedPaper(await stored(waiting.id)), false);
  await assert.rejects(removeRefusedPaper(sale.id), /Only an SIV, load manifest or Report the server refused/);
  await assert.rejects(removeRefusedPaper(waiting.id), /Only an SIV, load manifest or Report the server refused/);
  assert.ok(await stored(sale.id));
  assert.ok(await stored(waiting.id));
  assert.equal(await removeRefusedPaper(999), false, 'already gone: nothing to do');
});

// A Report tapped offline on an SIV that another device voided (or deleted for good)
// before this device's tap was sent: the server answers 404, since the SIV is no longer
// live. It waits like a refused SIV — Send again as is, or Remove — and no screen shows
// the SIV as Reported, since the server did not record it.
test('a Report refused because its SIV is no longer live can be sent again or removed, and is not shown as Reported', async () => {
  answer = () => new TypeError('Failed to fetch');
  await recordSivReported(70, { profileKey: 'admin', deliveryNo: '900000070', now: new Date('2026-12-15T02:30:00.000Z') });
  await new Promise((r) => setTimeout(r, 0));
  assert.equal((await queuedSivReports()).get('70'), '2026-12-15T02:30:00.000Z', 'shown while it waits');

  answer = (path) => (path === '/incoming/70/reported' ? refusedWith(404, 'SIV not found') : {});
  await drainOutbox();
  const [report] = (await listRecords()).filter((r) => r.entity_type === 'siv_reported');
  assert.equal(report.status, NEEDS_ATTENTION);
  assert.equal(report.payload.delivery_no, undefined, 'the Delivery No is never sent');
  assert.equal(isRefusedPaper(report), true, 'a way out, like a refused SIV');
  assert.equal((await queuedSivReports()).has('70'), false, 'no longer shown as Reported');
  assert.deepEqual([...(await refusedSivReports())], ['70']);

  const view = openList();
  await settle();
  const card = () => view.container.querySelector(`[data-testid="attention-record-${report.id}"]`);
  assert.match(card().textContent, /Report · SIV 900000070/);
  assert.match(card().textContent, /The server did not record this Report on SIV 900000070: SIV not found/);
  assert.match(card().textContent, /voided or deleted first, so it is not marked Reported/);
  assert.doesNotMatch(card().textContent, /customer|stock/i);
  assert.equal(card().querySelector('input'), null, 'no customer search');
  assert.ok(buttonIn(card(), 'Send again as is'));

  // Send again as is: still refused, still a way out.
  view.click(buttonIn(card(), 'Send again as is'));
  await settle();
  await drainOutbox();
  assert.equal((await stored(report.id)).status, NEEDS_ATTENTION);
  view.unmount();

  const again = openList();
  await settle();
  const card2 = () => again.container.querySelector(`[data-testid="attention-record-${report.id}"]`);
  again.click(buttonIn(card2(), 'Remove'));
  await settle();
  assert.match(card2().textContent, /Remove this Report from the list\? The SIV stays as it is\./);
  again.click(buttonIn(card2(), 'Yes, remove'));
  await settle();
  assert.equal(await stored(report.id), undefined, 'gone from the device');
  assert.equal(card2(), null, 'and from the list');
  again.unmount();
});

test('a Report set aside for server errors is still shown as Reported: it is still on its way', async () => {
  answer = () => new TypeError('Failed to fetch');
  const at = await recordSivReported(71, { profileKey: 'admin' });
  const [rec] = (await listRecords()).filter((r) => r.entity_type === 'siv_reported');
  const { nativeStore } = await import('../src/offline/nativeStore.js');
  const { outboxKey } = await import('../src/offline/keys.js');
  await nativeStore.setJson(outboxKey(rec.id), { ...rec, status: NEEDS_ATTENTION, parked_for: 'server_error' });
  assert.equal((await queuedSivReports()).get('71'), at);
  assert.equal((await refusedSivReports()).size, 0);
});
