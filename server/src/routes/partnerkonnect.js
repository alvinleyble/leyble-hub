const express = require('express');
const db = require('../db');
const { requireAuth } = require('../middleware/auth');
const { normalizeRequestKey } = require('../lib/idempotency');
const { validateReading, documentsFrom, offsettingRecordsFrom } = require('../lib/partnerKonnect');
const { loadPartnerKonnectCheck } = require('../lib/sivList');
const { applyArDays, guessCount } = require('../lib/truckDays');

// PartnerKonnect readings (migration 056): what the phone read off Coca-Cola's portal.
//
//   POST /api/v1/partnerkonnect/readings         save one reading
//   GET  /api/v1/partnerkonnect/readings/latest  the latest reading, with its lines
//   GET  /api/v1/partnerkonnect/check            the check: every live SIV against
//                                                every reading kept (read-only)
//
// The same sign-in and app-version rules as every other /api/v1 route (requireAuth),
// and, like every other route in this app, any signed-in account may use them
// (users.role authorizes nothing). The readings routes keep what the page showed; the
// check route compares it with the app's own SIVs (lib/partnerKonnectCheck.js), worked
// out on every read and never stored.

const router = express.Router();
router.use(requireAuth);

const READING_COLUMNS = `
  r.id, r.read_at, r.received_at, r.read_by, u.full_name AS read_by_name, r.device_key,
  r.outcome, r.failure_reason, to_char(r.statement_as_of, 'YYYY-MM-DD') AS statement_as_of,
  r.line_count, r.document_count, r.offsetting_outcome, r.offsetting_failure_reason,
  r.offsetting_record_count, r.offsetting_total_records`;

const summarySelect = (where) => `
  SELECT ${READING_COLUMNS}
    FROM partnerkonnect_readings r LEFT JOIN users u ON u.id = r.read_by
   ${where}`;

// The document columns kept per Document No., with their Postgres types for unnest.
const DOC_COLUMNS = [
  ['document_no', 'text'], ['doc_date', 'date'], ['reference_no', 'text'], ['assignment_no', 'text'],
  ['delivery_no', 'text'], ['due_date', 'date'], ['invoice_amount', 'numeric'], ['amount_paid', 'numeric'],
  ['offsetting_amount', 'numeric'], ['open_amount', 'numeric'],
];
const OFFSET_COLUMNS = [
  ['adjustment_no', 'text'], ['status_date', 'date'], ['date_adjusted', 'date'], ['status', 'text'],
  ['clearing_document_no', 'text'], ['ara_remarks', 'text'],
];

/**
 * One set-based upsert per table (never a loop of queries: every round trip to the
 * database is ~200ms from the API). A row seen again keeps its first sighting and
 * takes this reading as its last — unless this reading is OLDER than the last one
 * stored (a reading kept on a phone with no connection and sent later), in which case
 * the newer values stay and only an earlier first sighting is taken.
 */
function upsertSql(table, key, columns) {
  const names = columns.map(([n]) => n);
  const unnest = columns.map(([, t], i) => `$${i + 1}::${t}[]`).join(', ');
  const n = columns.length;
  const newer = `EXCLUDED.last_seen_at >= ${table}.last_seen_at`;
  const latest = names.filter((c) => c !== key)
    .map((c) => `${c} = CASE WHEN ${newer} THEN EXCLUDED.${c} ELSE ${table}.${c} END`);
  return `
    INSERT INTO ${table} (${names.join(', ')}, first_seen_reading_id, first_seen_at, last_seen_reading_id, last_seen_at)
    SELECT v.*, $${n + 1}::int, $${n + 2}::timestamptz, $${n + 1}::int, $${n + 2}::timestamptz
      FROM unnest(${unnest}) AS v(${names.join(', ')})
    ON CONFLICT (${key}) DO UPDATE SET
      ${latest.join(',\n      ')},
      last_seen_reading_id  = CASE WHEN ${newer} THEN EXCLUDED.last_seen_reading_id ELSE ${table}.last_seen_reading_id END,
      last_seen_at          = GREATEST(${table}.last_seen_at, EXCLUDED.last_seen_at),
      first_seen_reading_id = CASE WHEN EXCLUDED.first_seen_at < ${table}.first_seen_at
                                   THEN EXCLUDED.first_seen_reading_id ELSE ${table}.first_seen_reading_id END,
      first_seen_at         = LEAST(${table}.first_seen_at, EXCLUDED.first_seen_at)`;
}

const UPSERT_DOCUMENTS = upsertSql('partnerkonnect_documents', 'document_no', DOC_COLUMNS);
const UPSERT_OFFSETTING = upsertSql('partnerkonnect_offsetting_records', 'adjustment_no', OFFSET_COLUMNS);

const columnArrays = (rows, columns) => columns.map(([c]) => rows.map((r) => r[c] ?? null));

async function findByKey(runner, key) {
  if (!key) return null;
  const { rows: [r] } = await runner.query(summarySelect('WHERE r.request_key = $1'), [key]);
  return r || null;
}

// POST /api/v1/partnerkonnect/readings
router.post('/readings', async (req, res, next) => {
  let reading;
  let key;
  try {
    key = normalizeRequestKey(req.body?.request_key);
    reading = validateReading(req.body);
  } catch (err) {
    return res.status(err.status || 400).json({ error: err.message });
  }

  // The answer to this reading was lost and the phone sent it again: it is saved.
  try {
    const stored = await findByKey(db, key);
    if (stored) return res.status(200).json({ reading: stored });
  } catch (err) {
    return next(err);
  }

  const documents = documentsFrom(reading.rows);
  const offsetting = offsettingRecordsFrom(reading.offsetting.records);

  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const { rows: [inserted] } = await client.query(
      `INSERT INTO partnerkonnect_readings
         (request_key, read_at, read_by, device_key, outcome, failure_reason, statement_as_of,
          rows, line_count, document_count,
          offsetting_outcome, offsetting_failure_reason, offsetting_rows,
          offsetting_record_count, offsetting_total_records)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10, $11, $12, $13::jsonb, $14, $15)
       ON CONFLICT (request_key) WHERE request_key IS NOT NULL DO NOTHING
       RETURNING id`,
      [
        key, reading.read_at, req.user.id, reading.device_key, reading.outcome, reading.failure_reason,
        reading.statement_as_of, JSON.stringify(reading.rows), reading.rows.length,
        reading.rows.filter((r) => r.kind === 'document').length,
        reading.offsetting.outcome, reading.offsetting.failure_reason, JSON.stringify(reading.offsetting.records),
        reading.offsetting.records.length, reading.offsetting.total_records,
      ]
    );
    if (!inserted) {
      // The same key arrived twice at once: the other request saved it.
      await client.query('ROLLBACK');
      return res.status(200).json({ reading: await findByKey(db, key) });
    }
    if (documents.length) {
      await client.query(UPSERT_DOCUMENTS, [...columnArrays(documents, DOC_COLUMNS), inserted.id, reading.read_at]);
    }
    if (offsetting.length) {
      await client.query(UPSERT_OFFSETTING, [...columnArrays(offsetting, OFFSET_COLUMNS), inserted.id, reading.read_at]);
    }
    // The AR has the last word on a truckload's guessed day (migration 060).
    if (reading.outcome === 'read') await applyArDays(client, { documents, userId: req.user.id });
    const { rows: [saved] } = await client.query(summarySelect('WHERE r.id = $1'), [inserted.id]);
    await client.query('COMMIT');
    return res.status(201).json({ reading: saved });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    return next(err);
  } finally {
    client.release();
  }
});

// GET /api/v1/partnerkonnect/readings/latest — the latest reading, its rows and its
// Offsetting Summary records exactly as read, or { reading: null } before the first.
router.get('/readings/latest', async (req, res, next) => {
  try {
    const { rows: [r] } = await db.query(
      `SELECT ${READING_COLUMNS}, r.rows, r.offsetting_rows
         FROM partnerkonnect_readings r LEFT JOIN users u ON u.id = r.read_by
        ORDER BY r.read_at DESC, r.id DESC
        LIMIT 1`
    );
    res.json({ reading: r || null });
  } catch (err) {
    next(err);
  }
});

// GET /api/v1/partnerkonnect/check — what PartnerKonnect asks for each SIV against what
// the app works out it should ask: the bar's counts and pesos, and the full list.
// Every live SIV's own outcome rides GET /incoming/sivs instead, so this answer does
// not grow with every SIV ever entered. Read-only; nothing is stored. `guesses` says how
// often a truckload's first-guess day was the day the AR gave (lib/truckDays.js).
router.get('/check', async (req, res, next) => {
  try {
    const [{ check: { sivs, ...answer } }, guesses] = await Promise.all([loadPartnerKonnectCheck(db), guessCount(db)]);
    res.json({ ...answer, guesses });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
