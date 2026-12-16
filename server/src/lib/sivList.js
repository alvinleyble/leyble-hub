// The list by SIV and the PartnerKonnect check, read from the database.
//
//   listSivs(db)                 every live SIV with what PartnerKonnect should ask for it
//                                (lib/sivReturns.js) — GET /incoming/sivs
//   loadPartnerKonnectCheck(db)  those SIVs against every PartnerKonnect reading kept
//                                (lib/partnerKonnectCheck.js) — GET /partnerkonnect/check,
//                                and each SIV's outcome on GET /incoming/sivs
//
// Set-based: a fixed handful of queries whatever the number of SIVs or documents, run
// side by side where they do not depend on each other (every round trip to the
// database is ~200ms from the API).

const { sivSummary, computeAmountToPay } = require('./sivReturns');
const { comparePartnerKonnect, manilaDay, sivCredits } = require('./partnerKonnectCheck');
const { archiveDayOf } = require('./sivArchive');

/** Every live SIV (a Delivery No., not voided), newest truck first, with its summary. */
async function listSivs(runner, { credits = false } = {}) {
  const { rows: sivs } = await runner.query(
    `SELECT sd.id, sd.delivery_no, sd.delivery_no_key, sd.load_no, sd.order_no, sd.delivery_ref,
            sd.supplier_name, sd.truckload_id, sd.payment_terms_days, sd.printed_total,
            sd.containers_amount, sd.total_rule, sd.invoice_date::text AS invoice_date,
            COALESCE(t.received_at, sd.received_at) AS received_at,
            to_char(COALESCE(t.received_at, sd.received_at) AT TIME ZONE 'Asia/Manila', 'YYYY-MM-DD') AS truck_day,
            t.received_at AS truckload_received_at, sd.reported_at
       FROM supplier_deliveries sd
       LEFT JOIN supplier_truckloads t ON t.id = sd.truckload_id
      WHERE sd.voided_at IS NULL AND sd.delivery_no IS NOT NULL
      ORDER BY COALESCE(t.received_at, sd.received_at) DESC, sd.id DESC`
  );
  const ids = sivs.map((d) => d.id);
  const [{ rows: items }, { rows: empties }, { rows: returned }] = await Promise.all([
    runner.query(
      `SELECT delivery_id, article_no, description, cases, unit_cost, discount_per_case,
              bo_cases, cancelled_cases, return_deposit_per_case
         FROM supplier_delivery_items WHERE delivery_id = ANY($1::int[]) ORDER BY id`,
      [ids]
    ),
    runner.query(
      `SELECT delivery_id, code, description, delivered, deposit_per_case
         FROM supplier_delivery_empties WHERE delivery_id = ANY($1::int[]) ORDER BY id`,
      [ids]
    ),
    runner.query(
      `SELECT delivery_id, size_name, cases, deposit_per_case
         FROM supplier_delivery_returned_empties WHERE delivery_id = ANY($1::int[]) ORDER BY position, id`,
      [ids]
    ),
  ]);
  const by = (rows) => {
    const out = new Map();
    for (const r of rows) {
      if (!out.has(r.delivery_id)) out.set(r.delivery_id, []);
      out.get(r.delivery_id).push(r);
    }
    return out;
  };
  const itemsBy = by(items);
  const emptiesBy = by(empties);
  const returnedBy = by(returned);
  return sivs.map(({ truckload_received_at: truckloadReceivedAt, ...d }) => {
    const paper = {
      printed_total: d.printed_total,
      containers_amount: d.containers_amount,
      payment_terms_days: d.payment_terms_days,
      lines: (itemsBy.get(d.id) || []).map((it) => ({ ...it, unit_price: it.unit_cost })),
      empties: emptiesBy.get(d.id) || [],
      returned_empties: returnedBy.get(d.id) || [],
    };
    return {
      ...d,
      // The day the 60 days count from (lib/sivArchive.js). Every SIV stays in this list
      // archived or not, so the AR check and an older app see all of them; the device
      // works out from this day whether the first screen shows it.
      archive_day: archiveDayOf({ truckloadReceivedAt, printedDate: d.invoice_date }),
      ...sivSummary(paper, d.truck_day),
      // Each credit written on the SIV, for the Dashboard's AR tab only (`credits`).
      ...(credits ? { credits: sivCredits(computeAmountToPay(paper)) } : {}),
    };
  });
}

// The rows as read of the readings either side of each of the store's own payments' first
// sighting (lib/partnerKonnectPayment.js's "The bills a payment covers"): for every line
// taking money off on the statement as last read, the reading that first showed it and
// the last reading that counts before that one. A handful of readings, and only the
// fields that rule reads, whatever the number of readings kept.
const PAYMENT_READING_ROWS = `
  WITH latest AS (
    SELECT id FROM partnerkonnect_readings WHERE outcome = 'read' ORDER BY read_at DESC, id DESC LIMIT 1
  ), firsts AS (
    SELECT DISTINCT r.id, r.read_at
      FROM partnerkonnect_documents d
      JOIN latest ON d.last_seen_reading_id = latest.id
      JOIN partnerkonnect_readings r ON r.id = d.first_seen_reading_id
     WHERE d.invoice_amount < 0
  ), wanted AS (
    SELECT id FROM firsts
    UNION
    SELECT b.id FROM firsts f CROSS JOIN LATERAL (
      SELECT p.id FROM partnerkonnect_readings p
       WHERE p.outcome = 'read' AND p.document_count > 0 AND p.read_at < f.read_at
       ORDER BY p.read_at DESC, p.id DESC LIMIT 1
    ) b
  )
  SELECT r.id,
         (SELECT COALESCE(jsonb_agg(jsonb_build_object(
                   'kind', e->'kind', 'document_no', e->'document_no', 'assignment_no', e->'assignment_no',
                   'reference_no', e->'reference_no', 'invoice_amount', e->'invoice_amount',
                   'amount_paid', e->'amount_paid', 'offsetting_amount', e->'offsetting_amount',
                   'open_amount', e->'open_amount', 'locked', e->'locked')), '[]'::jsonb)
            FROM jsonb_array_elements(r.rows) e
           WHERE e->>'kind' = 'document') AS rows
    FROM partnerkonnect_readings r JOIN wanted w ON w.id = r.id`;

/** Every kept PartnerKonnect document, offsetting record and successful reading. */
async function loadPartnerKonnectKept(runner) {
  const [{ rows: documents }, { rows: offsetting }, { rows: readings }, { rows: readingRows }] = await Promise.all([
    runner.query(
      `SELECT document_no, to_char(doc_date, 'YYYY-MM-DD') AS doc_date, reference_no, assignment_no,
              delivery_no, to_char(due_date, 'YYYY-MM-DD') AS due_date, invoice_amount::text AS invoice_amount,
              amount_paid::text AS amount_paid, offsetting_amount::text AS offsetting_amount,
              open_amount::text AS open_amount, checkbox_locked, first_seen_at, first_seen_reading_id,
              last_seen_reading_id, last_seen_at
         FROM partnerkonnect_documents`
    ),
    runner.query('SELECT adjustment_no, clearing_document_no, ara_remarks FROM partnerkonnect_offsetting_records'),
    runner.query(
      `SELECT id, read_at, outcome, document_count, offsetting_outcome,
              to_char(statement_as_of, 'YYYY-MM-DD') AS statement_as_of
         FROM partnerkonnect_readings WHERE outcome = 'read'`
    ),
    runner.query(PAYMENT_READING_ROWS),
  ]);
  return { documents, offsetting, readings, readingRows };
}

/**
 * The check as of now, and the SIVs it was worked out from.
 * @returns {Promise<{ check: object, sivs: object[] }>}
 */
async function loadPartnerKonnectCheck(runner, { now = new Date() } = {}) {
  const [sivs, kept] = await Promise.all([listSivs(runner), loadPartnerKonnectKept(runner)]);
  const check = comparePartnerKonnect({ sivs, ...kept, today: manilaDay(now) });
  return { check, sivs };
}

module.exports = { listSivs, loadPartnerKonnectCheck, loadPartnerKonnectKept };
