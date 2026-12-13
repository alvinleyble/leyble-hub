-- 066 — The deposit of each code in an SIV's printed EMPTIES block, remembered.
--
-- The supplier prints its EMPTIES block on every SIV: a code ("304"), DEL, RET, NET, a
-- deposit per case and an amount. NET and the amount are worked out (DEL − RET, and
-- NET × the deposit), so the only figure that has to come from somewhere is the deposit,
-- and a code's deposit hardly ever changes. It is remembered here, by code, the way the
-- sizes of empties that go back are (supplier_empty_sizes, migration 055):
--
--   learned   the first time an SIV is saved with that code and a deposit
--   offered   on every device after that, filling a deposit the reader did not read
--   updated   by a deposit read off the paper (the paper wins), or by a person who
--             corrected it on an SIV; a deposit that was only offered never rewrites it
--
-- Each SIV keeps the deposit it was entered with (supplier_delivery_empties
-- .deposit_per_case, as before), so changing the remembered one never changes an SIV
-- already entered. Keyed by the code trimmed. Nothing is seeded.
--
-- Additive and correct standing alone (ADR 0014): a server running the previous code
-- never reads or writes the table. Guarded so a re-run is a no-op (reference: 040).

CREATE TABLE IF NOT EXISTS supplier_empties_deposits (
  code_key         TEXT PRIMARY KEY,
  code             TEXT NOT NULL,
  description      TEXT,
  deposit_per_case NUMERIC(10,2) NOT NULL,
  created_by       INT REFERENCES users(id),
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_by       INT REFERENCES users(id),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE supplier_empties_deposits DROP CONSTRAINT IF EXISTS supplier_empties_deposits_values;
ALTER TABLE supplier_empties_deposits ADD CONSTRAINT supplier_empties_deposits_values
  CHECK (deposit_per_case >= 0 AND BTRIM(code_key) <> '');
ALTER TABLE supplier_empties_deposits ENABLE ROW LEVEL SECURITY;
