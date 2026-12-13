// The body POST /partnerkonnect/readings takes, built from what the server read: the
// shape of buildReading in client/src/offline/partnerKonnectReadings.js, for the server
// (no device, and its own fresh key). client/test/ar-daily-reading.test.mjs fails the
// moment the two build different bodies from the same reading.

const crypto = require('node:crypto');

function readingBody({ statement, offsetting = null, readAt, requestKey = crypto.randomUUID() }) {
  const reading = {
    request_key: requestKey,
    read_at: readAt.toISOString(),
    device_key: null,
  };
  if (statement?.ok) {
    reading.outcome = 'read';
    reading.statement_as_of = statement.asOf;
    reading.total_records = statement.totalRecords ?? null;
    reading.rows = statement.rows;
  } else {
    reading.outcome = 'failed';
    reading.failure_reason = statement?.reason || "Couldn't read the statement";
    reading.rows = [];
  }
  reading.offsetting = offsetting
    ? {
      outcome: offsetting.outcome,
      total_records: offsetting.total_records ?? null,
      failure_reason: offsetting.failure_reason || null,
      records: offsetting.outcome === 'failed' ? [] : offsetting.records,
    }
    : { outcome: 'not_read', records: [] };
  return reading;
}

module.exports = { readingBody };
