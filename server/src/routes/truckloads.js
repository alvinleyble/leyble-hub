// The truckload and its load manifest (migration 054). Mounted inside routes/incoming.js
// ahead of its GET /:id, so these live under /api/v1/incoming/truckloads and
// /api/v1/incoming/manifests. Authentication is applied by that router.
//
// A truckload is never created on its own: its first paper (an SIV or a load manifest)
// creates it, or joins the truckload already holding that truck's number. That is one
// code path for a connected tablet and a blind one, and it is what keeps two tablets
// entering the same truck blind from making two truckloads.
const express = require('express');
const db = require('../db');
const {
  normalizeRequestKey, findByRequestKey, isDuplicateRequestKey, isUniqueViolation,
} = require('../lib/idempotency');
const { paperNumberKey } = require('../lib/sivTotals');
const { computeTruckloadCheck, describeGaps } = require('../lib/truckloadCheck');
const { manifestCheckFor } = require('../lib/manifestCheck');
const {
  STATUS, httpError, normalizeClientKey, normalizeTruckloadId, logTruckload, lockTruckload,
  createTruckload, placeInTruckload, truckloadCheck, afterPapersChanged, syncTruckloadDay,
  truckloadLabels, dayText, allQueries,
} = require('../lib/truckloads');
const { deleteVoidedTruckload } = require('../lib/deleteForGood');

const router = express.Router();

const ONE_MANIFEST_INDEX = 'supplier_load_manifests_one_per_truckload';
const MANIFEST_REQUEST_KEY_INDEX = 'supplier_load_manifests_request_key_uniq';

// Lazily: incoming.js requires this file, so requiring it at load time would be circular.
const fullDeliveries = (ids, runner) => require('./incoming').getFullDeliveries(ids, runner);

const blankToNull = (v) => {
  if (v === undefined || v === null) return null;
  const t = String(v).trim();
  return t === '' ? null : t;
};

function dateOnly(value, label) {
  const v = blankToNull(value);
  if (v === null) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(Date.parse(v))) {
    throw httpError(400, `${label} must be a date (YYYY-MM-DD)`);
  }
  return v;
}

function wholeNumber(value, label, { min = 0 } = {}) {
  if (value === undefined || value === null || value === '') return null;
  const n = Number(value);
  if (!Number.isInteger(n) || n < min) {
    throw httpError(400, `${label} must be a whole number${min > 0 ? ` of at least ${min}` : ''}`);
  }
  return n;
}

// ─── The load manifest's fields ────────────────────────────────────────────────

function manifestLineRows(lines) {
  if (!Array.isArray(lines) || !lines.length) throw httpError(400, 'Add at least one product row from the manifest');
  return lines.map((l, i) => {
    const n = i + 1;
    const articleNo = blankToNull(l?.article_no);
    if (!articleNo) throw httpError(400, `Row ${n}: article number is required`);
    const cases = wholeNumber(l.cases, `Row ${n}: cases`, { min: 1 });
    if (cases === null) throw httpError(400, `Row ${n}: cases is required`);
    return { article_no: articleNo, description: blankToNull(l.description), cases, position: i };
  });
}

// `partial` (PATCH) leaves an absent field unchanged.
function manifestFields(body, { partial = false } = {}) {
  const out = {};
  const has = (k) => body[k] !== undefined;
  if (!partial || has('shipment_no')) {
    out.shipment_no = blankToNull(body.shipment_no);
    if (!out.shipment_no) throw httpError(400, 'Shipment Number is required');
  }
  if (!partial || has('delivery_date')) out.delivery_date = dateOnly(body.delivery_date, 'Delivery Date');
  if (!partial || has('printed_total_cases')) {
    out.printed_total_cases = wholeNumber(body.printed_total_cases, 'Total For Delivered Products');
  }
  if (!partial || has('lines')) out.lines = manifestLineRows(body.lines);
  return out;
}

async function insertManifestLines(client, manifestId, rows) {
  const col = (k) => rows.map((r) => r[k]);
  await client.query(
    `INSERT INTO supplier_load_manifest_lines (manifest_id, article_no, description, cases, position)
     SELECT $1, d.article_no, d.description, d.cases, d.position
       FROM unnest($2::text[], $3::text[], $4::int[], $5::int[])
            AS d(article_no, description, cases, position)`,
    [manifestId, col('article_no'), col('description'), col('cases'), col('position')]
  );
}

const manifestName = (m) => `Load manifest (Shipment ${m.shipment_no})`;
const describeManifestLines = (rows) => rows.map((r) => `${r.article_no} ×${r.cases}`).join(', ');

// Manifests with their rows and, beside each row, which of our products the article is
// when a match is already remembered. The manifest never asks for a match.
async function loadManifests(runner, where, params) {
  const { rows: manifests } = await runner.query(
    `SELECT m.*, m.delivery_date::text AS delivery_date, u.full_name AS created_by_name
       FROM supplier_load_manifests m
       LEFT JOIN users u ON u.id = m.created_by
      WHERE ${where}
      ORDER BY m.id`,
    params
  );
  if (!manifests.length) return [];
  const ids = manifests.map((m) => m.id);
  const { rows: lines } = await runner.query(
    `SELECT l.*, p.id AS match_product_id, p.name AS match_product_name, p.sku AS match_sku
       FROM supplier_load_manifest_lines l
       LEFT JOIN supplier_article_matches am
              -- sivTotals.js articleKey in SQL: no spaces, upper-cased, leading zeros dropped.
              ON am.article_key = COALESCE(NULLIF(LTRIM(UPPER(REGEXP_REPLACE(l.article_no, '\\s+', '', 'g')), '0'), ''), '0')
       LEFT JOIN products p ON p.id = am.product_id
      WHERE l.manifest_id = ANY($1::int[])
      ORDER BY l.position, l.id`,
    [ids]
  );
  return manifests.map((m) => ({
    ...m,
    lines: lines.filter((l) => l.manifest_id === m.id).map((l) => ({
      id: l.id, article_no: l.article_no, description: l.description, cases: l.cases,
      match: l.match_product_id
        ? { product_id: l.match_product_id, product_name: l.match_product_name, sku: l.match_sku }
        : null,
    })),
  }));
}

async function getManifest(id, runner = db) {
  const [m] = await loadManifests(runner, 'm.id = $1', [id]);
  return m || null;
}

// ─── Reading truckloads ────────────────────────────────────────────────────────

// GET /api/v1/incoming/truckloads — one row per truckload, newest truck first.
// `voided_siv_ids` lists the voided SIVs still in it, so a device can drop from the
// truckloads it holds opened one deleted for good since (offline/truckloads.js).
//
// `q` finds a truckload by any of its papers' numbers (Delivery No, Load No, Ord.No,
// Shipment Number — leading zeros ignored) or its supplier. `status` narrows to one of
// 'incomplete' | 'complete' | 'voided'; `from_date` / `to_date` bound the day the truck came.
router.get('/truckloads', async (req, res, next) => {
  try {
    const { q, status, from_date, to_date } = req.query;
    const conditions = [];
    const params = [];
    const p = (v) => { params.push(v); return `$${params.length}`; };

    if (q && String(q).trim()) {
      const like = p(`%${String(q).trim()}%`);
      const key = p(paperNumberKey(q));
      conditions.push(`(EXISTS (SELECT 1 FROM supplier_deliveries d
                                 WHERE d.truckload_id = t.id AND d.voided_at IS NULL
                                   AND (d.supplier_name ILIKE ${like} OR d.delivery_no ILIKE ${like}
                                        OR d.load_no ILIKE ${like} OR d.order_no ILIKE ${like}
                                        OR d.delivery_no_key = ${key} OR d.load_no_key = ${key}))
                        OR EXISTS (SELECT 1 FROM supplier_load_manifests m
                                    WHERE m.truckload_id = t.id AND m.removed_at IS NULL
                                      AND (m.shipment_no ILIKE ${like} OR m.shipment_no_key = ${key})))`);
    }
    if (status && Object.values(STATUS).includes(status)) conditions.push(`t.status = ${p(status)}`);
    if (from_date) conditions.push(`t.received_at >= ${p(from_date)}`);
    if (to_date) conditions.push(`t.received_at < (${p(to_date)}::date + INTERVAL '1 day')`);
    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';

    const { rows } = await db.query(
      `SELECT t.id, t.received_at, t.status, t.number_key, t.confirmed_at, t.voided_at, t.created_at,
              t.day_source,
              u.full_name AS created_by_name,
              m.id AS manifest_id, m.shipment_no,
              COALESCE(s.sivs, '[]'::json) AS sivs,
              COALESCE(s.siv_count, 0)::int AS siv_count,
              COALESCE(s.cases_total, 0)::int AS cases_total,
              COALESCE(s.total_differs, FALSE) AS total_differs,
              COALESCE(k.client_keys, '{}') AS client_keys,
              COALESCE((SELECT ARRAY_AGG(vd.id ORDER BY vd.id) FROM supplier_deliveries vd
                         WHERE vd.truckload_id = t.id AND vd.voided_at IS NOT NULL), '{}') AS voided_siv_ids
         FROM supplier_truckloads t
         LEFT JOIN users u ON u.id = t.created_by
         LEFT JOIN supplier_load_manifests m ON m.truckload_id = t.id AND m.removed_at IS NULL
         LEFT JOIN LATERAL (
           SELECT json_agg(json_build_object(
                    'id', d.id, 'delivery_no', d.delivery_no, 'delivery_no_key', d.delivery_no_key,
                    'load_no', d.load_no, 'load_no_key', d.load_no_key, 'order_no', d.order_no,
                    'delivery_ref', d.delivery_ref, 'supplier_name', d.supplier_name, 'created_at', d.created_at,
                    'printed_total', d.printed_total, 'total_rule', d.total_rule,
                    'cases_total', (SELECT COALESCE(SUM(i.cases), 0) FROM supplier_delivery_items i
                                     WHERE i.delivery_id = d.id))
                    ORDER BY d.id) AS sivs,
                  COUNT(*) AS siv_count,
                  SUM((SELECT COALESCE(SUM(i.cases), 0) FROM supplier_delivery_items i
                        WHERE i.delivery_id = d.id)) AS cases_total,
                  BOOL_OR(d.delivery_no IS NOT NULL AND d.printed_total IS NOT NULL
                          AND d.total_rule IS NULL) AS total_differs
             FROM supplier_deliveries d
            WHERE d.truckload_id = t.id AND d.voided_at IS NULL
         ) s ON TRUE
         LEFT JOIN LATERAL (
           SELECT ARRAY_AGG(client_key) AS client_keys
             FROM supplier_truckload_keys WHERE truckload_id = t.id
         ) k ON TRUE
         ${where}
        ORDER BY t.received_at DESC, t.id DESC`,
      params
    );
    res.json(rows);
  } catch (err) {
    next(err);
  }
});

async function getTruckloadDetail(id, runner = db) {
  const { rows: [t] } = await runner.query(
    `SELECT t.*, u.full_name AS created_by_name, cu.full_name AS confirmed_by_name,
            vu.full_name AS voided_by_name,
            COALESCE((SELECT ARRAY_AGG(client_key) FROM supplier_truckload_keys WHERE truckload_id = t.id), '{}')
              AS client_keys
       FROM supplier_truckloads t
       LEFT JOIN users u ON u.id = t.created_by
       LEFT JOIN users cu ON cu.id = t.confirmed_by
       LEFT JOIN users vu ON vu.id = t.voided_by
      WHERE t.id = $1`,
    [id]
  );
  if (!t) return null;

  const [manifests, { rows: sivIds }, { rows: history }] = await allQueries(runner, [
    () => loadManifests(runner, 'm.truckload_id = $1 AND m.removed_at IS NULL', [id]),
    () => runner.query('SELECT id FROM supplier_deliveries WHERE truckload_id = $1 ORDER BY id', [id]),
    () => runner.query(
      `SELECT al.action, al.summary, al.created_at AS at, u.full_name AS by
         FROM activity_logs al LEFT JOIN users u ON u.id = al.performed_by
        WHERE al.entity_type = 'truckload' AND al.entity_id = $1
        ORDER BY al.created_at, al.id`,
      [id]
    ),
  ]);
  const all = await fullDeliveries(sivIds.map((r) => r.id), runner);
  const sivs = all.filter((d) => !d.voided_at);
  const manifest = manifests[0] || null;
  return {
    ...t,
    manifest,
    sivs,
    voided_sivs: all.filter((d) => d.voided_at),
    history,
    check: computeTruckloadCheck({ manifest, sivs }),
    // The silent papers check (lib/manifestCheck.js): null with no manifest read, and on
    // a voided truckload. A leaf — if it cannot be worked out, the rest still answers.
    manifest_check: t.voided_at ? null : await manifestCheckFor(runner, t.id, sivs).catch(() => null),
  };
}

// GET /api/v1/incoming/truckloads/:id — the truckload, its manifest, every SIV in full
// (live and voided), its own history, the papers check against a stored manifest, and
// `manifest_check`, the silent one from its manifest photos' readings (migration 063).
router.get('/truckloads/:id', async (req, res, next) => {
  try {
    if (!/^\d+$/.test(String(req.params.id))) return res.status(404).json({ error: 'Truckload not found' });
    const t = await getTruckloadDetail(req.params.id);
    if (!t) return res.status(404).json({ error: 'Truckload not found' });
    res.json(t);
  } catch (err) {
    next(err);
  }
});

// Runs `fn(client)` in a transaction and answers with the truckload in full. `fn` may
// return { status, body } to answer differently (after its own ROLLBACK is done here).
async function inTransaction(res, next, fn) {
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const out = await fn(client);
    if (out && out.refuse) {
      await client.query('ROLLBACK');
      return res.status(out.refuse.status).json(out.refuse.body);
    }
    await client.query('COMMIT');
    // A body given as a function is read after COMMIT, on the pool, where its queries
    // can run side by side.
    const body = typeof out?.body === 'function' ? await out.body() : out?.body;
    return res.status(out?.status || 200).json(body ?? null);
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    return next(err);
  } finally {
    client.release();
  }
}

const refuse = (status, error, extra = {}) => ({ refuse: { status, body: { error, ...extra } } });

async function liveTruckloadOrRefuse(client, id) {
  const t = await lockTruckload(client, id);
  if (!t) return { error: refuse(404, 'Truckload not found') };
  if (t.voided_at) return { error: refuse(400, 'This truckload is voided') };
  return { t };
}

// PATCH /api/v1/incoming/truckloads/:id — the day the truck came. Its SIVs follow it, and
// their stock follows a day moved across the start of stock counting (ADR 0028).
// Does not touch the papers check, so a Complete truckload stays Complete. A day saved
// here is a person's (migration 060): a reading of the AR never replaces it, even when
// it is the day the truckload already had.
router.patch('/truckloads/:id', async (req, res, next) => {
  let day;
  try {
    day = dateOnly(req.body?.received_at, 'The day the truck came');
    if (!day) throw httpError(400, 'The day the truck came is required');
  } catch (err) {
    return next(err);
  }
  return inTransaction(res, next, async (client) => {
    const { t, error } = await liveTruckloadOrRefuse(client, req.params.id);
    if (error) return error;
    const before = dayText(t.received_at);
    if (before !== day) {
      await client.query(
        'UPDATE supplier_truckloads SET received_at = $1::date, updated_at = NOW() WHERE id = $2',
        [day, t.id]
      );
      await syncTruckloadDay(client, t.id, req.user.id);
      await logTruckload(client, t.id, 'edited', `Truck came '${before}' → '${day}'`, req.user.id);
    }
    if (t.day_source && t.day_source !== 'person') {
      await client.query(
        "UPDATE supplier_truckloads SET day_source = 'person', updated_at = NOW() WHERE id = $1",
        [t.id]
      );
    }
    return { body: () => getTruckloadDetail(t.id) };
  });
});

// POST /api/v1/incoming/truckloads/:id/confirm — the user says all of this truckload's
// papers are in. With gaps in the check the server answers 409 `check_gaps` listing them
// unless `accept_gaps: true` is sent (the screen shows them and asks once more); the
// accepted gaps are kept in the history. Stock is not touched: every SIV added its own.
router.post('/truckloads/:id/confirm', async (req, res, next) => inTransaction(res, next, async (client) => {
  const { t, error } = await liveTruckloadOrRefuse(client, req.params.id);
  if (error) return error;
  if (t.status === STATUS.COMPLETE) return { body: () => getTruckloadDetail(t.id) };

  const { check, signature } = await truckloadCheck(client, t.id);
  const gaps = describeGaps(check);
  if (gaps.length && req.body?.accept_gaps !== true) {
    return refuse(409, 'The papers do not all agree yet', { code: 'check_gaps', gaps });
  }
  await client.query(
    `UPDATE supplier_truckloads
        SET status = 'complete', confirmed_at = NOW(), confirmed_by = $1,
            confirmed_signature = $2, updated_at = NOW()
      WHERE id = $3`,
    [req.user.id, signature, t.id]
  );
  await logTruckload(client, t.id, 'confirmed', gaps.length
    ? `All papers confirmed in, with these differences accepted: ${gaps.join('; ')}`
    : 'All papers confirmed in; the load manifest and the SIVs agree', req.user.id);
  return { body: () => getTruckloadDetail(t.id) };
}));

// POST /api/v1/incoming/truckloads/:id/reopen — back to Papers incomplete, by hand.
router.post('/truckloads/:id/reopen', async (req, res, next) => inTransaction(res, next, async (client) => {
  const { t, error } = await liveTruckloadOrRefuse(client, req.params.id);
  if (error) return error;
  if (t.status !== STATUS.COMPLETE) return refuse(400, 'Only a confirmed truckload can be reopened');
  await client.query(
    `UPDATE supplier_truckloads
        SET status = 'incomplete', confirmed_at = NULL, confirmed_by = NULL,
            confirmed_signature = NULL, updated_at = NOW()
      WHERE id = $1`,
    [t.id]
  );
  await logTruckload(client, t.id, 'reopened', 'Reopened', req.user.id);
  return { body: () => getTruckloadDetail(t.id) };
}));

// POST /api/v1/incoming/truckloads/:id/void — only a truckload with no live SIV. Its
// SIVs are voided (which takes their stock back) or moved first. A manifest still on it
// stays with it, read-only.
router.post('/truckloads/:id/void', async (req, res, next) => inTransaction(res, next, async (client) => {
  const { t, error } = await liveTruckloadOrRefuse(client, req.params.id);
  if (error) return error;
  const { rows: [{ n }] } = await client.query(
    'SELECT COUNT(*)::int AS n FROM supplier_deliveries WHERE truckload_id = $1 AND voided_at IS NULL',
    [t.id]
  );
  if (n > 0) {
    return refuse(409, `This truckload still has ${n} SIV${n === 1 ? '' : 's'}. `
      + 'Void them or move them to another truckload first.', { code: 'has_sivs' });
  }
  await client.query(
    `UPDATE supplier_truckloads
        SET status = 'voided', voided_at = NOW(), voided_by = $1, updated_at = NOW()
      WHERE id = $2`,
    [req.user.id, t.id]
  );
  await logTruckload(client, t.id, 'voided', 'Truckload voided', req.user.id);
  return { body: () => getTruckloadDetail(t.id) };
}));

// DELETE /api/v1/incoming/truckloads/:id — delete a VOIDED truckload for good, with
// every SIV in it, its load manifest and its photos (lib/deleteForGood.js). A live one is
// refused (409 `not_voided`), whatever the device sends. Stock does not move: voiding
// already took it back. One line in the activity log names it and who deleted it.
router.delete('/truckloads/:id', async (req, res, next) => inTransaction(res, next, async (client) => {
  const out = await deleteVoidedTruckload(client, req.params.id, req.user.id);
  if (out.refuse) return out;
  return { body: { deleted: true, ...out.deleted } };
}));

// ─── The load manifest ─────────────────────────────────────────────────────────

const manifestExists = (existing) => refuse(409,
  `This truckload already has a load manifest (Shipment ${existing.shipment_no}). `
  + 'A truckload has one load manifest — this one was not added. Open that truckload to '
  + 'correct its manifest, or move one of them to another truckload.',
  { code: 'manifest_exists', existing: { id: existing.id, shipment_no: existing.shipment_no } });

async function liveManifestOf(client, truckloadId) {
  const { rows: [m] } = await client.query(
    'SELECT id, shipment_no FROM supplier_load_manifests WHERE truckload_id = $1 AND removed_at IS NULL',
    [truckloadId]
  );
  return m || null;
}

// POST /api/v1/incoming/manifests — enter a truckload's load manifest. Placed exactly
// like an SIV (truckload_id / truckload_key / truckload_number, then its own Shipment
// Number, else a new truckload). Works from the outbox: `request_key` makes a resend
// answer with the stored manifest. A truckload that already has a manifest refuses a
// second (409 `manifest_exists`) — blind, that record waits in Needs attention.
router.post('/manifests', async (req, res, next) => {
  let fields;
  let requestKey;
  let truckloadId;
  let truckloadKey;
  try {
    fields = manifestFields(req.body || {});
    requestKey = normalizeRequestKey(req.body?.request_key);
    truckloadId = normalizeTruckloadId(req.body?.truckload_id);
    truckloadKey = normalizeClientKey(req.body?.truckload_key);
  } catch (err) {
    return next(err);
  }
  const answerStored = async () => {
    const id = requestKey ? await findByRequestKey(db, 'supplier_load_manifests', requestKey) : null;
    return id ? getManifest(id) : null;
  };

  try {
    const stored = await answerStored();
    if (stored) return res.json(stored);
  } catch (err) {
    return next(err);
  }

  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const name = manifestName(fields);
    const { truckload: t, how, passedOver } = await placeInTruckload(client, {
      truckloadId, truckloadKey, numberHint: req.body.truckload_number, ownNumber: fields.shipment_no,
      receivedAt: dateOnly(req.body.received_at, 'The day the truck came'), userId: req.user.id,
      newSummary: `Truckload started with its ${name.toLowerCase()}`,
    });
    const existing = await liveManifestOf(client, t.id);
    if (existing) {
      await client.query('ROLLBACK');
      return res.status(409).json(manifestExists(existing).refuse.body);
    }
    const { rows: [m] } = await client.query(
      `INSERT INTO supplier_load_manifests
         (truckload_id, shipment_no, delivery_date, printed_total_cases, request_key, created_by)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
      [t.id, fields.shipment_no, fields.delivery_date, fields.printed_total_cases, requestKey, req.user.id]
    );
    await insertManifestLines(client, m.id, fields.lines);
    const joined = how === 'number' && !truckloadId ? ' (joined by its number: the same truck was already entered)' : '';
    const passed = passedOver ? ' It was meant for a truckload that had been voided, so it went here instead.' : '';
    await logTruckload(client, t.id, 'manifest_added',
      `${name} added${joined}: ${describeManifestLines(fields.lines)}.${passed}`, req.user.id);
    await afterPapersChanged(client, t.id, `${name} added`, req.user.id);
    await client.query('COMMIT');
    res.status(201).json(await getManifest(m.id));
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    if (requestKey && (isDuplicateRequestKey(err, MANIFEST_REQUEST_KEY_INDEX) || isUniqueViolation(err, ONE_MANIFEST_INDEX))) {
      const stored = await answerStored().catch(() => null);
      if (stored) return res.json(stored);
    }
    if (isUniqueViolation(err, ONE_MANIFEST_INDEX)) {
      return res.status(409).json({
        code: 'manifest_exists',
        error: 'This truckload already has a load manifest. A truckload has one load manifest — this one was not added.',
      });
    }
    next(err);
  } finally {
    client.release();
  }
});

async function lockLiveManifest(client, id) {
  const { rows: [m] } = await client.query(
    'SELECT *, delivery_date::text AS delivery_date FROM supplier_load_manifests WHERE id = $1 FOR UPDATE',
    [id]
  );
  if (!m) return { error: refuse(404, 'Load manifest not found') };
  if (m.removed_at) return { error: refuse(400, 'This load manifest was removed') };
  return { m };
}

// PATCH /api/v1/incoming/manifests/:id — change any of its fields. New rows put a
// Complete truckload back to Papers incomplete; the Shipment Number, date or printed
// total do not touch the check and leave it Complete.
router.patch('/manifests/:id', async (req, res, next) => {
  let fields;
  try {
    fields = manifestFields(req.body || {}, { partial: true });
  } catch (err) {
    return next(err);
  }
  return inTransaction(res, next, async (client) => {
    const { m, error } = await lockLiveManifest(client, req.params.id);
    if (error) return error;
    const next_ = {
      shipment_no: fields.shipment_no !== undefined ? fields.shipment_no : m.shipment_no,
      delivery_date: fields.delivery_date !== undefined ? fields.delivery_date : m.delivery_date,
      printed_total_cases: fields.printed_total_cases !== undefined ? fields.printed_total_cases : m.printed_total_cases,
    };
    const changes = [];
    const show = (v) => (v === null || v === undefined || v === '' ? '—' : String(v));
    if (show(m.shipment_no) !== show(next_.shipment_no)) changes.push(`Shipment Number '${show(m.shipment_no)}' → '${show(next_.shipment_no)}'`);
    if (show(m.delivery_date) !== show(next_.delivery_date)) changes.push(`Delivery Date '${show(m.delivery_date)}' → '${show(next_.delivery_date)}'`);
    if (show(m.printed_total_cases) !== show(next_.printed_total_cases)) {
      changes.push(`Total For Delivered Products '${show(m.printed_total_cases)}' → '${show(next_.printed_total_cases)}'`);
    }
    await client.query(
      `UPDATE supplier_load_manifests
          SET shipment_no = $1, delivery_date = $2, printed_total_cases = $3, updated_at = NOW()
        WHERE id = $4`,
      [next_.shipment_no, next_.delivery_date, next_.printed_total_cases, m.id]
    );
    if (fields.lines) {
      const { rows: old } = await client.query(
        'SELECT article_no, description, cases FROM supplier_load_manifest_lines WHERE manifest_id = $1 ORDER BY position, id',
        [m.id]
      );
      const sig = (rows) => JSON.stringify(rows.map((r) => [r.article_no, r.description || null, Number(r.cases)]));
      if (sig(old) !== sig(fields.lines)) {
        await client.query('DELETE FROM supplier_load_manifest_lines WHERE manifest_id = $1', [m.id]);
        await insertManifestLines(client, m.id, fields.lines);
        changes.push(`Rows were: ${describeManifestLines(old)}. Now: ${describeManifestLines(fields.lines)}`);
      }
    }
    if (changes.length) {
      await logTruckload(client, m.truckload_id, 'manifest_edited',
        `${manifestName(next_)} corrected: ${changes.join('; ')}`, req.user.id);
      await afterPapersChanged(client, m.truckload_id, `${manifestName(next_)} rows changed`, req.user.id);
    }
    return { body: () => getManifest(m.id) };
  });
});

// POST /api/v1/incoming/manifests/:id/move — to another truckload that has none
// (`truckload_id`), or to a new one (`new_truckload: true`).
router.post('/manifests/:id/move', async (req, res, next) => {
  let targetId;
  try {
    targetId = normalizeTruckloadId(req.body?.truckload_id);
  } catch (err) {
    return next(err);
  }
  const toNew = req.body?.new_truckload === true;
  if (!targetId && !toNew) return res.status(400).json({ error: 'Choose the truckload to move it to' });
  return inTransaction(res, next, async (client) => {
    const { m, error } = await lockLiveManifest(client, req.params.id);
    if (error) return error;
    const from = await lockTruckload(client, m.truckload_id);
    let to;
    if (toNew) {
      to = await createTruckload(client, {
        receivedAt: from.received_at, numberKey: paperNumberKey(m.shipment_no), userId: req.user.id,
        summary: `Truckload started by moving its ${manifestName(m).toLowerCase()} here`,
      });
    } else {
      if (targetId === Number(m.truckload_id)) return refuse(400, 'The load manifest is already on that truckload');
      const got = await liveTruckloadOrRefuse(client, targetId);
      if (got.error) return got.error;
      to = got.t;
      const existing = await liveManifestOf(client, to.id);
      if (existing) return manifestExists(existing);
    }
    await client.query(
      'UPDATE supplier_load_manifests SET truckload_id = $1, updated_at = NOW() WHERE id = $2',
      [to.id, m.id]
    );
    await afterPapersChanged(client, from.id, `${manifestName(m)} moved away`, req.user.id);
    await afterPapersChanged(client, to.id, `${manifestName(m)} moved here`, req.user.id);
    const labels = await truckloadLabels(client, [from.id, to.id]);
    await logTruckload(client, from.id, 'manifest_moved_out', `${manifestName(m)} moved to ${labels.get(to.id)}`, req.user.id);
    await logTruckload(client, to.id, 'manifest_moved_in', `${manifestName(m)} moved here from ${labels.get(from.id)}`, req.user.id);
    return { body: async () => ({ manifest: await getManifest(m.id), from_truckload_id: from.id, to_truckload_id: to.id }) };
  });
});

// DELETE /api/v1/incoming/manifests/:id — take the load manifest off its truckload.
// Kept (removed_at), so the history can still name it.
router.delete('/manifests/:id', async (req, res, next) => inTransaction(res, next, async (client) => {
  const { m, error } = await lockLiveManifest(client, req.params.id);
  if (error) return error;
  await client.query(
    'UPDATE supplier_load_manifests SET removed_at = NOW(), removed_by = $1, updated_at = NOW() WHERE id = $2',
    [req.user.id, m.id]
  );
  await logTruckload(client, m.truckload_id, 'manifest_removed', `${manifestName(m)} removed`, req.user.id);
  await afterPapersChanged(client, m.truckload_id, `${manifestName(m)} removed`, req.user.id);
  return { body: () => getTruckloadDetail(m.truckload_id) };
}));

router.getTruckloadDetail = getTruckloadDetail;

module.exports = router;
