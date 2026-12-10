import { api } from '../api/client.js';
import { loadWithCache, readBackOfficeCache, ARTICLE_MATCHES_CACHE } from './backOfficeCache.js';
import { listRecords } from './outbox.js';
import { paperNumberKey } from '../utils/sivTotals.js';

// Article number → our product, for SIV entry (migration 053).
//
// The server remembers each match (supplier_article_matches) so every device applies
// it without asking. This device holds the last list it read (backOfficeCache) and
// layers on top the answers it gave in SIVs still waiting in its outbox — so an article
// matched blind is not asked about again on the next SIV from the same truck.
//
// A blind answer that disagrees with one another device stored first does not win on
// sync: the server keeps the first answer ('asked' never overwrites), and only a
// deliberate change ('changed') re-points a match.

function matchesFromQueued(records) {
  const out = new Map();
  for (const r of records) {
    if (r.entity_type !== 'delivery') continue;
    for (const it of r.payload?.items || []) {
      const key = paperNumberKey(it.article_no);
      if (!key || !it.product_id || !it.match_source) continue;
      if (out.has(key) && it.match_source !== 'changed') continue;
      out.set(key, {
        article_key: key,
        article_no: it.article_no,
        description: it.description || null,
        product_id: Number(it.product_id),
        match_source: it.match_source,
        _local: true,
      });
    }
  }
  return out;
}

/**
 * @returns {Promise<Map<string, object>>} article_key → match row
 *   ({ article_no, description, product_id, product_name?, sku?, unit? }).
 *   Never throws: with no connection and nothing held it is simply empty, and every
 *   article is asked about.
 */
export async function loadArticleMatches() {
  let rows = [];
  try {
    const { data } = await loadWithCache(ARTICLE_MATCHES_CACHE, () => api.get('/incoming/article-matches'));
    rows = Array.isArray(data) ? data : [];
  } catch {
    const held = await readBackOfficeCache(ARTICLE_MATCHES_CACHE).catch(() => null);
    rows = Array.isArray(held?.value) ? held.value : [];
  }
  const map = new Map(rows.map((r) => [r.article_key || paperNumberKey(r.article_no), r]));
  const queued = matchesFromQueued(await listRecords().catch(() => []));
  for (const [key, m] of queued) {
    if (!map.has(key) || m.match_source === 'changed') map.set(key, m);
  }
  return map;
}

/** The remembered match for an article number, or null. */
export function matchFor(matches, articleNo) {
  const key = paperNumberKey(articleNo);
  return key && matches ? matches.get(key) || null : null;
}

/**
 * Change what an article number means, on the server, for every later SIV. Needs a
 * connection; on the SIV form itself a change also rides the line (match_source
 * 'changed') and syncs with it.
 */
export async function changeArticleMatch(articleNo, productId, description = null) {
  return api.put(`/incoming/article-matches/${encodeURIComponent(String(articleNo).trim())}`, {
    product_id: Number(productId), description,
  });
}
