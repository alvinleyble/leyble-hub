// The second reader's spending guard (migration 059, second_reader_calls).
//
// Every call is recorded with the tokens it used and what that cost; once a month's
// calls reach the limit, the server answers "limit reached" without calling the reader.
//
//   SECOND_READER_MONTHLY_LIMIT_USD       default 10
//   SECOND_READER_INPUT_USD_PER_MTOK      price per million input tokens; default: the
//   SECOND_READER_OUTPUT_USD_PER_MTOK     reader adapter's own published price
//
// A month is a calendar month in Manila.

const DEFAULT_LIMIT_USD = 10;

const num = (v, fallback) => {
  const n = Number(v);
  return v !== undefined && v !== null && String(v).trim() !== '' && Number.isFinite(n) && n >= 0 ? n : fallback;
};

function limitUsd(env = process.env) {
  return num(env.SECOND_READER_MONTHLY_LIMIT_USD, DEFAULT_LIMIT_USD);
}

function pricesFor(adapter, env = process.env) {
  return {
    input: num(env.SECOND_READER_INPUT_USD_PER_MTOK, adapter?.prices?.input ?? 0),
    output: num(env.SECOND_READER_OUTPUT_USD_PER_MTOK, adapter?.prices?.output ?? 0),
  };
}

/** US dollars for one call's tokens, rounded to the millionth. */
function costUsd(usage, prices) {
  const i = Number(usage?.input_tokens || 0);
  const o = Number(usage?.output_tokens || 0);
  return Math.round(((i * prices.input) + (o * prices.output))) / 1e6;
}

const MONTH_START = "date_trunc('month', NOW() AT TIME ZONE 'Asia/Manila') AT TIME ZONE 'Asia/Manila'";

/** What this month's calls have cost so far, in US dollars. */
async function spentThisMonth(q) {
  const { rows: [r] } = await q.query(
    `SELECT COALESCE(SUM(cost_usd), 0)::float8 AS spent FROM second_reader_calls WHERE created_at >= ${MONTH_START}`);
  return Number(r.spent);
}

async function limitReached(q, env = process.env) {
  return (await spentThisMonth(q)) >= limitUsd(env);
}

/** Record one call. */
async function recordCall(q, { photoId, reader, model, outcome, usage, cost, reading = null, userId = null }) {
  await q.query(
    `INSERT INTO second_reader_calls
       (photo_id, reader, model, outcome, input_tokens, output_tokens, cost_usd, reading, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [photoId, reader, model || null, outcome, Number(usage?.input_tokens || 0), Number(usage?.output_tokens || 0),
     cost, reading ? JSON.stringify(reading) : null, userId]);
}

module.exports = { DEFAULT_LIMIT_USD, limitUsd, pricesFor, costUsd, spentThisMonth, limitReached, recordCall };
