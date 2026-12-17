const express = require('express');
const db = require('../db');
const { requireAuth } = require('../middleware/auth');
const { applyDeltaMap } = require('../lib/inventory');
const { countsStock } = require('../lib/stockStart');
const { parseDeliveryRef } = require('../lib/receiptNumbers');
const { assertIssuableStation } = require('../lib/personNumbers');
const { logActivity } = require('../lib/activityLog');
const {
  normalizeRequestKey, findByRequestKey, findByReceiptNumber,
  isDuplicateRequestKey, isDuplicateReceiptNumber, isUniqueViolation,
} = require('../lib/idempotency');
const {
  toCentavos, centavosToText, computeSivTotals, paperNumberKey, articleText, articleKey,
} = require('../lib/sivTotals');
const {
  normalizeClientKey, normalizeTruckloadId, placeInTruckload, logTruckload, lockTruckload,
  createTruckload, afterPapersChanged, truckloadLabels, allQueries, stockForDayMoves,
} = require('../lib/truckloads');
const { loadPartnerKonnectCheck } = require('../lib/sivList');
const { compactCheck } = require('../lib/partnerKonnectCheck');
const { linkPhotos } = require('../lib/paperPhotos');

// Matches the partial unique index created by migration 036.
const DELIVERY_REF_INDEX = 'supplier_deliveries_receipt_number_uniq';
// Migration 039's partial unique index over the retry key (ADR 0017 #9).
const REQUEST_KEY_INDEX = 'supplier_deliveries_request_key_uniq';
// Migration 053: one live SIV per Delivery No.
const DELIVERY_NO_INDEX = 'supplier_deliveries_delivery_no_live_uniq';

const CANCEL_REASONS = new Set(['wrong_item', 'wrong_booking', 'sotex', 'other']);

const { deleteVoidedSiv } = require('../lib/deleteForGood');

const router = express.Router();
router.use(requireAuth);
// The truckload and its load manifest (migration 054). Registered first: GET /:id below
// would otherwise read "truckloads" and "manifests" as an SIV id.
router.use(require('./truckloads'));
// Coca-Cola's price history and the list of articles with their pairs. Registered here
// for the same reason.
router.use(require('./priceHistory'));

// ─── SIV entry (migration 053) ──────────────────────────────────────────────
//
// One Incoming entry per Coca-Cola sales invoice — an "SIV" to the family. The body
// keeps the old shape (supplier_name, notes, received_at, items[]) and adds the paper's
// own numbers. A body is an SIV when it carries `delivery_no` or any line carries
// `cases`; anything else is the pre-SIV shape and is handled exactly as before, because
// an un-updated tablet can still be holding one in its outbox (ADR 0014's mixed fleet).
//
// Per SIV line: cases − BO − Cancelled go into stock (`quantity_received`); the
// unit price per case lives in `unit_cost`; a 0.00 line is free goods and is valid.
// Stock is counted per product in that product's own unit, which is the case for every
// product sold by the case — one SIV case adds 1 to `current_stock`, exactly what the
// old Incoming form's "Qty Received (cases)" did.

function badRequest(message) {
  const err = new Error(message);
  err.status = 400;
  return err;
}

function isSivBody(body) {
  return (body.delivery_no !== undefined && body.delivery_no !== null)
      || (Array.isArray(body.items) && body.items.some((it) => it && it.cases !== undefined));
}

const blankToNull = (v) => {
  if (v === undefined || v === null) return null;
  const t = String(v).trim();
  return t === '' ? null : t;
};

function wholeNumber(value, label, { min = 0, fallback = null } = {}) {
  if (value === undefined || value === null || value === '') return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < min) {
    throw badRequest(`${label} must be a whole number${min > 0 ? ` of at least ${min}` : ''}`);
  }
  return n;
}

function money(value, label, { required = false } = {}) {
  let cents;
  try {
    cents = toCentavos(value);
  } catch {
    throw badRequest(`${label} must be a peso amount`);
  }
  if (cents === null) {
    if (required) throw badRequest(`${label} is required`);
    return null;
  }
  return cents;
}

function dateOnly(value, label) {
  const v = blankToNull(value);
  if (v === null) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(Date.parse(v))) {
    throw badRequest(`${label} must be a date (YYYY-MM-DD)`);
  }
  return v;
}

// One SIV line → the row written to supplier_delivery_items. Throws 400 on bad input.
function sivLineRow(it, index) {
  const n = index + 1;
  if (!it || !it.product_id) throw badRequest(`Line ${n}: choose which of our products this is`);
  const cases = wholeNumber(it.cases, `Line ${n}: cases`, { min: 1 });
  if (cases === null) throw badRequest(`Line ${n}: cases is required`);
  const bo = wholeNumber(it.bo_cases, `Line ${n}: BO`, { fallback: 0 });
  const cancelled = wholeNumber(it.cancelled_cases, `Line ${n}: Cancelled`, { fallback: 0 });
  if (bo + cancelled > cases) {
    throw badRequest(`Line ${n}: BO plus Cancelled cannot be more than the ${cases} cases delivered`);
  }
  // A Cancelled case needs no reason: money and stock take it off exactly like a BO
  // case. A reason an older app still sends is kept as it always was.
  const reason = blankToNull(it.cancel_reason);
  if (reason && !CANCEL_REASONS.has(reason)) throw badRequest(`Line ${n}: unknown Cancelled reason`);
  // Typed "10" or "-10" (the paper prints it negative); stored as the positive amount.
  const unitPrice = money(it.unit_price ?? it.unit_cost, `Line ${n}: unit price`, { required: true });
  if (unitPrice < 0) throw badRequest(`Line ${n}: unit price cannot be negative`);
  const discount = Math.abs(money(it.discount_per_case, `Line ${n}: discount`) || 0);
  // Kept with no spaces in it: "107 001" is article 107001 (articleText).
  const articleNo = blankToNull(articleText(it.article_no));
  const source = it.match_source === 'asked' || it.match_source === 'changed' ? it.match_source : null;
  // The container deposit per case of the cases that went back (migration 055), typed
  // where the EMPTIES block cannot tell it. Absent from an older app's body: the key
  // itself is then missing, and a correction carries the stored value over.
  const returnDeposit = money(it.return_deposit_per_case, `Line ${n}: deposit per case for what went back`);
  if (returnDeposit !== null && returnDeposit < 0) throw badRequest(`Line ${n}: the deposit cannot be negative`);
  return {
    product_id:        Number(it.product_id),
    article_no:        articleNo,
    description:       blankToNull(it.description),
    cases,
    bo_cases:          bo,
    cancelled_cases:   cancelled,
    cancel_reason:     cancelled > 0 ? reason : null,
    unit_cost:         centavosToText(unitPrice),
    discount_per_case: centavosToText(discount),
    quantity_received: cases - bo - cancelled,
    notes:             blankToNull(it.notes),
    match_source:      articleNo ? source : null,
    return_deposit_per_case: bo + cancelled > 0 ? centavosToText(returnDeposit) : null,
    _returnDepositSent: it.return_deposit_per_case !== undefined,
  };
}

// A pre-SIV line: product, quantity (half cases allowed), optional unit cost.
function legacyLineRow(it) {
  if (!it || !it.product_id || !(Number(it.quantity_received) > 0)) {
    throw badRequest('Each item requires a product and a quantity greater than 0');
  }
  return {
    product_id:        Number(it.product_id),
    article_no:        null,
    description:       null,
    cases:             null,
    bo_cases:          0,
    cancelled_cases:   0,
    cancel_reason:     null,
    unit_cost:         it.unit_cost != null && it.unit_cost !== '' ? String(Number(it.unit_cost)) : null,
    discount_per_case: null,
    quantity_received: Number(it.quantity_received),
    notes:             blankToNull(it.notes),
    match_source:      null,
    return_deposit_per_case: null,
    _returnDepositSent: true,
  };
}

function lineRows(items, siv) {
  if (!Array.isArray(items) || !items.length) throw badRequest('At least one item is required');
  return items.map((it, i) => (siv ? sivLineRow(it, i) : legacyLineRow(it)));
}

// EMPTIES block: saved as sent, nothing else. A row with nothing in it is dropped. The
// app works out NET and the amount itself (DEL − RET, NET × the deposit); `deposit_source`
// says where the row's deposit came from, for the remembered deposits (migration 066):
// 'paper' read off the paper, 'changed' corrected by a person, anything else offered or
// typed for a code not yet remembered. It is not stored on the row.
const DEPOSIT_SOURCES = new Set(['paper', 'changed']);
function emptiesRows(empties) {
  if (empties === undefined || empties === null) return [];
  if (!Array.isArray(empties)) throw badRequest('empties must be a list');
  const rows = [];
  empties.forEach((e, i) => {
    if (!e) return;
    const n = i + 1;
    const deposit = money(e.deposit_per_case, `Empties line ${n}: deposit`);
    if (deposit !== null && deposit < 0) throw badRequest(`Empties line ${n}: the deposit cannot be negative`);
    const row = {
      code:             blankToNull(e.code),
      description:      blankToNull(e.description),
      delivered:        wholeNumber(e.delivered, `Empties line ${n}: delivered`),
      returned:         wholeNumber(e.returned, `Empties line ${n}: returned`),
      net:              wholeNumber(e.net, `Empties line ${n}: net`, { min: -1e9 }),
      deposit_per_case: centavosToText(deposit),
      amount:           centavosToText(money(e.amount, `Empties line ${n}: amount`)),
    };
    if (Object.values(row).some((v) => v !== null)) {
      row.deposit_source = DEPOSIT_SOURCES.has(e.deposit_source) ? e.deposit_source : null;
      rows.push(row);
    }
  });
  return rows;
}

// The deposit of each code in the EMPTIES block, remembered for every device (migration
// 066): learned the first time a code is saved with a deposit; a deposit read off the
// paper or corrected by a person updates it; one that was only offered never does. An
// SIV keeps its own rows' deposits.
//
// One statement for every code (the database is a round trip away, CLAUDE.md), and one
// that can never fail the SIV's own write: a row the table's CHECK would refuse (a
// negative deposit, a blank code — migration 066) is left out by the same condition,
// never sent. emptiesRows already refuses a negative deposit with a 400.
const codeKey = (code) => String(code ?? '').trim().toUpperCase();
async function rememberEmptiesDeposits(client, rows, userId) {
  const byKey = new Map();
  for (const r of rows) {
    const key = codeKey(r.code);
    if (!key || r.deposit_per_case === null) continue;
    const prev = byKey.get(key);
    if (!prev || (DEPOSIT_SOURCES.has(r.deposit_source) && !DEPOSIT_SOURCES.has(prev.deposit_source))) byKey.set(key, r);
  }
  if (!byKey.size) return;
  const list = [...byKey];
  await client.query(
    `WITH d AS (
       SELECT * FROM unnest($1::text[], $2::text[], $3::text[], $4::numeric[], $5::boolean[])
                  AS d(code_key, code, description, deposit_per_case, updates)
        WHERE d.deposit_per_case >= 0 AND BTRIM(d.code_key) <> ''
     )
     INSERT INTO supplier_empties_deposits (code_key, code, description, deposit_per_case, created_by, updated_by)
     SELECT d.code_key, d.code, d.description, d.deposit_per_case, $6, $6 FROM d
     ON CONFLICT (code_key) DO UPDATE SET deposit_per_case = EXCLUDED.deposit_per_case,
                   description = COALESCE(EXCLUDED.description, supplier_empties_deposits.description),
                   updated_by = EXCLUDED.updated_by, updated_at = NOW()
      WHERE supplier_empties_deposits.deposit_per_case IS DISTINCT FROM EXCLUDED.deposit_per_case
        AND (SELECT d.updates FROM d WHERE d.code_key = EXCLUDED.code_key)`,
    [list.map(([k]) => k), list.map(([, r]) => String(r.code).trim()), list.map(([, r]) => r.description),
      list.map(([, r]) => r.deposit_per_case), list.map(([, r]) => DEPOSIT_SOURCES.has(r.deposit_source)), userId]
  );
}

// What went back on the truck (migration 055): empties as rows of a size in the
// family's words, a number of cases and the deposit per case the row is entered with.
// Optional: absent from an older app's body (POST: none; PATCH: unchanged).
const MAX_RETURNED_ROWS = 30;
const sizeKey = (name) => String(name ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
function returnedEmptiesRows(list) {
  if (list === undefined || list === null) return [];
  if (!Array.isArray(list)) throw badRequest('returned_empties must be a list');
  if (list.length > MAX_RETURNED_ROWS) throw badRequest(`At most ${MAX_RETURNED_ROWS} rows of empties`);
  return list.filter(Boolean).map((e, i) => {
    const n = i + 1;
    const name = blankToNull(e.size_name)?.replace(/\s+/g, ' ');
    if (!name) throw badRequest(`Empties back, row ${n}: choose the size`);
    if (name.length > 40) throw badRequest(`Empties back, row ${n}: the size name is too long`);
    const cases = wholeNumber(e.cases, `Empties back, row ${n}: cases`, { min: 1 });
    if (cases === null) throw badRequest(`Empties back, row ${n}: cases is required`);
    const deposit = money(e.deposit_per_case, `Empties back, row ${n}: deposit per case`, { required: true });
    if (deposit < 0) throw badRequest(`Empties back, row ${n}: the deposit cannot be negative`);
    return {
      size_name: name,
      cases,
      deposit_per_case: centavosToText(deposit),
      size_source: e.size_source === 'changed' ? 'changed' : null,
      position: i,
    };
  });
}

const describeReturned = (rows) => (rows.length
  ? rows.map((r) => `${r.size_name} ${r.cases} @ ${Number(r.deposit_per_case).toFixed(2)}`).join(', ')
  : 'none');

async function insertReturnedEmpties(client, deliveryId, rows) {
  if (!rows.length) return;
  const col = (k) => rows.map((r) => r[k]);
  await client.query(
    `INSERT INTO supplier_delivery_returned_empties (delivery_id, size_name, cases, deposit_per_case, position)
     SELECT $1, d.size_name, d.cases, d.deposit_per_case, d.position
       FROM unnest($2::text[], $3::int[], $4::numeric[], $5::int[]) AS d(size_name, cases, deposit_per_case, position)`,
    [deliveryId, col('size_name'), col('cases'), col('deposit_per_case'), col('position')]
  );
}

// Sizes are remembered for every device the first time one is used; only a deliberate
// change ('changed') re-prices a remembered size. An SIV keeps its own rows' rates. One
// statement for every size; a row the table would refuse is never sent (as above).
async function rememberSizes(client, rows, userId) {
  const byKey = new Map();
  for (const r of rows) {
    const key = sizeKey(r.size_name);
    if (!key) continue;
    const prev = byKey.get(key);
    if (!prev || r.size_source === 'changed') byKey.set(key, r);
  }
  if (!byKey.size) return;
  const list = [...byKey];
  await client.query(
    `WITH d AS (
       SELECT * FROM unnest($1::text[], $2::text[], $3::numeric[], $4::boolean[])
                  AS d(name_key, name, deposit_per_case, updates)
        WHERE d.deposit_per_case >= 0
     )
     INSERT INTO supplier_empty_sizes (name_key, name, deposit_per_case, created_by, updated_by)
     SELECT d.name_key, d.name, d.deposit_per_case, $5, $5 FROM d
     ON CONFLICT (name_key) DO UPDATE SET deposit_per_case = EXCLUDED.deposit_per_case, name = EXCLUDED.name,
                   updated_by = EXCLUDED.updated_by, updated_at = NOW()
      WHERE (SELECT d.updates FROM d WHERE d.name_key = EXCLUDED.name_key)`,
    [list.map(([k]) => k), list.map(([, r]) => r.size_name), list.map(([, r]) => r.deposit_per_case),
      list.map(([, r]) => r.size_source === 'changed'), userId]
  );
}

// The header fields an SIV adds. `partial` (PATCH) leaves an absent field unchanged.
function sivHeader(body, { partial = false } = {}) {
  const out = {};
  const has = (k) => body[k] !== undefined;
  if (!partial || has('delivery_no')) {
    out.delivery_no = blankToNull(body.delivery_no);
    if (!out.delivery_no) throw badRequest('Delivery No is required');
  }
  if (!partial || has('order_no')) out.order_no = blankToNull(body.order_no);
  if (!partial || has('load_no')) out.load_no = blankToNull(body.load_no);
  if (!partial || has('invoice_date')) out.invoice_date = dateOnly(body.invoice_date, 'Date on the paper');
  if (!partial || has('payment_terms_days')) {
    out.payment_terms_days = wholeNumber(body.payment_terms_days, 'Payment terms', { min: 1 });
  }
  if (!partial || has('printed_total')) {
    out.printed_total = centavosToText(money(body.printed_total, 'Printed Total'));
  }
  if (!partial || has('containers_amount')) {
    out.containers_amount = centavosToText(money(body.containers_amount, 'Containers') ?? 0);
  }
  return out;
}

function totalsColumns({ lines, containers_amount, printed_total }) {
  const t = computeSivTotals({
    lines: lines.map((l) => ({
      cases: l.cases, unit_price: l.unit_cost, discount_per_case: l.discount_per_case,
    })),
    containers_amount,
    printed_total,
  });
  return {
    products_amount:      centavosToText(t.products),
    discount_amount:      centavosToText(t.discount),
    total_plain:          centavosToText(t.plain),
    total_with_deduction: centavosToText(t.withDeduction),
    total_rule:           t.rule,
  };
}

// The live SIV already holding this Delivery No, if any (a voided one released it).
async function findLiveDeliveryNo(runner, deliveryNo, exceptId = null) {
  const key = paperNumberKey(deliveryNo);
  if (!key) return null;
  const { rows: [row] } = await runner.query(
    `SELECT id, delivery_no, delivery_ref, received_at FROM supplier_deliveries
      WHERE delivery_no_key = $1 AND voided_at IS NULL AND ($2::int IS NULL OR id <> $2)`,
    [key, exceptId]
  );
  return row || null;
}

function duplicateDeliveryNo(res, deliveryNo, existing) {
  return res.status(409).json({
    code: 'duplicate_delivery_no',
    error: `SIV with Delivery No ${deliveryNo} is already entered. `
         + 'Open that one to correct it — this copy was not added to stock.',
    existing: existing ? { id: existing.id, delivery_no: existing.delivery_no } : null,
  });
}

async function insertLines(client, deliveryId, rows) {
  if (!rows.length) return;
  const col = (k) => rows.map((r) => r[k]);
  await client.query(
    `INSERT INTO supplier_delivery_items
       (delivery_id, product_id, quantity_received, unit_cost, notes,
        article_no, description, cases, bo_cases, cancelled_cases, cancel_reason, discount_per_case,
        return_deposit_per_case)
     SELECT $1, d.product_id, d.quantity_received, d.unit_cost, d.notes,
            d.article_no, d.description, d.cases, d.bo_cases, d.cancelled_cases,
            d.cancel_reason, d.discount_per_case, d.return_deposit_per_case
       FROM unnest($2::int[], $3::numeric[], $4::numeric[], $5::text[], $6::text[], $7::text[],
                   $8::int[], $9::int[], $10::int[], $11::text[], $12::numeric[], $13::numeric[])
            WITH ORDINALITY
            AS d(product_id, quantity_received, unit_cost, notes, article_no, description,
                 cases, bo_cases, cancelled_cases, cancel_reason, discount_per_case,
                 return_deposit_per_case, ord)
      ORDER BY d.ord`,
    [deliveryId, col('product_id'), col('quantity_received'), col('unit_cost'), col('notes'),
     col('article_no'), col('description'), col('cases'), col('bo_cases'),
     col('cancelled_cases'), col('cancel_reason'), col('discount_per_case'),
     rows.map((r) => r.return_deposit_per_case ?? null)]
  );
}

async function insertEmpties(client, deliveryId, rows) {
  if (!rows.length) return;
  const col = (k) => rows.map((r) => r[k]);
  await client.query(
    `INSERT INTO supplier_delivery_empties
       (delivery_id, code, description, delivered, returned, net, deposit_per_case, amount)
     SELECT $1, d.code, d.description, d.delivered, d.returned, d.net, d.deposit_per_case, d.amount
       FROM unnest($2::text[], $3::text[], $4::int[], $5::int[], $6::int[], $7::numeric[], $8::numeric[])
            WITH ORDINALITY AS d(code, description, delivered, returned, net, deposit_per_case, amount, ord)
      ORDER BY d.ord`,
    [deliveryId, col('code'), col('description'), col('delivered'), col('returned'),
     col('net'), col('deposit_per_case'), col('amount')]
  );
}

// Article number → our product, remembered on the server so every device knows it.
// 'asked' (first time this device saw the article) never overwrites a match another
// device stored first; 'changed' (someone deliberately re-pointed it) does. A line
// with no source used a match already held, which needs no write.
//
// An answered article is no longer a suggestion (migration 069): whichever product the
// person chose, the suggested pair for that article is removed in the same transaction.
async function rememberMatches(client, rows, userId) {
  const byKey = new Map();
  for (const r of rows) {
    const key = articleKey(r.article_no);
    if (!key || !r.match_source) continue;
    const prev = byKey.get(key);
    if (!prev || r.match_source === 'changed') byKey.set(key, r);
  }
  for (const [key, r] of byKey) {
    await client.query(
      `INSERT INTO supplier_article_matches
         (article_key, article_no, description, product_id, created_by, updated_by)
       VALUES ($1, $2, $3, $4, $5, $5)
       ON CONFLICT (article_key) DO ${r.match_source === 'changed'
         ? `UPDATE SET product_id = EXCLUDED.product_id,
                       description = COALESCE(EXCLUDED.description, supplier_article_matches.description),
                       updated_by = EXCLUDED.updated_by, updated_at = NOW()`
         : 'NOTHING'}`,
      [key, r.article_no.trim(), r.description, r.product_id, userId]
    );
  }
  if (byKey.size) {
    await client.query('DELETE FROM supplier_article_suggestions WHERE article_key = ANY($1::text[])', [[...byKey.keys()]]);
  }
}

// Reconcile stock after correcting/voiding a delivery. Deliveries ADD stock, so the
// per-product change is (newQty − oldQty); pass newItems = [] to fully reverse.
//
// `delivery_edit`, not `manual_adjustment` (migration 038): this is business activity,
// not somebody's stock recount, and the offline guard's HUMAN_ACTION_FOR_FIELD map
// reads `manual_adjustment` on current_stock as exactly that. Labelling a delivery
// reversal that way raised a reconciliation question about a value nobody disputed.
function stockDeltas(oldItems, newItems) {
  const deltas = {};
  for (const it of oldItems) {
    deltas[it.product_id] = (deltas[it.product_id] || 0) - Number(it.quantity_received);
  }
  for (const it of newItems) {
    deltas[it.product_id] = (deltas[it.product_id] || 0) + Number(it.quantity_received);
  }
  return deltas;
}

async function reconcileDeliveryStock(client, oldItems, newItems, deliveryId, userId, reason) {
  const deltas = stockDeltas(oldItems, newItems);
  await applyDeltaMap(client, deltas, { actionType: 'delivery_edit', reason, userId, deliveryId });
  return deltas;
}

const deliveryName = (d) => (d.delivery_no ? `SIV ${d.delivery_no}` : `Delivery #${d.id}`);

// Every SIV in `ids`, in full: its lines, EMPTIES and history. Batched so opening a
// truckload costs the same handful of round trips however many SIVs it holds.
async function getFullDeliveries(ids, runner = db) {
  const list = [...new Set(ids.map(Number).filter((n) => Number.isInteger(n) && n > 0))];
  if (!list.length) return [];
  const [{ rows: deliveries }, { rows: items }, { rows: empties }, { rows: returned }, { rows: activity }, { rows: stock }] = await allQueries(runner, [
    () => runner.query(
      `SELECT sd.*, sd.invoice_date::text AS invoice_date,
              u.full_name AS created_by_name, vu.full_name AS voided_by_name
       FROM supplier_deliveries sd
       LEFT JOIN users u ON u.id = sd.created_by
       LEFT JOIN users vu ON vu.id = sd.voided_by
       WHERE sd.id = ANY($1::int[])
       ORDER BY sd.id`,
      [list]
    ),
    () => runner.query(
      `SELECT sdi.*, p.name AS product_name, p.sku, p.unit
       FROM supplier_delivery_items sdi
       JOIN products p ON p.id = sdi.product_id
       WHERE sdi.delivery_id = ANY($1::int[])
       ORDER BY sdi.id`,
      [list]
    ),
    () => runner.query(
      'SELECT * FROM supplier_delivery_empties WHERE delivery_id = ANY($1::int[]) ORDER BY id',
      [list]
    ),
    () => runner.query(
      `SELECT id, delivery_id, size_name, cases, deposit_per_case FROM supplier_delivery_returned_empties
        WHERE delivery_id = ANY($1::int[]) ORDER BY position, id`,
      [list]
    ),
    () => runner.query(
      `SELECT al.entity_id, al.action, al.summary, al.created_at, u.full_name AS performed_by_name
       FROM activity_logs al LEFT JOIN users u ON u.id = al.performed_by
       WHERE al.entity_type = 'delivery' AND al.entity_id = ANY($1::int[])`,
      [list]
    ),
    () => runner.query(
      `SELECT ial.related_delivery_id, ial.action_type, ial.delta, ial.previous_value, ial.new_value,
              ial.reason, ial.created_at, p.name AS product_name, p.sku, p.unit,
              u.full_name AS performed_by_name
       FROM inventory_audit_logs ial
       JOIN products p ON p.id = ial.product_id
       LEFT JOIN users u ON u.id = ial.performed_by
       WHERE ial.related_delivery_id = ANY($1::int[]) AND ial.field_changed = 'current_stock'`,
      [list]
    ),
  ]);

  const group = (rows, field) => {
    const out = new Map();
    for (const r of rows) {
      const k = Number(r[field]);
      if (!out.has(k)) out.set(k, []);
      out.get(k).push(r);
    }
    return out;
  };
  const itemsBy = group(items, 'delivery_id');
  const emptiesBy = group(empties, 'delivery_id');
  const returnedBy = group(returned, 'delivery_id');
  const activityBy = group(activity, 'entity_id');
  const stockBy = group(stock, 'related_delivery_id');

  return deliveries.map((delivery) => {
    // Corrections are kept, never overwritten: what was entered and every change after
    // (activity_logs), and every stock movement it caused (inventory_audit_logs). Both
    // tables are append-only. Oldest first.
    const history = [
      ...(activityBy.get(delivery.id) || []).map((a) => ({
        kind: 'change', action: a.action, summary: a.summary,
        at: a.created_at, by: a.performed_by_name || null,
      })),
      ...(stockBy.get(delivery.id) || []).map((m) => ({
        kind: 'stock', action: m.action_type,
        product: m.sku || m.product_name, unit: m.unit,
        delta: m.delta, previous_value: m.previous_value, new_value: m.new_value,
        summary: m.reason, at: m.created_at, by: m.performed_by_name || null,
      })),
    ].sort((a, b) => new Date(a.at) - new Date(b.at) || (a.kind === 'change' ? -1 : 1));
    return {
      ...delivery,
      items: itemsBy.get(delivery.id) || [],
      empties: emptiesBy.get(delivery.id) || [],
      returned_empties: returnedBy.get(delivery.id) || [],
      history,
    };
  });
}

async function getFullDelivery(deliveryId, runner = db) {
  const [delivery] = await getFullDeliveries([deliveryId], runner);
  return delivery || null;
}

function describeLines(rows, productNames) {
  return rows.map((r) => {
    const name = productNames.get(Number(r.product_id)) || `product ${r.product_id}`;
    if (r.cases === null || r.cases === undefined) return `${name} ×${Number(r.quantity_received)}`;
    const held = [];
    if (r.bo_cases) held.push(`BO ${r.bo_cases}`);
    if (r.cancelled_cases) held.push(`Cancelled ${r.cancelled_cases}`);
    if (held.length && r.return_deposit_per_case !== null && r.return_deposit_per_case !== undefined) {
      held.push(`deposit ${Number(r.return_deposit_per_case).toFixed(2)}/cs`);
    }
    return `${r.article_no ? `${r.article_no} ` : ''}${name} ${r.cases} cs @ ${Number(r.unit_cost).toFixed(2)}`
      + `${Number(r.discount_per_case) ? ` less ${Number(r.discount_per_case).toFixed(2)}` : ''}`
      + `${held.length ? ` (${held.join(', ')})` : ''}`;
  }).join('; ');
}

async function productNameMap(runner, ids) {
  const { rows } = await runner.query(
    'SELECT id, COALESCE(sku, name) AS label FROM products WHERE id = ANY($1::int[])',
    [[...new Set(ids.map(Number))]]
  );
  return new Map(rows.map((r) => [Number(r.id), r.label]));
}

// ─── routes ─────────────────────────────────────────────────────────────────

// GET /api/v1/incoming
//
// `q` searches the supplier and the paper's own numbers (Delivery No, Load No,
// Ord.No); `supplier_name` is the older, supplier-only filter and still works.
router.get('/', async (req, res, next) => {
  try {
    const { supplier_name, q, from_date, to_date } = req.query;
    const conditions = ['sd.voided_at IS NULL']; // voided deliveries never appear
    const params = [];
    let idx = 1;

    if (supplier_name) {
      conditions.push(`sd.supplier_name ILIKE $${idx++}`);
      params.push(`%${supplier_name}%`);
    }
    if (q) {
      const like = `$${idx++}`;
      const key = `$${idx++}`;
      conditions.push(`(sd.supplier_name ILIKE ${like} OR sd.delivery_no ILIKE ${like}
                        OR sd.load_no ILIKE ${like} OR sd.order_no ILIKE ${like}
                        OR sd.delivery_no_key = ${key} OR sd.load_no_key = ${key})`);
      params.push(`%${q}%`, paperNumberKey(q));
    }
    if (from_date) {
      conditions.push(`sd.received_at >= $${idx++}`);
      params.push(from_date);
    }
    if (to_date) {
      // Inclusive of the whole "to" day (received_at is a TIMESTAMPTZ).
      conditions.push(`sd.received_at < ($${idx++}::date + INTERVAL '1 day')`);
      params.push(to_date);
    }

    const whereClause = `WHERE ${conditions.join(' AND ')}`;

    const { rows } = await db.query(
      `SELECT sd.*, sd.invoice_date::text AS invoice_date, u.full_name AS created_by_name,
              COUNT(sdi.id)::INT AS item_count,
              COALESCE(SUM(sdi.cases), 0)::INT AS cases_total,
              COALESCE(SUM(sdi.bo_cases), 0)::INT AS bo_total,
              COALESCE(SUM(sdi.cancelled_cases), 0)::INT AS cancelled_total
       FROM supplier_deliveries sd
       LEFT JOIN users u ON u.id = sd.created_by
       LEFT JOIN supplier_delivery_items sdi ON sdi.delivery_id = sd.id
       ${whereClause}
       GROUP BY sd.id, u.full_name
       ORDER BY sd.received_at DESC, sd.id DESC`,
      params
    );
    res.json(rows);
  } catch (err) {
    next(err);
  }
});

// GET /api/v1/incoming/article-matches — every remembered article number → product.
// Registered above GET /:id, which would otherwise read "article-matches" as an id.
router.get('/article-matches', async (req, res, next) => {
  try {
    const { rows } = await db.query(
      `SELECT m.article_key, m.article_no, m.description, m.product_id, m.updated_at,
              p.name AS product_name, p.sku, p.unit, p.is_active
       FROM supplier_article_matches m
       JOIN products p ON p.id = m.product_id
       ORDER BY m.article_key`
    );
    res.json(rows);
  } catch (err) {
    next(err);
  }
});

// GET /api/v1/incoming/article-suggestions — the suggested pairs (migration 069): for an
// article not yet paired, the product the owner's list says it probably is. Never used
// as a pair: the question for that article still asks, and offers this product first as
// one tap. An article that has a confirmed pair is left out. Registered above GET /:id.
router.get('/article-suggestions', async (req, res, next) => {
  try {
    const { rows } = await db.query(
      `SELECT s.article_key, s.article_no, s.description, s.product_id, s.note,
              p.name AS product_name, p.sku, p.unit, p.is_active
       FROM supplier_article_suggestions s
       JOIN products p ON p.id = s.product_id
       WHERE NOT EXISTS (SELECT 1 FROM supplier_article_matches m WHERE m.article_key = s.article_key)
       ORDER BY s.article_key`
    );
    res.json(rows);
  } catch (err) {
    next(err);
  }
});

// PUT and DELETE /api/v1/incoming/article-matches/:articleNo — pairing an article
// from the list of Coca-Cola articles — live in routes/priceHistory.js, which keeps
// each change in the change log.

// GET /api/v1/incoming/empty-sizes — the remembered sizes of empties (migration 055),
// each with its deposit per case. Registered above GET /:id.
router.get('/empty-sizes', async (req, res, next) => {
  try {
    const { rows } = await db.query(
      `SELECT name_key, name, deposit_per_case, updated_at FROM supplier_empty_sizes ORDER BY name_key`
    );
    res.json(rows);
  } catch (err) {
    next(err);
  }
});

// GET /api/v1/incoming/empties-deposits — the remembered deposit of each code in the
// printed EMPTIES block (migration 066). Registered above GET /:id.
router.get('/empties-deposits', async (req, res, next) => {
  try {
    const { rows } = await db.query(
      `SELECT code_key, code, description, deposit_per_case, updated_at FROM supplier_empties_deposits ORDER BY code_key`
    );
    res.json(rows);
  } catch (err) {
    next(err);
  }
});

// PUT /api/v1/incoming/empty-sizes/:name — remember a size, or correct its deposit per
// case for every SIV entered after. SIVs already entered keep the rate they have.
router.put('/empty-sizes/:name', async (req, res, next) => {
  try {
    const [row] = returnedEmptiesRows([{
      size_name: req.params.name, cases: 1, deposit_per_case: req.body?.deposit_per_case, size_source: 'changed',
    }]);
    await rememberSizes(db, [row], req.user.id);
    const { rows: [saved] } = await db.query(
      'SELECT name_key, name, deposit_per_case, updated_at FROM supplier_empty_sizes WHERE name_key = $1',
      [sizeKey(row.size_name)]
    );
    res.json(saved);
  } catch (err) {
    next(err);
  }
});

// GET /api/v1/incoming/sivs — the list by SIV, for holding beside PartnerKonnect: one
// row per live SIV with its Delivery No, the day the truck came, the due date, the
// printed Total, what went back, and what PartnerKonnect should ask (lib/sivReturns.js,
// the same rule the screens use). Voided SIVs are left out. Newest truck first.
//
// Each row also carries `pk_check`: what the PartnerKonnect check found for that SIV
// (lib/partnerKonnectCheck.js) and the time of the reading it rests on. Worked out on
// every read, never stored. An app version from before the check ignores it. And
// `reported_at`: when Report was last tapped on it (migration 070), or null.
router.get('/sivs', async (req, res, next) => {
  try {
    const { check, sivs } = await loadPartnerKonnectCheck(db);
    const byId = new Map(check.sivs.map((c) => [c.siv_id, c]));
    res.json(sivs.map((d) => ({ ...d, pk_check: compactCheck(byId.get(d.id)) })));
  } catch (err) {
    next(err);
  }
});

// POST /api/v1/incoming — enter an SIV (or a pre-SIV delivery) and restock products
//
// Two optional fields carry the device's version of the truth when the delivery was
// logged locally (ADR 0015 §8; ADR 0017 #9). Both are absent for a delivery logged from
// a connected client, which behaves exactly as before:
//   request_key   the retry key: generated on the device once per outbox record and
//                 resent unchanged on every retry OF THAT RECORD. It is the record's
//                 identity here, so a resend of a key already stored is answered with
//                 the stored delivery and a 200 rather than a second truckload of stock.
//   delivery_ref  '<person><device letter>-DEL-<sequence>' issued on the device at Save,
//                 or the pre-letter '<person>-DEL-<sequence>' from a tablet that has not
//                 been updated yet — both are accepted, permanently (ADR 0017 #14). It
//                 names the DELIVERY and stays unique, but is no longer what a retry is
//                 recognised by. With no request_key it still is, as the fallback for a
//                 pre-039 queued record (ADR 0006's mechanism, second table).
//
// A Delivery No already held by a live SIV is refused with 409 `duplicate_delivery_no`
// — AFTER the retry check, so a resend of this very SIV is still answered as success.
// Two tablets entering the same paper blind only meet here; the second to drain is
// refused and its outbox record goes to Needs attention with that message, never into
// stock. Same shape as a duplicated receipt number (ADR 0017 #9).
router.post('/', async (req, res, next) => {
  const { supplier_name, notes, received_at, items, delivery_ref, request_key } = req.body;
  const siv = isSivBody(req.body);
  // Which truckload (migration 054). All three are absent from piece 1's body and from
  // the pre-SIV body; such an SIV is placed by its Load No, or in a truckload of its own.
  let truckloadId = null;
  let truckloadKey = null;

  // Validate input before opening a connection/transaction — an early return after
  // BEGIN would release the client mid-transaction (pg won't auto-rollback).
  if (!supplier_name) return res.status(400).json({ error: 'supplier_name is required' });
  if (!items?.length) return res.status(400).json({ error: 'At least one item is required' });
  if (!siv && items.some((it) => !it.product_id || !it.quantity_received)) {
    return res.status(400).json({ error: 'Each item requires product_id and quantity_received' });
  }

  let rows;
  let header = null;
  let empties = [];
  let returned = [];
  let requestKey = null;
  let ref = null;
  try {
    rows = lineRows(items, siv);
    if (siv) {
      header = sivHeader(req.body);
      empties = emptiesRows(req.body.empties);
      returned = returnedEmptiesRows(req.body.returned_empties);
      Object.assign(header, totalsColumns({
        lines: rows, containers_amount: header.containers_amount, printed_total: header.printed_total,
      }));
    }
    requestKey = normalizeRequestKey(request_key);
    truckloadId = normalizeTruckloadId(req.body.truckload_id);
    truckloadKey = normalizeClientKey(req.body.truckload_key);
    if (delivery_ref !== undefined && delivery_ref !== null && delivery_ref !== '') {
      // Accepts both shapes: '1-DEL-00007' from a tablet that has not been updated yet
      // and '1A-DEL-00007' from one that has (ADR 0017 #14).
      ref = parseDeliveryRef(delivery_ref);
      // Same person-number backstop the receipt numbers carry; a delivery reference is
      // issued off the same person-and-device pair.
      assertIssuableStation(ref.station, { field: 'delivery_ref' });
    }
  } catch (err) {
    return next(err);
  }

  // The ordinary resend: the first attempt committed and only the response was lost.
  // Keyed on the retry key when the device sent one, and only on it (ADR 0017 #9);
  // on the delivery reference otherwise, which is the pre-039 fallback and stays.
  const dedupeBy = requestKey
    ? () => findByRequestKey(db, 'supplier_deliveries', requestKey)
    : (ref ? () => findByReceiptNumber(db, 'supplier_deliveries', ref) : null);

  try {
    if (dedupeBy) {
      const existingId = await dedupeBy();
      if (existingId) return res.json(await getFullDelivery(existingId));
    }
    if (siv) {
      const live = await findLiveDeliveryNo(db, header.delivery_no);
      if (live) {
        // The two lookups are separate statements, so this record's own first attempt
        // can commit between them: the key lookup above saw nothing, this one sees the
        // SIV that attempt just entered. The device aborts after five seconds and an SIV
        // takes longer than that to enter, so the outbox sends again while the first is
        // still committing — and the resend was refused as a duplicate of itself. Ask
        // the same identity question again, now that the row is visible.
        const ownId = dedupeBy ? await dedupeBy() : null;
        if (ownId) return res.json(await getFullDelivery(ownId));
        return duplicateDeliveryNo(res, header.delivery_no, live);
      }
    }
  } catch (err) {
    return next(err);
  }

  const client = await db.connect();
  try {
    await client.query('BEGIN');

    const h = header || {};
    const name = h.delivery_no ? `SIV ${h.delivery_no}` : `Delivery from ${supplier_name}`;
    // The SIV follows its truckload's day; a truckload it starts takes the day it gave,
    // as a first guess when papers by photo says so (`day_source`, migration 060).
    const placed = await placeInTruckload(client, {
      truckloadId, truckloadKey,
      numberHint: req.body.truckload_number, ownNumber: h.load_no,
      receivedAt: received_at || null, userId: req.user.id,
      newSummary: `Truckload started with ${name}`,
      daySource: req.body.day_source,
    });
    const truckload = placed.truckload;

    const { rows: [delivery] } = await client.query(
      `INSERT INTO supplier_deliveries
         (supplier_name, notes, received_at, created_by,
          receipt_station, receipt_device, receipt_sequence, request_key,
          delivery_no, order_no, load_no, invoice_date, payment_terms_days,
          printed_total, containers_amount, products_amount, discount_amount,
          total_plain, total_with_deduction, total_rule, truckload_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13,
               $14, $15, $16, $17, $18, $19, $20, $21)
       RETURNING *`,
      [supplier_name, notes || null, truckload.received_at, req.user.id,
       ref?.station ?? null, ref?.device ?? null, ref?.sequence ?? null, requestKey,
       h.delivery_no ?? null, h.order_no ?? null, h.load_no ?? null, h.invoice_date ?? null,
       h.payment_terms_days ?? null, h.printed_total ?? null, h.containers_amount ?? null,
       h.products_amount ?? null, h.discount_amount ?? null, h.total_plain ?? null,
       h.total_with_deduction ?? null, h.total_rule ?? null, truckload.id]
    );

    await insertLines(client, delivery.id, rows);
    await insertEmpties(client, delivery.id, empties);
    await insertReturnedEmpties(client, delivery.id, returned);
    // Photos of the papers (migration 059): the SIV's own pages, and its truckload's load
    // manifest pages when this SIV carries them. An older app sends neither.
    await linkPhotos(client, {
      deliveryId: delivery.id, truckloadId: truckload.id,
      photoIds: req.body.photo_ids, manifestPhotoIds: req.body.manifest_photo_ids,
    });
    if (siv) await rememberMatches(client, rows, req.user.id);
    await rememberSizes(client, returned, req.user.id);
    await rememberEmptiesDeposits(client, empties, req.user.id);

    // ADR 0028 — an SIV delivered before the start of stock counting (its truck's day,
    // received_at) adds nothing: the count at the start already stands for it.
    if (countsStock(delivery.received_at)) {
      const deltas = {};
      for (const r of rows) {
        deltas[r.product_id] = (deltas[r.product_id] || 0) + Number(r.quantity_received);
      }
      await applyDeltaMap(client, deltas, {
        actionType: 'restock',
        reason:     siv ? `${deliveryName(delivery)} (${supplier_name})` : `Supplier delivery: ${supplier_name}`,
        userId:     req.user.id,
        deliveryId: delivery.id,
      });
    }

    const names = await productNameMap(client, rows.map((r) => r.product_id));
    await logActivity(client, {
      entityType: 'delivery', entityId: delivery.id, action: 'created',
      summary: `${deliveryName(delivery)} entered from ${supplier_name}: ${describeLines(rows, names)}`
             + `${returned.length ? `. Empties back: ${describeReturned(returned)}` : ''}`,
      performedBy: req.user.id,
    });

    const how = placed.how === 'number' && !truckloadId
      ? ' (joined by its number: the same truck was already entered)'
      : '';
    const passed = placed.passedOver
      ? ` It was meant for a truckload that had been voided, so it went here instead.`
      : '';
    await logTruckload(client, truckload.id, 'siv_added', `${deliveryName(delivery)} added${how}.${passed}`, req.user.id);
    await afterPapersChanged(client, truckload.id, `${deliveryName(delivery)} added`, req.user.id);

    await client.query('COMMIT');
    res.status(201).json(await getFullDelivery(delivery.id));
  } catch (err) {
    await client.query('ROLLBACK');
    // Two drain attempts of the SAME record overlapping: both looked, neither found,
    // both inserted. Either index can be the one that fires — an identical resend
    // collides on both — so the constraint name only decides whether to look, and
    // `dedupeBy` decides what it was. See orders.js for the full reasoning.
    if (dedupeBy && (isDuplicateRequestKey(err, REQUEST_KEY_INDEX)
                  || isDuplicateReceiptNumber(err, DELIVERY_REF_INDEX)
                  || isUniqueViolation(err, DELIVERY_NO_INDEX))) {
      try {
        const existingId = await dedupeBy();
        if (existingId) return res.json(await getFullDelivery(existingId));
      } catch (lookupErr) {
        return next(lookupErr);
      }
    }
    // Two DIFFERENT SIVs racing on one Delivery No: the index refused the second.
    if (siv && isUniqueViolation(err, DELIVERY_NO_INDEX)) {
      return duplicateDeliveryNo(res, header.delivery_no, await findLiveDeliveryNo(db, header.delivery_no).catch(() => null));
    }
    // ADR 0017 #9 — a DIFFERENT record arriving on a delivery reference already stored.
    // Two separate truckloads wearing one label: never answered with the stored one, and
    // refused rather than 500'd so the outbox is not stalled behind it. See orders.js.
    if (requestKey && ref && isDuplicateReceiptNumber(err, DELIVERY_REF_INDEX)) {
      return res.status(409).json({
        error: `Delivery reference ${delivery_ref} is already used by a different delivery. `
             + 'Two deliveries cannot share a reference — re-issue this one.',
      });
    }
    next(err);
  } finally {
    client.release();
  }
});

// GET /api/v1/incoming/:id
router.get('/:id', async (req, res, next) => {
  try {
    if (!/^\d+$/.test(String(req.params.id))) return res.status(404).json({ error: 'Delivery not found' });
    const delivery = await getFullDelivery(req.params.id);
    // One deleted for good is only a tombstone the stock history points at (migration 073).
    if (!delivery || delivery.deleted_at) return res.status(404).json({ error: 'Delivery not found' });
    res.json(delivery);
  } catch (err) {
    next(err);
  }
});

const HEADER_LABELS = [
  ['supplier_name', 'Supplier'],
  ['delivery_no', 'Delivery No'],
  ['order_no', 'Ord.No'],
  ['load_no', 'Load No'],
  ['invoice_date', 'Date on the paper'],
  ['received_at', 'Truck came'],
  ['payment_terms_days', 'Payment terms (days)'],
  ['printed_total', 'Printed Total'],
  ['containers_amount', 'Containers'],
  ['notes', 'Notes'],
];

const comparable = (field, v) => {
  if (v === null || v === undefined || v === '') return '';
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (field === 'received_at' || field === 'invoice_date') return String(v).slice(0, 10);
  if (field === 'printed_total' || field === 'containers_amount') return Number(v).toFixed(2);
  return String(v);
};

// PATCH /api/v1/incoming/:id — correct an entered SIV (header, lines, empties),
// reconciling stock. Every change is kept: the stock movement in inventory_audit_logs
// (`delivery_edit`) and what changed on the paper side in activity_logs.
router.patch('/:id', async (req, res, next) => {
  const siv = isSivBody(req.body);
  let header = {};
  let newRows;
  let newEmpties;
  let newReturned;
  try {
    if (siv) header = sivHeader(req.body, { partial: true });
    if (req.body.items !== undefined) newRows = lineRows(req.body.items, siv);
    if (req.body.empties !== undefined) newEmpties = emptiesRows(req.body.empties);
    if (req.body.returned_empties !== undefined) newReturned = returnedEmptiesRows(req.body.returned_empties);
  } catch (err) {
    return next(err);
  }

  const client = await db.connect();
  try {
    await client.query('BEGIN');

    const { rows: [delivery] } = await client.query(
      'SELECT *, invoice_date::text AS invoice_date FROM supplier_deliveries WHERE id = $1 AND deleted_at IS NULL FOR UPDATE',
      [req.params.id]
    );
    if (!delivery) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Delivery not found' });
    }
    if (delivery.voided_at) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Cannot edit a voided delivery' });
    }
    // An un-updated tablet's old edit form would rewrite an SIV's lines without their
    // article numbers, cases, BO and Cancelled. Refuse rather than lose them.
    if (!siv && newRows && delivery.delivery_no) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'This SIV can only be corrected from the updated app.' });
    }

    const { supplier_name, notes } = req.body;

    if (supplier_name !== undefined && !String(supplier_name).trim()) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'supplier_name cannot be empty' });
    }

    if (header.delivery_no !== undefined) {
      const live = await findLiveDeliveryNo(client, header.delivery_no, delivery.id);
      if (live) {
        await client.query('ROLLBACK');
        return duplicateDeliveryNo(res, header.delivery_no, live);
      }
    }

    const { rows: oldItems } = await client.query(
      'SELECT * FROM supplier_delivery_items WHERE delivery_id = $1 ORDER BY id',
      [delivery.id]
    );

    const next_ = {
      supplier_name: supplier_name !== undefined ? String(supplier_name).trim() : delivery.supplier_name,
      notes:         notes !== undefined ? (notes || null) : delivery.notes,
      // The day the truck came is the truckload's (migration 054): an SIV follows it and
      // a correction cannot move one SIV's day away from its truck's.
      received_at:   delivery.received_at,
      ...Object.fromEntries(
        ['delivery_no', 'order_no', 'load_no', 'invoice_date', 'payment_terms_days',
         'printed_total', 'containers_amount']
          .map((k) => [k, header[k] !== undefined ? header[k] : delivery[k]])
      ),
    };
    const lines = newRows || oldItems;
    const isSivRow = Boolean(next_.delivery_no);
    const totals = isSivRow
      ? totalsColumns({ lines, containers_amount: next_.containers_amount, printed_total: next_.printed_total })
      : {};

    await client.query(
      `UPDATE supplier_deliveries
          SET supplier_name = $1, notes = $2, received_at = $3,
              delivery_no = $4, order_no = $5, load_no = $6, invoice_date = $7,
              payment_terms_days = $8, printed_total = $9, containers_amount = $10,
              products_amount = $11, discount_amount = $12, total_plain = $13,
              total_with_deduction = $14, total_rule = $15
        WHERE id = $16`,
      [next_.supplier_name, next_.notes, next_.received_at,
       next_.delivery_no, next_.order_no, next_.load_no, next_.invoice_date,
       next_.payment_terms_days, next_.printed_total, next_.containers_amount,
       totals.products_amount ?? delivery.products_amount,
       totals.discount_amount ?? delivery.discount_amount,
       totals.total_plain ?? delivery.total_plain,
       totals.total_with_deduction ?? delivery.total_with_deduction,
       isSivRow ? totals.total_rule : delivery.total_rule,
       delivery.id]
    );

    const changes = [];
    for (const [field, label] of HEADER_LABELS) {
      const before = comparable(field, delivery[field]);
      const after = comparable(field, next_[field]);
      if (before !== after) changes.push(`${label} '${before || '—'}' → '${after || '—'}'`);
    }

    if (newRows) {
      // An older app knows nothing of the deposit typed for what went back: its lines
      // carry no such key. Keep what is stored, line by line (same article, same product).
      if (newRows.every((r) => !r._returnDepositSent)) {
        const pool = oldItems.filter((o) => o.return_deposit_per_case !== null);
        for (const r of newRows) {
          if (r.bo_cases + r.cancelled_cases === 0) continue;
          const at = pool.findIndex((o) => Number(o.product_id) === Number(r.product_id)
            && articleKey(o.article_no) === articleKey(r.article_no));
          if (at >= 0) r.return_deposit_per_case = pool.splice(at, 1)[0].return_deposit_per_case;
        }
      }
      await client.query('DELETE FROM supplier_delivery_items WHERE delivery_id = $1', [delivery.id]);
      await insertLines(client, delivery.id, newRows);
      if (siv) await rememberMatches(client, newRows, req.user.id);

      const names = await productNameMap(client, [...oldItems, ...newRows].map((r) => r.product_id));
      const before = describeLines(oldItems, names);
      const after = describeLines(newRows, names);
      if (before !== after) changes.push(`Lines were: ${before}. Now: ${after}`);

      // ADR 0028 — a correction of an SIV delivered before the start moves no stock.
      if (countsStock(delivery.received_at)) {
        await reconcileDeliveryStock(client, oldItems, newRows, delivery.id, req.user.id,
          `${deliveryName(next_.delivery_no ? next_ : delivery)} corrected`);
      }
    }

    if (newEmpties) {
      const { rows: oldEmpties } = await client.query(
        'SELECT code, description, delivered, returned, net, deposit_per_case, amount FROM supplier_delivery_empties WHERE delivery_id = $1 ORDER BY id',
        [delivery.id]
      );
      const sig = (list) => JSON.stringify(list.map((e) => [e.code, e.description, e.delivered, e.returned, e.net,
        e.deposit_per_case === null ? null : Number(e.deposit_per_case), e.amount === null ? null : Number(e.amount)]));
      if (sig(oldEmpties) !== sig(newEmpties)) {
        await client.query('DELETE FROM supplier_delivery_empties WHERE delivery_id = $1', [delivery.id]);
        await insertEmpties(client, delivery.id, newEmpties);
        changes.push('Empties corrected');
        // Only rows that changed can teach a deposit: a form resends its EMPTIES on every
        // save, and a correction of something else must not re-teach this SIV's old ones.
        await rememberEmptiesDeposits(client, newEmpties, req.user.id);
      }
    }

    if (newReturned) {
      const { rows: oldReturned } = await client.query(
        `SELECT size_name, cases, deposit_per_case FROM supplier_delivery_returned_empties
          WHERE delivery_id = $1 ORDER BY position, id`,
        [delivery.id]
      );
      const before = describeReturned(oldReturned);
      const after = describeReturned(newReturned);
      if (before !== after) {
        await client.query('DELETE FROM supplier_delivery_returned_empties WHERE delivery_id = $1', [delivery.id]);
        await insertReturnedEmpties(client, delivery.id, newReturned);
        changes.push(`Empties back were: ${before}. Now: ${after}`);
        // As the EMPTIES above: remembered only when what went back changed.
        await rememberSizes(client, newReturned, req.user.id);
      }
    }

    if (changes.length) {
      await logActivity(client, {
        entityType: 'delivery', entityId: delivery.id, action: 'edited',
        summary: `${deliveryName(next_.delivery_no ? { ...next_, id: delivery.id } : delivery)} corrected: ${changes.join('; ')}`,
        performedBy: req.user.id,
      });
      const named = deliveryName(next_.delivery_no ? { ...next_, id: delivery.id } : delivery);
      await logTruckload(client, delivery.truckload_id, 'siv_corrected', `${named} corrected`, req.user.id);
      await afterPapersChanged(client, delivery.truckload_id, `${named} corrected: its articles or cases changed`, req.user.id);
    }

    await client.query('COMMIT');
    res.json(await getFullDelivery(delivery.id));
  } catch (err) {
    await client.query('ROLLBACK');
    if (isUniqueViolation(err, DELIVERY_NO_INDEX)) {
      return duplicateDeliveryNo(res, header.delivery_no, null);
    }
    next(err);
  } finally {
    client.release();
  }
});

// DELETE /api/v1/incoming/:id — void a delivery: reverse its restock, keep the audit trail
router.delete('/:id', async (req, res, next) => {
  const client = await db.connect();
  try {
    await client.query('BEGIN');

    const { rows: [delivery] } = await client.query(
      'SELECT * FROM supplier_deliveries WHERE id = $1 AND deleted_at IS NULL FOR UPDATE',
      [req.params.id]
    );
    if (!delivery) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Delivery not found' });
    }
    if (delivery.voided_at) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Delivery is already voided' });
    }

    const { rows: items } = await client.query(
      'SELECT product_id, quantity_received FROM supplier_delivery_items WHERE delivery_id = $1',
      [delivery.id]
    );

    // ADR 0028 — voiding an SIV delivered before the start of stock counting takes
    // nothing back, whatever stock history it has: the count at the start stands for it.
    const movesStock = countsStock(delivery.received_at);
    if (movesStock) {
      await reconcileDeliveryStock(client, items, [], delivery.id, req.user.id,
        `${deliveryName(delivery)} voided`);
    }

    await client.query(
      'UPDATE supplier_deliveries SET voided_at = NOW(), voided_by = $1 WHERE id = $2',
      [req.user.id, delivery.id]
    );

    await logActivity(client, {
      entityType: 'delivery', entityId: delivery.id, action: 'voided',
      summary: movesStock
        ? `${deliveryName(delivery)} voided; the stock it added was taken back`
        : `${deliveryName(delivery)} voided; stock not changed`,
      performedBy: req.user.id,
    });
    await logTruckload(client, delivery.truckload_id, 'siv_voided', `${deliveryName(delivery)} voided`, req.user.id);
    await afterPapersChanged(client, delivery.truckload_id, `${deliveryName(delivery)} voided`, req.user.id);

    await client.query('COMMIT');
    res.status(204).end();
  } catch (err) {
    await client.query('ROLLBACK');
    next(err);
  } finally {
    client.release();
  }
});

// DELETE /api/v1/incoming/sivs/:id — delete a VOIDED SIV for good, alone: its lines,
// empties and photos go; its truckload stays, with one line in its history naming it
// (lib/deleteForGood.js). A live SIV is refused (409 `not_voided`), whatever the device
// sends. Stock does not move: voiding already took it back. Needs a connection.
router.delete('/sivs/:id', async (req, res, next) => {
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const out = await deleteVoidedSiv(client, req.params.id, req.user.id);
    if (out.refuse) {
      await client.query('ROLLBACK');
      return res.status(out.refuse.status).json(out.refuse.body);
    }
    await client.query('COMMIT');
    return res.json({ deleted: true, ...out.deleted });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    return next(err);
  } finally {
    client.release();
  }
});

// POST /api/v1/incoming/:id/reported — the Report button on an SIV that differs from
// the AR was tapped (migration 070): it opened WhatsApp with the message and the photos,
// for the person to send to Coca-Cola. The Hub cannot know whether it was sent.
//
// Body: optional `reported_at`, the device's time of the tap (an ISO time), which a
// device that was offline sends later through its outbox; absent, the server's clock.
// Never later than the server's clock. The day only moves forward: a report sent after
// a newer one changes nothing, and so does a resend of the same one, so the outbox's
// resends are safe without a retry key. Kept in the SIV's history when it moves.
// → { id, reported_at, reported_by, reported_by_name }. 404 for no live SIV.
router.post('/:id/reported', async (req, res, next) => {
  try {
    if (!/^\d+$/.test(String(req.params.id))) return res.status(404).json({ error: 'SIV not found' });
    const raw = blankToNull(req.body?.reported_at);
    if (raw !== null && Number.isNaN(Date.parse(raw))) {
      return res.status(400).json({ error: 'reported_at must be a time' });
    }
    const client = await db.connect();
    try {
      await client.query('BEGIN');
      const { rows: [siv] } = await client.query(
        `SELECT id, delivery_no, reported_at FROM supplier_deliveries
          WHERE id = $1 AND voided_at IS NULL AND delivery_no IS NOT NULL FOR UPDATE`,
        [req.params.id]
      );
      if (!siv) {
        await client.query('ROLLBACK');
        return res.status(404).json({ error: 'SIV not found' });
      }
      const { rows: [moved] } = await client.query(
        `UPDATE supplier_deliveries
            SET reported_at = LEAST(COALESCE($2::timestamptz, NOW()), NOW()), reported_by = $3
          WHERE id = $1
            AND (reported_at IS NULL OR reported_at < LEAST(COALESCE($2::timestamptz, NOW()), NOW()))
          RETURNING id`,
        [siv.id, raw, req.user.id]
      );
      if (moved) {
        await logActivity(client, {
          entityType: 'delivery', entityId: siv.id, action: 'reported',
          summary: `${deliveryName(siv)} reported in WhatsApp`,
          performedBy: req.user.id,
        });
      }
      const { rows: [out] } = await client.query(
        `SELECT sd.id, sd.reported_at, sd.reported_by, u.full_name AS reported_by_name
           FROM supplier_deliveries sd LEFT JOIN users u ON u.id = sd.reported_by
          WHERE sd.id = $1`,
        [siv.id]
      );
      await client.query('COMMIT');
      return res.json(out);
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  } catch (err) {
    return next(err);
  }
});

// POST /api/v1/incoming/:id/move — move an SIV to another truckload: `truckload_id`
// for an existing one, or `new_truckload: true` for a new one (which is also how an SIV
// is taken out of a truckload it does not belong to). It takes the day of the truckload
// it joins, and stock follows that day (ADR 0028). Kept in the SIV's history and in both
// truckloads'. Needs a connection.
router.post('/:id/move', async (req, res, next) => {
  let targetId = null;
  try {
    targetId = normalizeTruckloadId(req.body?.truckload_id);
  } catch (err) {
    return next(err);
  }
  const toNew = req.body?.new_truckload === true;
  if (!targetId && !toNew) return res.status(400).json({ error: 'Choose the truckload to move it to' });

  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const { rows: [delivery] } = await client.query(
      'SELECT * FROM supplier_deliveries WHERE id = $1 AND deleted_at IS NULL FOR UPDATE',
      [req.params.id]
    );
    if (!delivery) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'SIV not found' });
    }
    if (delivery.voided_at) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'A voided SIV cannot be moved' });
    }
    const from = await lockTruckload(client, delivery.truckload_id);
    let to;
    if (toNew) {
      to = await createTruckload(client, {
        receivedAt: from.received_at, numberKey: delivery.load_no_key, userId: req.user.id,
        summary: `Truckload started by moving ${deliveryName(delivery)} here`,
      });
    } else {
      if (targetId === Number(delivery.truckload_id)) {
        await client.query('ROLLBACK');
        return res.status(400).json({ error: 'The SIV is already on that truckload' });
      }
      to = await lockTruckload(client, targetId);
      if (!to) {
        await client.query('ROLLBACK');
        return res.status(404).json({ error: 'Truckload not found' });
      }
      if (to.voided_at) {
        await client.query('ROLLBACK');
        return res.status(400).json({ error: 'That truckload is voided. Choose another.' });
      }
    }

    await client.query(
      'UPDATE supplier_deliveries SET truckload_id = $1, received_at = $2 WHERE id = $3',
      [to.id, to.received_at, delivery.id]
    );
    const [restocked] = await stockForDayMoves(client, [{
      id: delivery.id, delivery_no: delivery.delivery_no, voided_at: null,
      was: delivery.received_at, received_at: to.received_at,
    }], req.user.id);

    const name = deliveryName(delivery);
    await afterPapersChanged(client, from.id, `${name} moved away`, req.user.id);
    await afterPapersChanged(client, to.id, `${name} moved here`, req.user.id);
    const labels = await truckloadLabels(client, [from.id, to.id]);
    await logActivity(client, {
      entityType: 'delivery', entityId: delivery.id, action: 'moved',
      summary: `${name} moved from ${labels.get(from.id)} to ${labels.get(to.id)}. ${
        !restocked ? 'Stock not changed.'
          : countsStock(to.received_at) ? 'Its cases were added to stock.' : 'The stock it added was taken back.'}`,
      performedBy: req.user.id,
    });
    await logTruckload(client, from.id, 'siv_moved_out', `${name} moved to ${labels.get(to.id)}`, req.user.id);
    await logTruckload(client, to.id, 'siv_moved_in', `${name} moved here from ${labels.get(from.id)}`, req.user.id);

    await client.query('COMMIT');
    res.json({ siv: await getFullDelivery(delivery.id), from_truckload_id: from.id, to_truckload_id: to.id });
  } catch (err) {
    await client.query('ROLLBACK');
    next(err);
  } finally {
    client.release();
  }
});

module.exports = router;
module.exports.getFullDeliveries = getFullDeliveries;
