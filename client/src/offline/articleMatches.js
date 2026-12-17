import { api } from '../api/client.js';
import {
  loadWithCache, readBackOfficeCache, ARTICLE_MATCHES_CACHE, ARTICLE_SUGGESTIONS_CACHE,
} from './backOfficeCache.js';
import { listRecords } from './outbox.js';
import { articleKey } from '../utils/sivTotals.js';
import { WEBSITE } from '../config/website.js';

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
//
// Every lookup goes by articleKey: trimmed, no spaces, upper-cased, leading zeros
// dropped, so " 00107 001" finds the pair of "107001" and is never asked about.
//
// Suggested pairs (migration 069) are kept apart, in their own map: never used as a
// pair, only offered first, as one tap, when the article is asked about.

function matchesFromQueued(records) {
  const out = new Map();
  for (const r of records) {
    if (r.entity_type !== 'delivery') continue;
    for (const it of r.payload?.items || []) {
      const key = articleKey(it.article_no);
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
 *   Never throws on a tablet: with no connection and nothing held it is simply empty, and
 *   every article is asked about. On the website (ADR 0027) nothing is held, and a read
 *   that fails throws: an empty list there would ask about every article as if none had
 *   ever been matched.
 */
export async function loadArticleMatches({ website = WEBSITE } = {}) {
  let rows = [];
  try {
    const { data } = await loadWithCache(ARTICLE_MATCHES_CACHE, () => api.get('/incoming/article-matches'), { website });
    rows = Array.isArray(data) ? data : [];
  } catch (err) {
    if (website) throw err;
    const held = await readBackOfficeCache(ARTICLE_MATCHES_CACHE).catch(() => null);
    rows = Array.isArray(held?.value) ? held.value : [];
  }
  const map = new Map(rows.map((r) => [articleKey(r.article_no) || r.article_key, r]));
  const queued = matchesFromQueued(await listRecords().catch(() => []));
  for (const [key, m] of queued) {
    if (!map.has(key) || m.match_source === 'changed') map.set(key, m);
  }
  return map;
}

/** The remembered match for an article number, or null. */
export function matchFor(matches, articleNo) {
  const key = articleKey(articleNo);
  return key && matches ? matches.get(key) || null : null;
}

/**
 * The suggested pairs (migration 069), read like the matches: live when there is a line,
 * else the copy this device read last. An article this device already answered for, in
 * an SIV still waiting to sync, is left out: it is no longer a question.
 *
 * @returns {Promise<Map<string, object>>} article_key → suggestion row
 *   ({ article_no, description, product_id, note, product_name?, sku? }). Never throws:
 *   with nothing held (or a server that does not know suggestions yet) it is empty.
 */
export async function loadArticleSuggestions({ website = WEBSITE } = {}) {
  let rows = [];
  try {
    const { data } = await loadWithCache(ARTICLE_SUGGESTIONS_CACHE, () => api.get('/incoming/article-suggestions'), { website });
    rows = Array.isArray(data) ? data : [];
  } catch {
    // Only offers: on the website, none when they could not be read.
    const held = await readBackOfficeCache(ARTICLE_SUGGESTIONS_CACHE, { website }).catch(() => null);
    rows = Array.isArray(held?.value) ? held.value : [];
  }
  const answered = matchesFromQueued(await listRecords().catch(() => []));
  const map = new Map();
  for (const r of rows) {
    const key = articleKey(r.article_no) || r.article_key;
    if (key && !answered.has(key)) map.set(key, r);
  }
  return map;
}

/** The suggested pair for an article number, or null. Never a pair: only an offer. */
export function suggestionFor(suggestions, articleNo) {
  return matchFor(suggestions, articleNo);
}

/**
 * Change what an article number means, on the server, for every later SIV. Needs a
 * connection; on the SIV form itself a change also rides the line (match_source
 * 'changed') and syncs with it.
 */
export async function changeArticleMatch(articleNo, productId, description = null) {
  return api.put(`/incoming/article-matches/${encodeURIComponent(String(articleNo).replace(/\s+/g, ''))}`, {
    product_id: Number(productId), description,
  });
}
