-- 069 — Suggested article pairs: a likely product for an article number, not yet confirmed.
--
-- The owner keeps a sheet of article number → product pairs. The ones checked are
-- confirmed pairs (supplier_article_matches, migration 053). The rest were read from a
-- picture of an old list: probably right, never checked. They are kept here, apart, so
-- that the first time one of those articles shows up on a real SIV the question "which of
-- our products is it?" comes with that product ready as one tap — and the tap is what
-- confirms it.
--
-- A suggestion is never used as a pair. It puts no stock anywhere and settles no question
-- by itself. Once a person answers the question for that article (with the suggested
-- product or another), the confirmed pair is written as before and the suggestion is
-- removed (routes/incoming.js `rememberMatches`, routes/priceHistory.js PUT).
--
-- Keyed exactly like supplier_article_matches.article_key: trimmed, upper-cased, leading
-- zeros dropped (paperNumberKey). Loaded by server/scripts/load-article-suggestions.js,
-- which reads the owner's sheet from a path, so no real article number is in the
-- repository. `note` says where the suggestion came from.
--
-- Additive and correct standing alone (ADR 0014): a new table nothing older reads. Every
-- statement is guarded so a re-run is a no-op (reference: 040).

CREATE TABLE IF NOT EXISTS supplier_article_suggestions (
  article_key TEXT PRIMARY KEY,
  article_no  TEXT NOT NULL,
  description TEXT,
  product_id  INT  NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  note        TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE supplier_article_suggestions ENABLE ROW LEVEL SECURITY;
