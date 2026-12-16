-- 060 — Where a truckload's day came from.
--
-- Papers by photo never asks the day the truck came: a new truckload starts on its
-- SIVs' printed date minus one (a first guess), and the AR's Doc. Date replaces that
-- guess when a reading of the AR is saved (routes/partnerkonnect.js, lib/truckDays.js).
-- A day a person typed or changed is never replaced.
--
--   day_source  'guess'  the first guess from the printed date; the AR may replace it
--               'ar'     the AR's Doc. Date
--               'person' typed, picked or changed by a person — and every truckload
--                        that existed before this migration
--   day_guess   the first guess, kept after the day is replaced
--   day_ar      the Doc. Date the AR gave, kept after a person changes the day — what
--               "how often the first guess was right" counts against
--
-- Additive and guarded: a re-run is a no-op, and every existing row ends 'person' with
-- no guess. Correct standing alone (ADR 0014): a server that does not know these
-- columns inserts truckloads that take the default, 'person', as it always meant.

ALTER TABLE supplier_truckloads ADD COLUMN IF NOT EXISTS day_source VARCHAR(10);
UPDATE supplier_truckloads SET day_source = 'person' WHERE day_source IS NULL;
ALTER TABLE supplier_truckloads ALTER COLUMN day_source SET DEFAULT 'person';
ALTER TABLE supplier_truckloads ALTER COLUMN day_source SET NOT NULL;
ALTER TABLE supplier_truckloads DROP CONSTRAINT IF EXISTS supplier_truckloads_day_source_check;
ALTER TABLE supplier_truckloads ADD CONSTRAINT supplier_truckloads_day_source_check
  CHECK (day_source IN ('guess', 'ar', 'person'));

ALTER TABLE supplier_truckloads ADD COLUMN IF NOT EXISTS day_guess DATE;
ALTER TABLE supplier_truckloads ADD COLUMN IF NOT EXISTS day_ar DATE;

-- The truckloads a reading of the AR may still date.
CREATE INDEX IF NOT EXISTS supplier_truckloads_day_guess_idx
  ON supplier_truckloads (id) WHERE day_source = 'guess' AND voided_at IS NULL;
