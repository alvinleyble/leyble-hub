-- 064 — Why a call to the second reader gave no reading.
--
-- second_reader_calls (migration 059) keeps each call's outcome as one of the app's own
-- kinds ('unusable', 'unreachable', …), which says nothing about why. The first real
-- calls on staging all came back 'unusable' with no tokens used: the API had turned the
-- request down, and its reason was thrown away.
--
--   error_detail   JSONB, NULL for a call that read the page (and for every call made
--                  before this migration): the reader API's own answer — HTTP status,
--                  error type, message (cut to 500 characters), request id, error code —
--                  or the stop reason when the model answered but not with a reading.
--                  Never the key, the photo, the reading or any header
--                  (lib/secondReader/claude.js detailOf).
--
-- Additive and correct standing alone (ADR 0014): one nullable column, nothing existing
-- changes, and an older server simply never writes it. Guarded so a re-run is a no-op.

ALTER TABLE second_reader_calls ADD COLUMN IF NOT EXISTS error_detail JSONB;
