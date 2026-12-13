// The day the truck came, as the AR tells it (migration 060).
//
// Papers by photo never asks the day: a new truckload starts on its SIVs' printed date
// minus one, a first guess (day_source 'guess'). The AR has the last word on a guessed
// day: when a reading of the AR is saved, each truckload whose day is still a first
// guess takes the Doc. Date the reading gives its SIVs — the date of each SIV's own
// line, the bill the AR counts the due date from — when every one of its SIVs that the
// reading lists carries the same Doc. Date. SIVs that disagree leave the day as it is.
// A day a person set is never replaced, and a day the AR set is not set again.
//
// The truckload remembers its first guess (day_guess) and the AR's date (day_ar), so
// "how often the first guess was right" is counted from what is stored (guessCount).
//
// Set-based: a fixed handful of queries inside the reading's own transaction, whatever
// the number of truckloads (every round trip to the database is ~200ms from the API).

const { paperNumberKey } = require('./sivTotals');
const { ownBillDocDates } = require('./partnerKonnectCheck');

/**
 * What a reading says about each guessed truckload. Pure.
 *
 * @param {object[]} sivs      { truckload_id, delivery_no_key } — the live SIVs of every
 *                             truckload whose day is still a first guess
 * @param {Map<string,string>} docDates  Delivery No. key → the reading's Doc. Date
 * @returns {{ set: {id:number, day:string}[], disagree: {id:number, days:string[]}[] }}
 */
function arDaysFor(sivs, docDates) {
  const byTruck = new Map();
  for (const s of sivs || []) {
    const day = docDates.get(paperNumberKey(s.delivery_no_key));
    if (!day) continue; // not on this reading, or no bill line of its own there
    const id = Number(s.truckload_id);
    if (!byTruck.has(id)) byTruck.set(id, new Set());
    byTruck.get(id).add(day);
  }
  const set = [];
  const disagree = [];
  for (const [id, days] of byTruck) {
    if (days.size === 1) set.push({ id, day: [...days][0] });
    else disagree.push({ id, days: [...days].sort() });
  }
  return { set, disagree };
}

/**
 * Date every guessed truckload the reading answers. Runs on the reading's transaction.
 *
 * @param {object}   client      a transaction client
 * @param {object}   o
 * @param {object[]} o.documents this reading's documents (documentsFrom)
 * @param {number}   o.userId    who made the reading: the history names them (null for the server)
 * @param {boolean}  [o.byServer] the daily reading made it: the history says so in its line
 * @returns {Promise<{ set: object[], disagree: object[] }>}
 */
async function applyArDays(client, { documents, userId, byServer = false }) {
  const none = { set: [], disagree: [] };
  if (!documents?.length) return none;
  const { rows: sivs } = await client.query(
    `SELECT t.id AS truckload_id, d.delivery_no_key
       FROM supplier_truckloads t
       JOIN supplier_deliveries d ON d.truckload_id = t.id AND d.voided_at IS NULL AND d.delivery_no_key IS NOT NULL
      WHERE t.day_source = 'guess' AND t.voided_at IS NULL
      ORDER BY t.id
        FOR UPDATE OF t`
  );
  if (!sivs.length) return none;
  const { rows: offsetting } = await client.query(
    'SELECT clearing_document_no, ara_remarks FROM partnerkonnect_offsetting_records'
  );
  const answer = arDaysFor(sivs, ownBillDocDates({ documents, offsetting }));
  if (!answer.set.length) return answer;

  const ids = answer.set.map((x) => x.id);
  const days = answer.set.map((x) => x.day);
  // A day that changes is logged in the truckload's history and its SIVs follow it;
  // a guess the AR confirms only changes where the day came from.
  const { rows: changed } = await client.query(
    `WITH ar AS (SELECT * FROM unnest($1::int[], $2::date[]) AS a(id, day)),
          before AS (
            SELECT t.id, to_char(t.received_at AT TIME ZONE 'Asia/Manila', 'YYYY-MM-DD') AS was
              FROM supplier_truckloads t JOIN ar ON ar.id = t.id
             WHERE t.day_source = 'guess'
          )
     UPDATE supplier_truckloads t
        SET received_at = CASE WHEN before.was = to_char(ar.day, 'YYYY-MM-DD') THEN t.received_at ELSE ar.day::timestamptz END,
            day_source = 'ar', day_ar = ar.day, updated_at = NOW()
       FROM ar JOIN before ON before.id = ar.id
      WHERE t.id = ar.id
      RETURNING t.id, before.was, to_char(ar.day, 'YYYY-MM-DD') AS day`,
    [ids, days]
  );
  const moved = changed.filter((r) => r.was !== r.day);
  if (moved.length) {
    await client.query(
      `UPDATE supplier_deliveries d SET received_at = t.received_at
         FROM supplier_truckloads t
        WHERE t.id = ANY($1::int[]) AND d.truckload_id = t.id AND d.received_at IS DISTINCT FROM t.received_at`,
      [moved.map((r) => r.id)]
    );
    await client.query(
      `INSERT INTO activity_logs (entity_type, entity_id, action, summary, performed_by)
       SELECT 'truckload', x.id, 'edited', x.summary, $3
         FROM unnest($1::int[], $2::text[]) AS x(id, summary)`,
      [moved.map((r) => r.id),
        moved.map((r) => `Truck came '${r.was}' → '${r.day}' (the AR's Doc. Date${byServer ? ', daily reading' : ''})`),
        userId]
    );
  }
  return answer;
}

/**
 * Of the truckloads whose first guess the AR has answered, how many guesses were right.
 * @returns {Promise<{ right: number, answered: number }>}
 */
async function guessCount(runner) {
  const { rows: [r] } = await runner.query(
    `SELECT COUNT(*) FILTER (WHERE day_guess IS NOT NULL AND day_ar IS NOT NULL)::int AS answered,
            COUNT(*) FILTER (WHERE day_guess IS NOT NULL AND day_guess = day_ar)::int AS right
       FROM supplier_truckloads t
      WHERE t.voided_at IS NULL
        -- A truckload left with no live SIV is no truckload on any screen.
        AND EXISTS (SELECT 1 FROM supplier_deliveries d WHERE d.truckload_id = t.id AND d.voided_at IS NULL)`
  );
  return { right: r.right, answered: r.answered };
}

module.exports = { arDaysFor, applyArDays, guessCount };
