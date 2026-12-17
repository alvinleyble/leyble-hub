import { api } from '../api/client.js';
import {
  loadWithCache, readBackOfficeCache, writeBackOfficeCache,
  ARTICLE_PRICES_CACHE, ARTICLE_MATCHES_CACHE, PRODUCT_PRICE_HISTORY_CACHE,
} from './backOfficeCache.js';
import { listRecords } from './outbox.js';
import { articleKey } from '../utils/sivTotals.js';
import { WEBSITE } from '../config/website.js';

// Reading Coca-Cola's price history (see utils/priceHistory.js for what it means).
//
// The two views follow the back-office rule for reading without a connection (ADR 0015
// §9, backOfficeCache.js): live first, then the copy this device last read, shown behind
// the banner that names its age. Pairing changes need a connection, like every other
// change to a record all devices share.
//
// The up or down mark beside an SIV item is stricter: a stale copy could hold a "last
// time" that is no longer the last, so the mark is shown only from a live read, and
// never for an article in an SIV this device has not synced yet (the server does not
// know that one, so it is not known here which price came last). Entering an SIV never
// waits for any of it.

// Product Price histories held for reading blind: the most recently opened.
const HELD_PRODUCTS = 40;

/** GET /incoming/articles, held for reading offline (on the website, ADR 0027: never held). */
export async function loadArticlePrices({ website = WEBSITE } = {}) {
  const res = await loadWithCache(ARTICLE_PRICES_CACHE, () => api.get('/incoming/articles'), { website });
  const data = res.data && typeof res.data === 'object' ? res.data : {};
  // Keep the article-match copy the SIV form reads in step with what was just read.
  if (!res.fromCache && Array.isArray(data.matches)) {
    await writeBackOfficeCache(ARTICLE_MATCHES_CACHE, data.matches, { website }).catch(() => {});
  }
  return { data: { items: data.items || [], matches: data.matches || [] }, fromCache: res.fromCache, cachedAt: res.cachedAt };
}

/**
 * One product's price history, live or as this device last read it. On the website
 * (ADR 0027) only live: nothing is kept, and a read that fails throws.
 */
export async function loadProductPriceHistory(productId, { website = WEBSITE } = {}) {
  const id = String(productId);
  if (website) {
    return { data: await api.get(`/incoming/price-history/products/${encodeURIComponent(id)}`), fromCache: false, cachedAt: null };
  }
  try {
    const data = await api.get(`/incoming/price-history/products/${encodeURIComponent(id)}`);
    try {
      const held = (await readBackOfficeCache(PRODUCT_PRICE_HISTORY_CACHE))?.value || [];
      const rest = held.filter((d) => String(d?.product?.id) !== id);
      await writeBackOfficeCache(PRODUCT_PRICE_HISTORY_CACHE, [data, ...rest].slice(0, HELD_PRODUCTS));
    } catch {
      // Convenience only.
    }
    return { data, fromCache: false, cachedAt: null };
  } catch (err) {
    const held = await readBackOfficeCache(PRODUCT_PRICE_HISTORY_CACHE).catch(() => null);
    const value = (held?.value || []).find((d) => String(d?.product?.id) === id);
    if (!value) throw err;
    return { data: value, fromCache: true, cachedAt: held.cachedAt };
  }
}

/** Articles in SIVs waiting in this device's outbox: their last price is not known here. */
export async function unsyncedArticleKeys() {
  const keys = new Set();
  for (const r of await listRecords().catch(() => [])) {
    if (r.entity_type !== 'delivery') continue;
    for (const it of r.payload?.items || []) {
      const key = articleKey(it.article_no);
      if (key) keys.add(key);
    }
  }
  return keys;
}

// One live read shared by every SIV on screen at once (the photo review holds several).
const LIVE_FOR_MS = 60 * 1000;
let live = null;

/**
 * What the up or down mark compares with: `{ history, unknownKeys }` from a live read,
 * or `{ history: null }` when it could not be read just now. Never throws.
 */
export function loadMarkHistory() {
  if (live && Date.now() - live.at < LIVE_FOR_MS) return live.promise;
  const promise = Promise.all([
    api.get('/incoming/articles').then((d) => ({ items: d?.items || [] })).catch(() => null),
    unsyncedArticleKeys(),
  ]).then(([history, unknownKeys]) => {
    if (!history) live = null;
    return { history, unknownKeys };
  });
  live = { at: Date.now(), promise };
  return promise;
}

/** Test seam, and after a pair or an SIV changes: read again next time. */
export function forgetMarkHistory() {
  live = null;
}

/** Pair an article with one of our products, or change its pair. Needs a connection. */
export async function savePair(articleNo, productId, description = null) {
  const row = await api.put(`/incoming/article-matches/${encodeURIComponent(String(articleNo).trim())}`, {
    product_id: Number(productId), description,
  });
  forgetMarkHistory();
  return row;
}

/** Remove an article's pair. Needs a connection. */
export async function removePair(articleNo) {
  await api.del(`/incoming/article-matches/${encodeURIComponent(String(articleNo).trim())}`);
  forgetMarkHistory();
}
