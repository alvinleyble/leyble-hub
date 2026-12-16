// Saving a reading of the AR (migration 056): the one path every reading takes, whether a
// phone sent it (POST /partnerkonnect/readings) or the server made it itself (the daily
// reading, lib/arDaily/). The same validation, the same upserts of every document and
// offsetting record, and the same effect on a truckload's guessed day (lib/truckDays.js).
//
// A phone's reading is filed under the account that sent it (read_by). The server's own
// reading has no account: read_by is NULL and read_by_server is TRUE (migration 061).

const { normalizeRequestKey } = require('./idempotency');
const { validateReading, documentsFrom, offsettingRecordsFrom } = require('./partnerKonnect');
const { applyArDays } = require('./truckDays');

const READING_COLUMNS = `
  r.id, r.read_at, r.received_at, r.read_by, u.full_name AS read_by_name, r.read_by_server, r.device_key,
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
  ['offsetting_amount', 'numeric'], ['open_amount', 'numeric'], ['checkbox_locked', 'boolean'],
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

/**
 * Check and save one reading.
 *
 * @param {object} pool        the pool (db): a transaction is taken from it
 * @param {object} o
 * @param {object} o.body      the reading, in POST /partnerkonnect/readings's shape
 * @param {number|null} o.readBy     the account that read it; null for the server
 * @param {boolean} [o.byServer]     the daily reading made it
 * @returns {Promise<{ status: 200|201, reading: object }>}  200: that request_key was saved before
 * @throws an Error with status 400 when the reading does not read as the AR's shape
 */
async function saveReading(pool, { body, readBy, byServer = false }) {
  const key = normalizeRequestKey(body?.request_key);
  const reading = validateReading(body);

  // The answer to this reading was lost and the phone sent it again: it is saved.
  const stored = await findByKey(pool, key);
  if (stored) return { status: 200, reading: stored };

  const documents = documentsFrom(reading.rows);
  const offsetting = offsettingRecordsFrom(reading.offsetting.records);

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows: [inserted] } = await client.query(
      `INSERT INTO partnerkonnect_readings
         (request_key, read_at, read_by, read_by_server, device_key, outcome, failure_reason, statement_as_of,
          rows, line_count, document_count,
          offsetting_outcome, offsetting_failure_reason, offsetting_rows,
          offsetting_record_count, offsetting_total_records)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10, $11, $12, $13, $14::jsonb, $15, $16)
       ON CONFLICT (request_key) WHERE request_key IS NOT NULL DO NOTHING
       RETURNING id`,
      [
        key, reading.read_at, byServer ? null : readBy, Boolean(byServer), reading.device_key, reading.outcome,
        reading.failure_reason, reading.statement_as_of, JSON.stringify(reading.rows), reading.rows.length,
        reading.rows.filter((r) => r.kind === 'document').length,
        reading.offsetting.outcome, reading.offsetting.failure_reason, JSON.stringify(reading.offsetting.records),
        reading.offsetting.records.length, reading.offsetting.total_records,
      ]
    );
    if (!inserted) {
      // The same key arrived twice at once: the other request saved it.
      await client.query('ROLLBACK');
      return { status: 200, reading: await findByKey(pool, key) };
    }
    if (documents.length) {
      await client.query(UPSERT_DOCUMENTS, [...columnArrays(documents, DOC_COLUMNS), inserted.id, reading.read_at]);
    }
    if (offsetting.length) {
      await client.query(UPSERT_OFFSETTING, [...columnArrays(offsetting, OFFSET_COLUMNS), inserted.id, reading.read_at]);
    }
    // The AR has the last word on a truckload's guessed day (migration 060).
    if (reading.outcome === 'read') {
      await applyArDays(client, { documents, userId: byServer ? null : readBy, byServer: Boolean(byServer) });
    }
    const { rows: [saved] } = await client.query(summarySelect('WHERE r.id = $1'), [inserted.id]);
    await client.query('COMMIT');
    return { status: 201, reading: saved };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

module.exports = { READING_COLUMNS, summarySelect, saveReading };
