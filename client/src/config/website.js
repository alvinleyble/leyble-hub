// The website build's one switch (ADR 0027).
//
// The same client is built three ways: the Android app (Capacitor), the plain developer
// preview (`npm run dev`), and the website served at hub-staging.leyblestore.com (later
// hub.leyblestore.com) through Cloudflare. Only the website build sets this:
//
//   VITE_WEBSITE=on npm run build      # what web/ builds on Cloudflare
//   npm run build                       # the Android build: off
//   npm run dev                         # the developer preview: off
//
// Build-time, like V25_OFFLINE_CORE in features.js, so the Android build cannot reach any
// of the website's paths: with the switch off every branch below reads exactly as before.
//
// What it changes, and nothing else:
//   - requests go to the page's own address (/api/v1), which the site forwards to the
//     Hub's server, whatever VITE_API_URL a .env file holds;
//   - the browser holds no token: the sign-in rides on the server's HTTP-only cookie;
//   - no sign-up (sign-in only);
//   - never a station: no POST /stations/register, no device letter, no receipt number
//     issued, and no "+ New Order" — yet orders are named by the receipt number a tablet
//     gave them, as on a tablet (showsReceiptNumbers in utils/orderRef.js);
//   - the version check is the server's website rule, not the Android build number;
//   - Settings' printer part chooses the printer and test-prints over the browser's
//     serial port;
//   - (piece 2) a draft is never made into an order, the paper photo entry points are
//     gone, and every save needs a connection: nothing is queued in the browser
//     (`enqueue()` in offline/outbox.js sends at once), and a save that cannot reach the
//     server says so (websiteSaveFailure below);
//   - (piece 4) the Dashboard's AR tab has Read now, which has the server read the AR on
//     the spot (pages/dashboard/ArReadNow.jsx).
//   - (piece 5) an SIV's Report opens WhatsApp in a new tab with the message typed in,
//     and Save photos saves the SIV's photos to the computer (pages/incoming/SivDetail.jsx);
//     receipts and lists print to the store's printer over the serial port, never the
//     browser's print window (usePrintReceipt.js, usePrintList.js, utils/webSerialPrinter.js).
//   - (decision 15) no first setup and no order history: the website opens at once,
//     never asks for or stores the history, and its order screens read the server.
//   - (decision 16) no copies kept: the store writes only the kept keys, and clears what
//     an earlier build left before it first uses the browser's storage (nativeStore.js);
//   - Inventory's category row has left and right buttons, for a mouse
//     (components/ui/ChipRow.jsx's `arrows`).
//
// Functions that branch on it take an explicit `website` argument defaulting to this
// value, because the test loader stubs import.meta.env to {} (the switch reads off there)
// — the same pattern features.js's callers use for V25_OFFLINE_CORE.

function readFlag(name) {
  const raw = (import.meta.env && import.meta.env[name]) ?? '';
  return String(raw).toLowerCase() === 'on';
}

export const WEBSITE = readFlag('VITE_WEBSITE');

// Worded for the owners. Shown if anything on the website ever reaches for a receipt
// number (a draft's Save, for instance): orders are made on the tablets.
export const WEBSITE_NO_ORDERS_MESSAGE =
  'Orders are made on the tablets. The website can look at orders and change them, but not make new ones.';

// ADR 0027 #9 — what the website says when a request did not reach the server. A save
// never waits to be sent later, so "Nothing was saved" is the whole truth. A request
// that went out and got no answer in time may still have landed: that one says so
// differently, and trying again is safe: the save is tried again under the same retry
// key (offline/outbox.js sendNow, intentKeys.js), so the server answers with what the
// first try made instead of making it twice.
export const WEBSITE_NO_CONNECTION_MESSAGE = 'No connection. Nothing was saved.';
export const WEBSITE_NO_CONNECTION_READ_MESSAGE = 'No connection.';
export const WEBSITE_NO_ANSWER_MESSAGE = 'No answer from the server. Try again.';

function reword(err, message) {
  try {
    Object.defineProperty(err, 'message', { value: message, configurable: true, writable: true });
  } catch {
    // A frozen error keeps its own words; friendlyMessage below still carries these.
  }
  err.friendlyMessage = message;
  return err;
}

// The site's forwarder answers this code itself when the Hub's server could not be reached
// (web/forwarder.js): to the page that is no connection, the same as its own line down.
// So is a 502 or 503 that is not the Hub's own JSON: the host in front of the Hub (Render,
// Northflank) answering for an app that is not running.
export const HUB_UNREACHABLE = 'hub_unreachable';

function hubNotReached(err) {
  if (err.status !== 502 && err.status !== 503) return false;
  return err.data?.code === HUB_UNREACHABLE || !err.data;
}

// A request's error, worded for the website: unchanged when the server answered (its own
// reason is the message), else one of the lines above. `write` is whether it was a save.
// Returns the same error.
export function websiteNetworkFailure(err, { write = true } = {}) {
  if (!err) return err;
  if (err.status && !hubNotReached(err)) return err;
  if (err.timedOut || err.name === 'AbortError') return reword(err, WEBSITE_NO_ANSWER_MESSAGE);
  reword(err, write ? WEBSITE_NO_CONNECTION_MESSAGE : WEBSITE_NO_CONNECTION_READ_MESSAGE);
  if (write) err.websiteNotSaved = true;
  return err;
}

export const websiteSaveFailure = (err) => websiteNetworkFailure(err, { write: true });
