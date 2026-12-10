-- 054 — The truckload is the Incoming entry.
--
-- One truck brings one load manifest (what was loaded) and one or more SIVs (what is
-- billed). Migration 053 stored each SIV on its own and the list grouped them by Load
-- No. This one gives the truck a record of its own:
--
--   supplier_truckloads           the day the truck came, a status, and the number the
--                                 truck is joined by
--   supplier_truckload_keys       a device's own name for a truckload it started blind,
--                                 so the rest of that truckload's papers follow the first
--   supplier_load_manifests       at most one live load manifest per truckload
--   supplier_load_manifest_lines  its product rows: article number, description, cases
--   supplier_deliveries.truckload_id  which truckload an SIV belongs to — stored, not
--                                 worked out from the Load No, so an SIV can be moved
--
-- Additive and guarded: a re-run is a no-op, nothing is deleted, and every value already
-- stored keeps its value. Every existing SIV row is placed in a truckload (rows sharing
-- a Load No together, every other row alone, voided rows included).
--
-- Correct standing alone (ADR 0014): a server still running piece 1's code inserts
-- supplier_deliveries rows without a truckload. The trigger at the bottom places such a
-- row by its Load No, or in a truckload of its own, so the NOT NULL below holds for
-- every writer.

-- ── Truckloads ────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS supplier_truckloads (
  id                  SERIAL PRIMARY KEY,
  -- The day the truck came. Entered once, here; each SIV's own received_at is kept
  -- equal to it by the server (see routes/incoming.js, syncTruckloadDay).
  received_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  -- The number this truck is joined by when papers entered blind meet at sync: the
  -- manifest's Shipment Number, else its SIVs' Load No, compared like 053's keys
  -- (trimmed, upper-cased, leading zeros dropped). Not shown on screen.
  number_key          TEXT,
  -- 'incomplete' = Papers incomplete, 'complete', 'voided'. Codes only; the words on
  -- screen live in client/src/pages/incoming/truckloadStatus.js.
  status              VARCHAR(20) NOT NULL DEFAULT 'incomplete',
  confirmed_at        TIMESTAMPTZ,
  confirmed_by        INT REFERENCES users(id),
  -- What the papers check compared when it was confirmed. A later change that alters
  -- it puts the truckload back to Papers incomplete.
  confirmed_signature TEXT,
  voided_at           TIMESTAMPTZ,
  voided_by           INT REFERENCES users(id),
  created_by          INT REFERENCES users(id),
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE supplier_truckloads DROP CONSTRAINT IF EXISTS supplier_truckloads_status_check;
ALTER TABLE supplier_truckloads ADD CONSTRAINT supplier_truckloads_status_check
  CHECK (status IN ('incomplete', 'complete', 'voided')
         AND ((status = 'voided') = (voided_at IS NOT NULL)));

CREATE INDEX IF NOT EXISTS supplier_truckloads_number_key_idx
  ON supplier_truckloads (number_key) WHERE number_key IS NOT NULL AND voided_at IS NULL;
CREATE INDEX IF NOT EXISTS supplier_truckloads_received_at_idx
  ON supplier_truckloads (received_at DESC, id DESC);
ALTER TABLE supplier_truckloads ENABLE ROW LEVEL SECURITY;

-- A truckload started on a device without a connection has no server id yet. Every
-- paper entered into it carries the device's key for it; the first to arrive creates or
-- joins the truckload and records the key here, and the rest follow it.
CREATE TABLE IF NOT EXISTS supplier_truckload_keys (
  client_key   VARCHAR(64) PRIMARY KEY,
  truckload_id INT NOT NULL REFERENCES supplier_truckloads(id),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS supplier_truckload_keys_truckload_idx
  ON supplier_truckload_keys (truckload_id);
ALTER TABLE supplier_truckload_keys ENABLE ROW LEVEL SECURITY;

-- ── Load manifests ────────────────────────────────────────────────────────────
--
-- Essential fields only: the Shipment Number, the Delivery Date as printed, the product
-- rows, and the printed Total For Delivered Products (a number of cases). Empties,
-- pallets, Sub-Totals, plant, vehicle, weights, pages and the ADJUSTMENTS / RETURNS
-- columns are not stored: nothing uses them. A manifest never moves stock.

CREATE TABLE IF NOT EXISTS supplier_load_manifests (
  id                  SERIAL PRIMARY KEY,
  truckload_id        INT NOT NULL REFERENCES supplier_truckloads(id),
  shipment_no         TEXT NOT NULL,
  delivery_date       DATE,
  printed_total_cases INT,
  -- Removed from its truckload. Kept, so the history can still name it.
  removed_at          TIMESTAMPTZ,
  removed_by          INT REFERENCES users(id),
  request_key         VARCHAR(64),
  created_by          INT REFERENCES users(id),
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_attribute
     WHERE attrelid = 'supplier_load_manifests'::regclass
       AND attname = 'shipment_no_key' AND NOT attisdropped
  ) THEN
    ALTER TABLE supplier_load_manifests
      ADD COLUMN shipment_no_key TEXT GENERATED ALWAYS AS (
        CASE
          WHEN NULLIF(BTRIM(shipment_no), '') IS NULL THEN NULL
          ELSE COALESCE(NULLIF(LTRIM(UPPER(BTRIM(shipment_no)), '0'), ''), '0')
        END
      ) STORED;
  END IF;
END $$;

ALTER TABLE supplier_load_manifests DROP CONSTRAINT IF EXISTS supplier_load_manifests_shipment_no_check;
ALTER TABLE supplier_load_manifests ADD CONSTRAINT supplier_load_manifests_shipment_no_check
  CHECK (BTRIM(shipment_no) <> '');
ALTER TABLE supplier_load_manifests DROP CONSTRAINT IF EXISTS supplier_load_manifests_total_check;
ALTER TABLE supplier_load_manifests ADD CONSTRAINT supplier_load_manifests_total_check
  CHECK (printed_total_cases IS NULL OR printed_total_cases >= 0);

-- At most one live manifest per truckload. A second is refused (409), including one
-- entered blind on another tablet, which waits in Needs attention instead.
CREATE UNIQUE INDEX IF NOT EXISTS supplier_load_manifests_one_per_truckload
  ON supplier_load_manifests (truckload_id) WHERE removed_at IS NULL;
-- The retry key (ADR 0017 #9), same shape as orders and supplier_deliveries.
CREATE UNIQUE INDEX IF NOT EXISTS supplier_load_manifests_request_key_uniq
  ON supplier_load_manifests (request_key) WHERE request_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS supplier_load_manifests_shipment_no_key_idx
  ON supplier_load_manifests (shipment_no_key) WHERE removed_at IS NULL;
ALTER TABLE supplier_load_manifests ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS supplier_load_manifest_lines (
  id          SERIAL PRIMARY KEY,
  manifest_id INT NOT NULL REFERENCES supplier_load_manifests(id) ON DELETE CASCADE,
  article_no  TEXT NOT NULL,
  description TEXT,
  cases       INT NOT NULL,
  position    INT NOT NULL DEFAULT 0
);
ALTER TABLE supplier_load_manifest_lines DROP CONSTRAINT IF EXISTS supplier_load_manifest_lines_cases_check;
ALTER TABLE supplier_load_manifest_lines ADD CONSTRAINT supplier_load_manifest_lines_cases_check
  CHECK (cases > 0 AND BTRIM(article_no) <> '');
CREATE INDEX IF NOT EXISTS supplier_load_manifest_lines_manifest_idx
  ON supplier_load_manifest_lines (manifest_id);
ALTER TABLE supplier_load_manifest_lines ENABLE ROW LEVEL SECURITY;

-- ── Which truckload an SIV belongs to ─────────────────────────────────────────

ALTER TABLE supplier_deliveries ADD COLUMN IF NOT EXISTS truckload_id INT REFERENCES supplier_truckloads(id);
CREATE INDEX IF NOT EXISTS supplier_deliveries_truckload_idx ON supplier_deliveries (truckload_id);

-- History: a truckload keeps its own (who, when, what changed), next to each SIV's.
ALTER TABLE activity_logs DROP CONSTRAINT IF EXISTS activity_logs_entity_type_check;
ALTER TABLE activity_logs ADD CONSTRAINT activity_logs_entity_type_check
  CHECK (entity_type IN ('order', 'customer', 'product', 'personnel', 'ticket', 'station',
                         'delivery', 'truckload'));

-- ── The join rule, in one place ───────────────────────────────────────────────
--
-- The live truckload a paper number belongs to: one whose own number, live manifest's
-- Shipment Number or any live SIV's Load No has that key. The newest wins if several
-- do. Used by the trigger below and by routes/incoming.js alike.
CREATE OR REPLACE FUNCTION supplier_truckload_by_number(k TEXT) RETURNS INT
LANGUAGE sql STABLE AS $$
  SELECT t.id
    FROM supplier_truckloads t
   WHERE k IS NOT NULL
     AND t.voided_at IS NULL
     AND (t.number_key = k
          OR EXISTS (SELECT 1 FROM supplier_load_manifests m
                      WHERE m.truckload_id = t.id AND m.removed_at IS NULL AND m.shipment_no_key = k)
          OR EXISTS (SELECT 1 FROM supplier_deliveries d
                      WHERE d.truckload_id = t.id AND d.voided_at IS NULL AND d.load_no_key = k))
   ORDER BY t.received_at DESC, t.id DESC
   LIMIT 1
$$;

-- ── Every existing SIV into a truckload ───────────────────────────────────────
--
-- Rows sharing a Load No → one truckload, its day the earliest its SIVs say (the day
-- piece 1's list heading showed). Every other row → a truckload of its own with that
-- row's day. A truckload whose every SIV is voided is itself voided, so it does not sit
-- in the list as an empty entry. Nothing on the SIV rows changes except truckload_id.
DO $$
DECLARE
  g RECORD;
  t_id INT;
BEGIN
  FOR g IN
    SELECT load_no_key,
           MIN(received_at)                  AS received_at,
           BOOL_AND(voided_at IS NOT NULL)   AS all_voided,
           MAX(voided_at)                    AS last_voided_at,
           (ARRAY_AGG(created_by ORDER BY id))[1] AS created_by,
           MIN(created_at)                   AS created_at
      FROM supplier_deliveries
     WHERE truckload_id IS NULL AND load_no_key IS NOT NULL
     GROUP BY load_no_key
  LOOP
    INSERT INTO supplier_truckloads (received_at, number_key, status, voided_at, created_by, created_at)
    VALUES (g.received_at, g.load_no_key,
            CASE WHEN g.all_voided THEN 'voided' ELSE 'incomplete' END,
            CASE WHEN g.all_voided THEN g.last_voided_at END,
            g.created_by, g.created_at)
    RETURNING id INTO t_id;
    UPDATE supplier_deliveries SET truckload_id = t_id
     WHERE truckload_id IS NULL AND load_no_key = g.load_no_key;
  END LOOP;

  FOR g IN
    SELECT id, received_at, voided_at, created_by, created_at
      FROM supplier_deliveries
     WHERE truckload_id IS NULL
     ORDER BY id
  LOOP
    INSERT INTO supplier_truckloads (received_at, number_key, status, voided_at, created_by, created_at)
    VALUES (g.received_at, NULL,
            CASE WHEN g.voided_at IS NOT NULL THEN 'voided' ELSE 'incomplete' END,
            g.voided_at, g.created_by, g.created_at)
    RETURNING id INTO t_id;
    UPDATE supplier_deliveries SET truckload_id = t_id WHERE id = g.id;
  END LOOP;
END $$;

-- ── A row inserted without a truckload (piece 1's server, or the pre-SIV body) ──
--
-- Placed by its Load No into the live truckload with that number, or into a truckload
-- of its own. It follows that truckload's day. A Complete truckload that receives one
-- goes back to Papers incomplete, with the reason in its history. The current server
-- sets truckload_id itself and never reaches this.
CREATE OR REPLACE FUNCTION supplier_deliveries_place_in_truckload() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  k TEXT;
  t_id INT;
  t_received TIMESTAMPTZ;
  t_status TEXT;
BEGIN
  IF NEW.truckload_id IS NOT NULL THEN
    RETURN NEW;
  END IF;
  -- The generated load_no_key is not computed yet in a BEFORE trigger; same expression.
  k := CASE
         WHEN NULLIF(BTRIM(NEW.load_no), '') IS NULL THEN NULL
         ELSE COALESCE(NULLIF(LTRIM(UPPER(BTRIM(NEW.load_no)), '0'), ''), '0')
       END;
  IF k IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtext('leyble.truckload'), hashtext(k));
    SELECT id, received_at, status INTO t_id, t_received, t_status
      FROM supplier_truckloads WHERE id = supplier_truckload_by_number(k);
  END IF;
  IF t_id IS NULL THEN
    INSERT INTO supplier_truckloads (received_at, number_key, created_by)
    VALUES (COALESCE(NEW.received_at, NOW()), k, NEW.created_by)
    RETURNING id INTO t_id;
  ELSE
    NEW.received_at := t_received;
    IF t_status = 'complete' THEN
      UPDATE supplier_truckloads
         SET status = 'incomplete', confirmed_at = NULL, confirmed_by = NULL,
             confirmed_signature = NULL, updated_at = NOW()
       WHERE id = t_id;
      INSERT INTO activity_logs (entity_type, entity_id, action, summary, performed_by)
      VALUES ('truckload', t_id, 'papers_changed',
              'SIV ' || COALESCE(NEW.delivery_no, '(no Delivery No)') || ' added',
              NEW.created_by);
    END IF;
  END IF;
  NEW.truckload_id := t_id;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS supplier_deliveries_place_in_truckload ON supplier_deliveries;
CREATE TRIGGER supplier_deliveries_place_in_truckload
  BEFORE INSERT ON supplier_deliveries
  FOR EACH ROW EXECUTE FUNCTION supplier_deliveries_place_in_truckload();

ALTER TABLE supplier_deliveries ALTER COLUMN truckload_id SET NOT NULL;
