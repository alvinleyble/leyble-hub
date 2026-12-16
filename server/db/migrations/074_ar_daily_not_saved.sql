-- 074 — The daily AR reading: a statement read but not saved is its own result.
--
-- After a clear sign-in, the server saves what it read the way a phone's reading is
-- saved (lib/arDaily/job.js). A database error in that save (a deadlock, a timeout, a
-- dropped connection) used to leave the attempt unfinished at its 'sign-in' step, and
-- an hour later the cut-off took it for an AR that never answered the sign-in and
-- stopped the daily reading until someone typed the login again — though the AR had
-- answered. Such an attempt now finishes as `not_saved`, which never stops the job; and
-- an attempt cut off after its clear sign-in (its step moved on to 'reading' before the
-- save) is settled as `not_saved` too, never as no answer.
--
-- Additive (ADR 0014): an older server never writes it. Guarded like 061's own CHECK.

ALTER TABLE ar_daily_attempts DROP CONSTRAINT IF EXISTS ar_daily_attempts_result;
ALTER TABLE ar_daily_attempts ADD CONSTRAINT ar_daily_attempts_result
  CHECK (result IS NULL OR result IN ('read', 'no_connection', 'refused', 'unclear', 'page', 'did_not_run',
                                      'login_unreadable', 'not_saved'));
