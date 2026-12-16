// The supplier articles the store already knows, for the second reader's instruction
// (instructions.js): every remembered pair (supplier_article_matches, migration 053) and
// every article ever entered on an SIV line, each once, with the description the
// supplier prints. A pair's description wins over a line's; among lines, the latest.
//
// Only real-looking article numbers are sent (6 digits starting with 1, after the
// leading zeros a typed number may carry): a list of what the paper never prints would
// teach the reader the wrong shape. Capped at MAX_ARTICLES, the most recently seen
// first, so the instruction stays a sensible size however long the store runs.

const MAX_ARTICLES = 300;
const ARTICLE = /^1\d{5}$/;

/**
 * @param {{ query: Function }} db
 * @returns {Promise<Array<{ article_no: string, description: string|null }>>}
 */
async function knownArticles(db) {
  const { rows } = await db.query(
    `WITH seen AS (
       SELECT LTRIM(REGEXP_REPLACE(m.article_no, '\\s+', '', 'g'), '0') AS article_no, m.description, m.updated_at AS seen_at, 1 AS rank
         FROM supplier_article_matches m
       UNION ALL
       SELECT LTRIM(REGEXP_REPLACE(i.article_no, '\\s+', '', 'g'), '0'), i.description, d.received_at, 2
         FROM supplier_delivery_items i
         JOIN supplier_deliveries d ON d.id = i.delivery_id
        WHERE NULLIF(BTRIM(i.article_no), '') IS NOT NULL
     ),
     best AS (
       SELECT DISTINCT ON (article_no) article_no,
              NULLIF(BTRIM(description), '') AS description, seen_at
         FROM seen
        WHERE article_no ~ '^1[0-9]{5}$'
        ORDER BY article_no, rank, (NULLIF(BTRIM(description), '') IS NULL), seen_at DESC NULLS LAST
     )
     SELECT article_no, description
       FROM best
      ORDER BY seen_at DESC NULLS LAST, article_no
      LIMIT $1`, [MAX_ARTICLES]
  );
  return rows.filter((r) => ARTICLE.test(r.article_no))
    .map((r) => ({ article_no: r.article_no, description: r.description || null }));
}

const MAX_SIZES = 50;

/**
 * The sizes of empties the store remembers (supplier_empty_sizes, migration 055), names
 * only, for the RETURNS box in the SIV instruction (instructions.js sizeList).
 * @param {{ query: Function }} db
 * @returns {Promise<string[]>}
 */
async function knownEmptySizes(db) {
  const { rows } = await db.query(
    'SELECT name FROM supplier_empty_sizes ORDER BY updated_at DESC, name_key LIMIT $1', [MAX_SIZES]
  );
  return rows.map((r) => String(r.name || '').trim()).filter(Boolean);
}

module.exports = { knownArticles, knownEmptySizes, MAX_ARTICLES, MAX_SIZES };
