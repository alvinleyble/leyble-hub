-- 076 — A reading of the AR started on request: the website's "Read now" (ADR 0021,
-- ADR 0027 #10).
--
-- Until now the server read the AR only by its own clock (`schedule`) and once when a
-- login was saved (`save`). A person at the website's AR tab can now ask for a reading
-- on the spot (lib/arDaily/job.js, readNow). It is the same flow and the same record:
--
--   ar_daily_attempts.started_by     also 'read_now'
--   ar_daily_attempts.requested_by   who asked (NULL for the clock's and a save's)
--
-- Such an attempt never claims its Manila day (claims_day FALSE), so the day's own
-- reading still runs once, by its own rule.
--
-- Additive and correct standing alone (ADR 0014): one nullable column and a wider CHECK.
-- An older server never writes either. Guarded so a re-run is a no-op (reference: 040).

ALTER TABLE ar_daily_attempts ADD COLUMN IF NOT EXISTS requested_by INT REFERENCES users(id);
ALTER TABLE ar_daily_attempts DROP CONSTRAINT IF EXISTS ar_daily_attempts_started_by;
ALTER TABLE ar_daily_attempts ADD CONSTRAINT ar_daily_attempts_started_by
  CHECK (started_by IN ('schedule', 'save', 'read_now'));
