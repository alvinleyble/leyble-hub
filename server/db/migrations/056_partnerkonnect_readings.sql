-- 056 — What PartnerKonnect showed, read off its pages on the phone.
--
-- PartnerKonnect is Coca-Cola's portal, where the store sees what Coca-Cola bills it.
-- It has no API. The Android app opens the live site, the owners sign in, and the app
-- reads the Statement of Account (and, in the same visit, the Offsetting Summary) off
-- the open page. This is the trial of that: every reading is kept, and every document
-- and offsetting record it showed is kept once, with when it was first and last seen.
-- Comparing those lines with the app's own computation is a later change; nothing here
-- reads the SIVs.
--
--   partnerkonnect_readings            one row per reading: when, who, which device,
--                                      the statement's "as of" date, the rows as read,
--                                      the Offsetting Summary records as read, counts,
--                                      and why a reading failed
--   partnerkonnect_documents           one row per Document No., its latest values and
--                                      the readings it was first and last seen in
--   partnerkonnect_offsetting_records  one row per Adjustment No., the same way
--
-- Never stored: the Payment page's payment entry form, its Payment Amount column, and
-- whether a row's checkbox is ticked. The owners select rows and pay at a bank branch;
-- the app neither reads nor touches that.
--
-- Additive and correct standing alone (ADR 0014): three new tables, nothing existing
-- changes, and no older app version calls the routes that use them. Every statement is
-- guarded so a re-run is a no-op (reference: 040).

-- ── Readings ──────────────────────────────────────────────────────────────────
--
-- `rows` and `offsetting_rows` keep the page's text exactly as shown (dates mm/dd/yy,
-- amounts "12,345.67"), so a reading can always be looked at again as it was read.
-- `request_key` is minted on the phone once per reading: a reading that reached the
-- server but whose answer was lost is sent again with the same key and answered with
-- the stored row, never saved twice.
CREATE TABLE IF NOT EXISTS partnerkonnect_readings (
  id                          SERIAL PRIMARY KEY,
  request_key                 TEXT,
  read_at                     TIMESTAMPTZ NOT NULL,
  received_at                 TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  read_by                     INT REFERENCES users(id),
  device_key                  TEXT,
  outcome                     TEXT NOT NULL,
  failure_reason              TEXT,
  statement_as_of             DATE,
  rows                        JSONB NOT NULL DEFAULT '[]'::jsonb,
  line_count                  INT NOT NULL DEFAULT 0,
  document_count              INT NOT NULL DEFAULT 0,
  offsetting_outcome          TEXT NOT NULL DEFAULT 'not_read',
  offsetting_failure_reason   TEXT,
  offsetting_rows             JSONB NOT NULL DEFAULT '[]'::jsonb,
  offsetting_record_count     INT NOT NULL DEFAULT 0,
  offsetting_total_records    INT
);
ALTER TABLE partnerkonnect_readings DROP CONSTRAINT IF EXISTS partnerkonnect_readings_outcome;
ALTER TABLE partnerkonnect_readings ADD CONSTRAINT partnerkonnect_readings_outcome
  CHECK (outcome IN ('read', 'failed'));
-- 'all': every record PartnerKonnect listed was read. 'first_page': it listed more than
-- one page and only the first was read (the app never presses the pager).
ALTER TABLE partnerkonnect_readings DROP CONSTRAINT IF EXISTS partnerkonnect_readings_offsetting_outcome;
ALTER TABLE partnerkonnect_readings ADD CONSTRAINT partnerkonnect_readings_offsetting_outcome
  CHECK (offsetting_outcome IN ('all', 'first_page', 'not_read', 'failed'));
ALTER TABLE partnerkonnect_readings DROP CONSTRAINT IF EXISTS partnerkonnect_readings_counts;
ALTER TABLE partnerkonnect_readings ADD CONSTRAINT partnerkonnect_readings_counts
  CHECK (line_count >= 0 AND document_count >= 0 AND offsetting_record_count >= 0
         AND (offsetting_total_records IS NULL OR offsetting_total_records >= 0));
CREATE UNIQUE INDEX IF NOT EXISTS partnerkonnect_readings_request_key_uniq
  ON partnerkonnect_readings (request_key) WHERE request_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS partnerkonnect_readings_read_at_idx
  ON partnerkonnect_readings (read_at DESC, id DESC);
ALTER TABLE partnerkonnect_readings ENABLE ROW LEVEL SECURITY;

-- ── Documents, one per Document No. ───────────────────────────────────────────
--
-- The latest values a reading showed, and the readings it was first and last seen in.
-- `delivery_no` is the Assignment No. without its leading zero, set only when the
-- Assignment No. is a delivery number (an SIV's line); a penalty, an incentive or a
-- payment carries a label there instead and has none.
CREATE TABLE IF NOT EXISTS partnerkonnect_documents (
  document_no            TEXT PRIMARY KEY,
  doc_date               DATE,
  reference_no           TEXT,
  assignment_no          TEXT,
  delivery_no            TEXT,
  due_date               DATE,
  invoice_amount         NUMERIC(12,2),
  amount_paid            NUMERIC(12,2),
  offsetting_amount      NUMERIC(12,2),
  open_amount            NUMERIC(12,2),
  first_seen_reading_id  INT NOT NULL REFERENCES partnerkonnect_readings(id),
  first_seen_at          TIMESTAMPTZ NOT NULL,
  last_seen_reading_id   INT NOT NULL REFERENCES partnerkonnect_readings(id),
  last_seen_at           TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS partnerkonnect_documents_delivery_no_idx
  ON partnerkonnect_documents (delivery_no) WHERE delivery_no IS NOT NULL;
ALTER TABLE partnerkonnect_documents ENABLE ROW LEVEL SECURITY;

-- ── Offsetting Summary records, one per Adjustment No. ────────────────────────
--
-- ARA Remarks names the new document an offset left the remainder of a bill under.
CREATE TABLE IF NOT EXISTS partnerkonnect_offsetting_records (
  adjustment_no          TEXT PRIMARY KEY,
  status_date            DATE,
  date_adjusted          DATE,
  status                 TEXT,
  clearing_document_no   TEXT,
  ara_remarks            TEXT,
  first_seen_reading_id  INT NOT NULL REFERENCES partnerkonnect_readings(id),
  first_seen_at          TIMESTAMPTZ NOT NULL,
  last_seen_reading_id   INT NOT NULL REFERENCES partnerkonnect_readings(id),
  last_seen_at           TIMESTAMPTZ NOT NULL
);
ALTER TABLE partnerkonnect_offsetting_records ENABLE ROW LEVEL SECURITY;
