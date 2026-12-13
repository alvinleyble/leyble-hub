-- 061 — The daily reading: the server reads the AR by itself once each weekday.
--
-- Until now the AR (PartnerKonnect) was read only when a person opened the app's AR
-- screen and signed in; the login lived on that phone only. The daily reading signs in
-- from the server instead, once a day at a moment between 16:00 and 18:00 Manila time,
-- Monday to Friday, reads the statement with the same page reader and signs out
-- (server/src/lib/arDaily/, ADR 0021).
--
--   partnerkonnect_readings.read_by_server  a reading the server made (read_by is NULL)
--   ar_daily_login     the one saved AR login, ENCRYPTED (AES-256-GCM, the key derived
--                      from the server setting AR_LOGIN_SECRET, which is never stored
--                      here). `sealed` is NULL once the login is forgotten (the AR
--                      refused it, or it can no longer be read). `generation` changes on
--                      every save, and a login saved after a removal starts above every
--                      generation an attempt carries, so a reading that started under an
--                      older login never stops or forgets a newer one.
--   ar_daily_attempts  one row per attempt: its Manila day, what started it, the result,
--                      the step it stopped at, and only what lets a changed page be fixed
--                      without the login (HTTP status, the path without its query, the
--                      page title, the NAMES of the form fields seen). Never the login, a
--                      cookie, a query string or any row or figure of the statement.
--                      The partial unique index is the day's claim: at most one row per
--                      Manila day claims it, so a restart or a second server instance never
--                      signs in twice in one day.
--
-- Additive and correct standing alone (ADR 0014): one new column with a default and two
-- new tables; an older server never reads them, and an older app never calls the routes
-- that use them. Every statement is guarded so a re-run is a no-op (reference: 040).

ALTER TABLE partnerkonnect_readings ADD COLUMN IF NOT EXISTS read_by_server BOOLEAN NOT NULL DEFAULT FALSE;

CREATE TABLE IF NOT EXISTS ar_daily_login (
  id           INT PRIMARY KEY DEFAULT 1,
  generation   INT NOT NULL DEFAULT 1,
  sealed       BYTEA,
  saved_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  saved_by     INT REFERENCES users(id),
  stopped_at   TIMESTAMPTZ,
  stop_reason  TEXT
);
ALTER TABLE ar_daily_login DROP CONSTRAINT IF EXISTS ar_daily_login_one_row;
ALTER TABLE ar_daily_login ADD CONSTRAINT ar_daily_login_one_row CHECK (id = 1);
-- refused: the AR refused the login, which was forgotten. unclear: after the login was
-- posted the AR answered with something that cannot be told from a refusal. no_answer:
-- after the login was posted the AR did not answer. unreadable: the login can no longer
-- be read here (AR_LOGIN_SECRET changed), and was forgotten. Each stops the job until
-- the login is typed again.
ALTER TABLE ar_daily_login DROP CONSTRAINT IF EXISTS ar_daily_login_stop_reason;
ALTER TABLE ar_daily_login ADD CONSTRAINT ar_daily_login_stop_reason
  CHECK (stop_reason IS NULL OR stop_reason IN ('refused', 'unclear', 'no_answer', 'unreadable'));
ALTER TABLE ar_daily_login ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS ar_daily_attempts (
  id                SERIAL PRIMARY KEY,
  manila_day        DATE NOT NULL,
  claims_day        BOOLEAN NOT NULL DEFAULT TRUE,
  started_by        TEXT NOT NULL,
  started_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  finished_at       TIMESTAMPTZ,
  login_generation  INT,
  result            TEXT,
  step              TEXT,
  http_status       INT,
  last_path         TEXT,
  page_title        TEXT,
  form_fields       TEXT[],
  signed_out        BOOLEAN,
  reading_id        INT REFERENCES partnerkonnect_readings(id)
);
ALTER TABLE ar_daily_attempts DROP CONSTRAINT IF EXISTS ar_daily_attempts_started_by;
ALTER TABLE ar_daily_attempts ADD CONSTRAINT ar_daily_attempts_started_by
  CHECK (started_by IN ('schedule', 'save'));
-- NULL while the attempt runs; `step` is set to 'sign-in' just before the login is posted.
-- did_not_run: the window passed with no attempt (the server was not running), or an
-- attempt never finished before its sign-in. One that never finished from its sign-in on
-- is no_connection, and stops the job as no_answer.
ALTER TABLE ar_daily_attempts DROP CONSTRAINT IF EXISTS ar_daily_attempts_result;
ALTER TABLE ar_daily_attempts ADD CONSTRAINT ar_daily_attempts_result
  CHECK (result IS NULL OR result IN ('read', 'no_connection', 'refused', 'unclear', 'page', 'did_not_run', 'login_unreadable'));
ALTER TABLE ar_daily_attempts DROP CONSTRAINT IF EXISTS ar_daily_attempts_step;
ALTER TABLE ar_daily_attempts ADD CONSTRAINT ar_daily_attempts_step
  CHECK (step IS NULL OR step IN ('sign-in page', 'sign-in', 'portal home', 'statement', 'reading', 'sign-out'));

CREATE UNIQUE INDEX IF NOT EXISTS ar_daily_attempts_day_claim
  ON ar_daily_attempts (manila_day) WHERE claims_day;
CREATE INDEX IF NOT EXISTS ar_daily_attempts_latest
  ON ar_daily_attempts (started_at DESC, id DESC);
ALTER TABLE ar_daily_attempts ENABLE ROW LEVEL SECURITY;
