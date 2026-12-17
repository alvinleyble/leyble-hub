// Native-storage key layout for the V2.5 offline core (D17).
//
// Everything the device owns sits under one prefix, and NOTHING under that prefix is
// session state. D15: waiting receipts, the local receipt history and the station
// number survive logout and re-login — they belong to the tablet, not to whoever is
// signed in. The logout path in client/src/api/client.js clears `authToken` and
// `activeProfile` by name and must never be widened to a prefix sweep.
export const NS = 'v25.';

export const SESSION_KEY  = `${NS}session`;   // { id, email, full_name, role }

// The last identity this device was ever signed in as, kept distinct from SESSION_KEY
// above: a normal logout or a genuine 401 correctly clear SESSION_KEY (the live,
// silently-restorable session), but must never wipe this — it is what makes ADR 0015
// §3's "Resume Offline Session" login-screen action possible after either of those.
export const LAST_IDENTITY_KEY = `${NS}lastIdentity`; // { id, email, full_name, role }
export const STATION_KEY  = `${NS}station`;   // { station_number, device_key, registered_at }
export const SEQUENCE_KEY = `${NS}sequence`;  // last receipt sequence issued, per series

// ADR 0017 #2 — the device letter this device holds FOR EACH PERSON who has signed in
// on it: `{ [user id]: { person, letter, seller_name, allocated_at } }`.
//
// A map rather than a single value, because the letter belongs to a person-and-device
// PAIR: the same tablet is legitimately `1A` for Alvin and `2B` for Josie, and both
// have to survive on it at once. Device state, not session state — it stays put across
// a logout, exactly like the outbox and the receipt history above it (ADR 0015 §3), so
// signing back in never re-allocates a letter the device already holds.
export const DEVICE_LETTERS_KEY = `${NS}deviceLetters`;

// ADR 0017 #7 — the accounts this device has successfully signed in, so switching
// between them is two taps and no password:
// `{ [user id]: { id, email, full_name, role, remembered_at, last_used_at } }`.
//
// "Accounts that have proven themselves on this tablet", not "people we know about" — a
// person's FIRST sign-in on a device still needs a connection (ADR 0015 §2), and this is
// only ever written by one that succeeded. Device state, like the two keys above it: it
// survives logout, a 401 and a session takeover, because the alternative is a tablet that
// cannot say who is selling during a blackout, which is exactly what the deleted profile
// picker was for.
//
// NO TOKEN IS STORED HERE. The account's JWT lives beside the active one in
// client/src/api/client.js — native-only @capacitor/preferences, memory on the web dev
// tier — because this key falls back to localStorage in a dev browser (nativeStore.js)
// and a JWT must never land where page script can read it back (CLAUDE.md security rules).
export const REMEMBERED_ACCOUNTS_KEY = `${NS}accounts`;

export const OUTBOX_PREFIX  = `${NS}outbox.`;   // one key per queued record
export const RECEIPT_PREFIX = `${NS}receipt.`;  // one key per locally held order snapshot

// ADR 0015 §4 — Dual Identifier Resolution. An order snapshot is stored under its
// receipt number when it has one, and under `id-<row id>` when it does not (every
// order created before V2.5 — those are never backfilled, ADR 0010). A second, tiny
// key per order maps the numeric row id onto whichever of the two the snapshot
// actually lives under, so a link that only carries `/orders/1240` still resolves
// offline. It is an index of pointers, not of records: losing one costs a lookup
// path, never the order itself, and `getReceipt` rebuilds the answer by scanning as
// a last resort.
export const ORDER_INDEX_PREFIX = `${NS}orderindex.`;

export function orderIndexKey(orderId) {
  return `${ORDER_INDEX_PREFIX}${orderId}`;
}

// The storage identity of an order snapshot: its receipt number when it has one,
// otherwise `id-<row id>`. Never the bare numeric id — that would collide with a
// station-issued receipt number the moment receipt numbering reached that value.
export function snapshotIdentifier(order) {
  if (order?.receipt_number) return String(order.receipt_number);
  if (order?.id !== undefined && order?.id !== null) return `id-${order.id}`;
  return null;
}

// ADR 0015 §4 / the sync layer's own bookkeeping: when this device last completed a
// sync, and whether it has ever finished its one-time first setup.
export const SYNC_STATE_KEY = `${NS}sync.state`;

// Reference data cached whole (server-replaced, not built up locally) — see
// catalogue.js. Personnel joins products/customers here so Driver/Helper assignment
// in the order modal works blind (ADR 0015 §9).
export const PRODUCTS_KEY  = `${NS}catalogue.products`;
export const CUSTOMERS_KEY = `${NS}catalogue.customers`;
export const PERSONNEL_KEY = `${NS}catalogue.personnel`;

// The server's own parked drafts, cached whole the same way (server-replaced, not
// built up locally). Distinct from the RECEIPT_PREFIX order history, which the sync
// endpoint deliberately excludes drafts from: a draft is working state, so it is not
// mirrored by the delta sync and has to be held here to survive an outage at all.
export const DRAFTS_KEY = `${NS}drafts`;

// Outbox and history keys embed a zero-padded monotonic id, so a plain lexicographic
// sort of the keys IS insertion order. That removes the need for a separate index
// blob, which is the one thing in a key-value store that can drift out of step with
// the records it points at.
const ID_PAD = 12;

export function paddedId(n) {
  return String(n).padStart(ID_PAD, '0');
}

export function outboxKey(id) {
  return `${OUTBOX_PREFIX}${paddedId(id)}`;
}

export function receiptKey(receiptNumber) {
  return `${RECEIPT_PREFIX}${receiptNumber}`;
}

// One key per (customer, order_type) pair, not a single blob — the device only ever
// visits a handful of customers between outages, so this fills in with exactly the
// accounts the tablet actually sold to, rather than every saved price the store has
// ever recorded.
export const CUSTOMER_PRICES_PREFIX = `${NS}catalogue.prices.`;

export function customerPricesKey(customerId, orderType) {
  return `${CUSTOMER_PRICES_PREFIX}${customerId}.${orderType}`;
}

// ── Slice 3.3 (ADR 0015 §9) — back-office reference cache ───────────────────
//
// Dashboard, Tickets, the deliveries list and the two audit feeds are read-only
// reference data that the owners look at, not records this device builds up. They
// cache as ONE whole value each (same reasoning as the catalogue above), wrapped in
// `{ cached_at, value }` so the offline banner can name the copy's age — the one
// place in this app that deliberately shows staleness, because D16's "never tell them
// how old the catalogue is" is about SELLING, and a back-office figure read during an
// outage is only meaningful if you know when it was true.
export const BACKOFFICE_PREFIX = `${NS}cache.`;

export function backOfficeKey(name) {
  return `${BACKOFFICE_PREFIX}${name}`;
}

// The Dashboard sub-tab last used on this device ('sales' | 'products' | 'stock').
// A screen preference, so it lives with the device, not the account.
export const DASHBOARD_TAB_KEY = `${NS}dashboard.tab`;

// The possible-duplicate count already shown on the Customers tab's bubble
// (components/layout/useDuplicateBubble.js). A screen preference, like the tab above.
export const CUSTOMER_DUPLICATES_SEEN_KEY = `${NS}ui.customerDuplicatesSeen`;

// ── Slice 3.3 (ADR 0015 §8) — device-issued delivery references ─────────────
//
// `<station>-DEL-<sequence>`, e.g. `1-DEL-00007`. Its own sequence, deliberately
// separate from SEQUENCE_KEY: a receipt number is what a customer holds on paper and
// a delivery reference is warehouse bookkeeping, and sharing one counter would make
// both series full of gaps that look like lost paperwork.
export const DELIVERY_SEQUENCE_KEY = `${NS}deliverySequence`;

// ── Slice 3.3 (ADR 0015 §6) — stock/price reconciliation questions ──────────
//
// NOT outbox records. An outbox record is something to send; these are something to
// ASK — two equally valid values for the same physical fact, waiting on a human to
// say which one is true. Keeping them in their own space is why resolving one can
// enqueue a fresh, ordinary write instead of mutating a half-sent record in place.
export const RECONCILE_PREFIX = `${NS}reconcile.`;

export function reconcileKey(id) {
  return `${RECONCILE_PREFIX}${id}`;
}

// The Settings "Show everything" switch: 'on' brings back every screen and control the
// trimmed app hides (later order stages, stock counts, Tickets, Audit Log). Anything else, including no value at all, is off. A device preference,
// not an account setting: it is never synced and survives logout like the keys above.
export const SHOW_EVERYTHING_KEY = `${NS}showEverything`;

// The "What's new" showcase (ADR 0025): which showcase each account has already been
// shown on this device, `{ [account]: showcaseId }`. Device state kept per account, so
// it survives sign-out and switching like the keys above, and a second person on the
// same tablet still gets their own once.
export const WHATS_NEW_SEEN_KEY = `${NS}whatsNew.seen`;

// ── Photo fill (Incoming) — photos of a truckload's papers, kept on this device ──
//
// A photo read session: the photos taken or picked for one truckload, what was read
// from them and what the person typed on the review screen, until Confirm. One key per
// session, so leaving the screen or closing the app loses nothing.
export const PHOTO_SESSION_PREFIX = `${NS}photofill.`;
// The photos kept after Confirm: one key per photo, tying the file in the app's own
// storage to its truckload and to the SIV or load manifest it belongs to. The photo
// files themselves stay where the TextReader bridge put them (files/photos/).
export const PAPER_PHOTO_PREFIX = `${NS}paperphoto.`;
// Each read page's trip to the server (offline/secondReadings.js): the id the server
// kept its photo under, and the second reading of an SIV page, or why there is none yet.
// One key per page, written only by that module, so it never races the session's own.
export const SECOND_READING_PREFIX = `${NS}secondread.`;
// What the server last said: its second reader is off (true) or reads (false).
export const SECOND_READER_OFF_KEY = `${NS}secondReaderOff`;
// "To enter" (offline/photoSets.js, migration 071): one key per photo set this device
// still has work for — photos taken here not yet on the server, a set it holds open, a
// close not yet sent. The photo files stay where the TextReader bridge put them.
export const PHOTO_SET_PREFIX = `${NS}photoset.`;
// A "To enter" set read ahead on this device while it waits (offline/readAhead.js): its
// photos downloaded and read, kept here — held by nobody — until someone opens it here
// (it becomes that read session) or it leaves "To enter". One key per set.
export const READ_AHEAD_PREFIX = `${NS}readahead.`;
// This device's own key for holding a set open (never a person: one per install).
export const PHOTO_SET_DEVICE_KEY = `${NS}photoSetDevice`;
// What the server last said: its photos are kept for years (R2, ADR 0026), so a waiting
// paper's photos are not removed here after 14 days.
export const PHOTOS_KEPT_FOR_YEARS_KEY = `${NS}photosKeptForYears`;

// ── PartnerKonnect (Incoming) — readings that could not reach the server yet ──
//
// One key per reading of Coca-Cola's PartnerKonnect statement, kept until the server
// has it, and sent the next time the PartnerKonnect screen opens. Never the
// PartnerKonnect login: that is kept only by the native screen, encrypted by Android
// (PartnerKonnectPlugin.java), and never reaches this storage.
export const PK_PENDING_PREFIX = `${NS}partnerkonnect.pending.`;
