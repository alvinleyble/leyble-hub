// The truckload: one truck, its load manifest and its SIVs (migration 054).
//
// Everything that decides which truckload a paper lands in, what the papers check
// compares, and when a Complete truckload goes back to Papers incomplete lives here,
// so the SIV routes (incoming.js) and the truckload/manifest routes (truckloads.js)
// cannot drift apart.
const db = require('../db');
const { logActivity } = require('./activityLog');
const { paperNumberKey } = require('./sivTotals');
const { computeTruckloadCheck } = require('./truckloadCheck');
const { applyDeltaMap } = require('./inventory');
const { countsStock } = require('./stockStart');

// Several reads at once on the pool; one after another on a transaction client, which
// can only run one query at a time.
async function allQueries(runner, thunks) {
  if (runner === db) return Promise.all(thunks.map((f) => f()));
  const out = [];
  for (const f of thunks) out.push(await f());
  return out;
}

const STATUS = Object.freeze({ INCOMPLETE: 'incomplete', COMPLETE: 'complete', VOIDED: 'voided' });

function httpError(status, message, extra = {}) {
  const err = new Error(message);
  err.status = status;
  Object.assign(err, extra);
  return err;
}

// A device's key for a truckload it started; same alphabet and bound as request keys.
const CLIENT_KEY_RE = /^[A-Za-z0-9_.:-]{1,64}$/;
function normalizeClientKey(value) {
  if (value === undefined || value === null || value === '') return null;
  const k = String(value).trim();
  if (!CLIENT_KEY_RE.test(k)) throw httpError(400, 'Malformed truckload_key');
  return k;
}

function normalizeTruckloadId(value) {
  if (value === undefined || value === null || value === '') return null;
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) throw httpError(400, 'Malformed truckload_id');
  return n;
}

async function logTruckload(client, truckloadId, action, summary, userId) {
  await logActivity(client, {
    entityType: 'truckload', entityId: truckloadId, action, summary, performedBy: userId,
  });
}

async function lockNumber(client, key) {
  await client.query("SELECT pg_advisory_xact_lock(hashtext('leyble.truckload'), hashtext($1))", [key]);
}

async function lockTruckload(client, id) {
  const { rows: [t] } = await client.query(
    'SELECT * FROM supplier_truckloads WHERE id = $1 FOR UPDATE',
    [id]
  );
  return t || null;
}

async function rememberClientKey(client, clientKey, truckloadId) {
  if (!clientKey) return;
  await client.query(
    `INSERT INTO supplier_truckload_keys (client_key, truckload_id) VALUES ($1, $2)
     ON CONFLICT (client_key) DO UPDATE SET truckload_id = EXCLUDED.truckload_id`,
    [clientKey, truckloadId]
  );
}

// Where a new truckload's day came from (migration 060): 'guess' only when the device
// says its day is a first guess from the SIVs' printed date and gives that day; every
// other truckload is dated by a person, as before.
const DAY_SOURCES = new Set(['guess', 'person']);
function normalizeDaySource(value) {
  return DAY_SOURCES.has(value) ? value : 'person';
}

async function createTruckload(client, { receivedAt, numberKey, userId, clientKey, summary, daySource = 'person' }) {
  const guess = normalizeDaySource(daySource) === 'guess' && receivedAt ? receivedAt : null;
  const { rows: [t] } = await client.query(
    `INSERT INTO supplier_truckloads (received_at, number_key, created_by, day_source, day_guess)
     VALUES (COALESCE($1::timestamptz, NOW()), $2, $3, $4, $5::date) RETURNING *`,
    [receivedAt || null, numberKey || null, userId, guess ? 'guess' : 'person', guess]
  );
  await rememberClientKey(client, clientKey, t.id);
  await logTruckload(client, t.id, 'created', summary || 'Truckload started', userId);
  return t;
}

/**
 * Which truckload a paper (an SIV or a load manifest) goes into. In order:
 *
 *   1. `truckloadId` — a truckload the device already knew on the server.
 *   2. `truckloadKey` — the device's own key for a truckload it started blind: the
 *      first paper to arrive recorded where it went, and the rest follow it.
 *   3. a number — the truckload's own number as the device knew it (`numberHint`),
 *      then the paper's own (Shipment Number / Load No), leading zeros ignored. This is
 *      what keeps two tablets that entered the same truck blind from ending up with two
 *      truckloads: the second joins the first instead.
 *   4. a new truckload, on the day the device gave — a first guess when `daySource`
 *      says so (migration 060). Joining an existing truckload never touches its day.
 *
 * A target that has been voided (or deleted for good) in the meantime is passed over
 * (so a paper entered blind into it is never lost) and `passedOver` names it for the history. Locks the
 * chosen truckload row for the rest of the transaction.
 */
async function placeInTruckload(client, {
  truckloadId = null, truckloadKey = null, numberHint = null, ownNumber = null,
  receivedAt = null, userId, newSummary, daySource = 'person',
}) {
  let passedOver = null;

  if (truckloadId) {
    const t = await lockTruckload(client, truckloadId);
    if (t && !t.voided_at) {
      await rememberClientKey(client, truckloadKey, t.id);
      return { truckload: t, how: 'chosen', passedOver };
    }
    // Voided, or voided and then deleted for good (lib/deleteForGood.js) while a paper
    // entered into it waited on a device: passed over the same way, never refused.
    passedOver = t ? t.id : Number(truckloadId);
  }

  if (truckloadKey) {
    const { rows: [hit] } = await client.query(
      'SELECT truckload_id FROM supplier_truckload_keys WHERE client_key = $1',
      [truckloadKey]
    );
    if (hit) {
      const t = await lockTruckload(client, hit.truckload_id);
      if (t && !t.voided_at) return { truckload: t, how: 'key', passedOver };
      if (t) passedOver = t.id;
    }
  }

  const keys = [...new Set([paperNumberKey(numberHint), paperNumberKey(ownNumber)].filter(Boolean))];
  for (const k of keys) {
    await lockNumber(client, k);
    const { rows: [hit] } = await client.query('SELECT supplier_truckload_by_number($1) AS id', [k]);
    if (hit?.id) {
      const t = await lockTruckload(client, hit.id);
      await rememberClientKey(client, truckloadKey, t.id);
      return { truckload: t, how: 'number', passedOver };
    }
  }

  const t = await createTruckload(client, {
    receivedAt, numberKey: keys[0] || null, userId, clientKey: truckloadKey, summary: newSummary, daySource,
  });
  return { truckload: t, how: 'new', passedOver };
}

// The truckload's own number follows its papers: the live manifest's Shipment Number,
// else the first live SIV's Load No. With neither, it keeps the number it was started
// with (a manifest entered blind may still be on its way).
async function refreshTruckloadNumber(client, truckloadId) {
  await client.query(
    `UPDATE supplier_truckloads t
        SET number_key = COALESCE(
              (SELECT m.shipment_no_key FROM supplier_load_manifests m
                WHERE m.truckload_id = t.id AND m.removed_at IS NULL),
              (SELECT d.load_no_key FROM supplier_deliveries d
                WHERE d.truckload_id = t.id AND d.voided_at IS NULL AND d.load_no_key IS NOT NULL
                ORDER BY d.id LIMIT 1),
              t.number_key),
            updated_at = NOW()
      WHERE t.id = $1`,
    [truckloadId]
  );
}

// What the papers check reads, as plain rows: the live manifest's lines and every live
// SIV's lines (cases as printed, before BO and Cancelled).
async function checkInputs(client, truckloadId) {
  const [{ rows: manifestRows }, { rows: sivRows }] = await allQueries(client, [
    () => client.query(
      `SELECT m.id, m.shipment_no, l.article_no, l.description, l.cases
         FROM supplier_load_manifests m
         LEFT JOIN supplier_load_manifest_lines l ON l.manifest_id = m.id
        WHERE m.truckload_id = $1 AND m.removed_at IS NULL
        ORDER BY l.position, l.id`,
      [truckloadId]
    ),
    () => client.query(
      `SELECT d.id, d.delivery_no, d.load_no, i.article_no, i.description,
              COALESCE(i.cases, i.quantity_received) AS cases
         FROM supplier_deliveries d
         JOIN supplier_delivery_items i ON i.delivery_id = d.id
        WHERE d.truckload_id = $1 AND d.voided_at IS NULL
        ORDER BY d.id, i.id`,
      [truckloadId]
    ),
  ]);
  const manifest = manifestRows.length
    ? {
      id: manifestRows[0].id,
      shipment_no: manifestRows[0].shipment_no,
      lines: manifestRows.filter((r) => r.article_no !== null)
        .map((r) => ({ article_no: r.article_no, description: r.description, cases: r.cases })),
    }
    : null;
  const byId = new Map();
  for (const r of sivRows) {
    let s = byId.get(r.id);
    if (!s) {
      s = { id: r.id, delivery_no: r.delivery_no, load_no: r.load_no, items: [] };
      byId.set(r.id, s);
    }
    s.items.push({ article_no: r.article_no, description: r.description, cases: Number(r.cases) });
  }
  return { manifest, sivs: [...byId.values()] };
}

// A canonical string of exactly what the check compares: which SIVs are in, each one's
// articles and cases, and the manifest's rows. A price, a date or a note is not in it,
// so changing those leaves a Complete truckload Complete.
function signatureOf({ manifest, sivs }) {
  const lines = (items) => items
    .map((it) => `${paperNumberKey(it.article_no) ?? '-'}:${Number(it.cases)}`)
    .sort()
    .join(',');
  const m = manifest ? `M[${lines(manifest.lines)}]` : 'M-';
  const s = [...sivs].sort((a, b) => a.id - b.id).map((x) => `${x.id}[${lines(x.items)}]`).join(';');
  return `${m}|${s}`;
}

async function truckloadCheck(client, truckloadId) {
  const inputs = await checkInputs(client, truckloadId);
  return { inputs, check: computeTruckloadCheck(inputs), signature: signatureOf(inputs) };
}

/**
 * Call after anything changed a truckload's papers. Keeps its number in step and, when
 * it was Complete and the change altered what the check compares, puts it back to
 * Papers incomplete with the reason in its history.
 */
async function afterPapersChanged(client, truckloadId, reason, userId) {
  await refreshTruckloadNumber(client, truckloadId);
  const { rows: [t] } = await client.query(
    'SELECT status, confirmed_signature FROM supplier_truckloads WHERE id = $1',
    [truckloadId]
  );
  if (!t || t.status !== STATUS.COMPLETE) return false;
  const { signature } = await truckloadCheck(client, truckloadId);
  if (signature === t.confirmed_signature) return false;
  await client.query(
    `UPDATE supplier_truckloads
        SET status = 'incomplete', confirmed_at = NULL, confirmed_by = NULL,
            confirmed_signature = NULL, updated_at = NOW()
      WHERE id = $1`,
    [truckloadId]
  );
  await logTruckload(client, truckloadId, 'papers_changed', reason, userId);
  return true;
}

/**
 * ADR 0028: an SIV counts by the day its truck came. A live SIV whose day moved from
 * before the start to on or after it adds the cases its entry would have added; one
 * moved the other way takes them back. A day that stays on one side moves nothing.
 *
 * @param {object[]} moved  { id, delivery_no, voided_at, was, received_at } per SIV
 * @returns {Promise<object[]>} the SIVs whose stock moved
 */
async function stockForDayMoves(client, moved, userId) {
  const crossing = moved.filter((r) => !r.voided_at && countsStock(r.was) !== countsStock(r.received_at));
  if (!crossing.length) return crossing;
  const { rows: lines } = await client.query(
    'SELECT delivery_id, product_id, quantity_received FROM supplier_delivery_items WHERE delivery_id = ANY($1::int[])',
    [crossing.map((r) => r.id)]
  );
  await client.query(
    'SELECT id FROM products WHERE id = ANY($1::int[]) ORDER BY id FOR NO KEY UPDATE',
    [[...new Set(lines.map((l) => Number(l.product_id)))]]
  );
  for (const r of crossing) {
    const adds = countsStock(r.received_at);
    const deltas = {};
    for (const l of lines) {
      if (Number(l.delivery_id) !== Number(r.id)) continue;
      deltas[l.product_id] = (deltas[l.product_id] || 0) + (adds ? 1 : -1) * Number(l.quantity_received);
    }
    const name = r.delivery_no ? `SIV ${r.delivery_no}` : `Delivery #${r.id}`;
    await applyDeltaMap(client, deltas, {
      actionType: adds ? 'restock' : 'delivery_edit',
      reason: adds
        ? `${name}: its truck's day moved to Dec 7, 2026 or later`
        : `${name}: its truck's day moved before Dec 7, 2026`,
      userId,
      deliveryId: r.id,
    });
  }
  return crossing;
}

// Each SIV keeps its own copy of the day the truck came (piece 1's received_at); the
// truckload's is the one that counts, and this keeps the copies equal to it.
async function syncTruckloadDay(client, truckloadIds, userId) {
  const { rows: moved } = await client.query(
    `UPDATE supplier_deliveries d SET received_at = t.received_at
       FROM supplier_truckloads t, supplier_deliveries old
      WHERE t.id = ANY($1::int[]) AND d.truckload_id = t.id AND old.id = d.id
        AND d.received_at IS DISTINCT FROM t.received_at
      RETURNING d.id, d.delivery_no, d.voided_at, old.received_at AS was, d.received_at`,
    [[].concat(truckloadIds)]
  );
  return stockForDayMoves(client, moved, userId);
}

const dayText = (v) => {
  if (!v) return '—';
  const d = v instanceof Date ? v : new Date(v);
  return Number.isNaN(d.getTime()) ? String(v).slice(0, 10) : d.toISOString().slice(0, 10);
};

/**
 * How the history names truckloads: "Shipment 51001", "Load No 0051001", or "the
 * truckload of 2026-12-09" when it has no number yet.
 */
async function truckloadLabels(client, ids) {
  const list = [...new Set(ids.filter(Boolean).map(Number))];
  if (!list.length) return new Map();
  const { rows } = await client.query(
    `SELECT t.id, t.received_at,
            (SELECT m.shipment_no FROM supplier_load_manifests m
              WHERE m.truckload_id = t.id AND m.removed_at IS NULL) AS shipment_no,
            (SELECT d.load_no FROM supplier_deliveries d
              WHERE d.truckload_id = t.id AND d.voided_at IS NULL AND d.load_no IS NOT NULL
              ORDER BY d.id LIMIT 1) AS load_no
       FROM supplier_truckloads t WHERE t.id = ANY($1::int[])`,
    [list]
  );
  return new Map(rows.map((r) => [Number(r.id), r.shipment_no
    ? `Shipment ${r.shipment_no}`
    : (r.load_no ? `Load No ${r.load_no}` : `the truckload of ${dayText(r.received_at)}`)]));
}

module.exports = {
  allQueries,
  STATUS,
  httpError,
  normalizeClientKey,
  normalizeTruckloadId,
  logTruckload,
  lockTruckload,
  lockNumber,
  normalizeDaySource,
  createTruckload,
  placeInTruckload,
  refreshTruckloadNumber,
  truckloadCheck,
  signatureOf,
  afterPapersChanged,
  stockForDayMoves,
  syncTruckloadDay,
  truckloadLabels,
  dayText,
};
