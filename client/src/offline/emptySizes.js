import { api } from '../api/client.js';
import { loadWithCache, readBackOfficeCache, EMPTY_SIZES_CACHE } from './backOfficeCache.js';
import { listRecords } from './outbox.js';

// The sizes of empties that go back on the truck, in the family's own words ("Kasalo",
// "8z"), each with a deposit per case (migration 055).
//
// The server remembers each size the first time an SIV carries it, so every device
// offers it after that — the way article matches work (articleMatches.js). This device
// holds the last list it read and layers on top the sizes it used in SIVs still waiting
// in its outbox, so a size asked about blind is not asked again on the next SIV.
// Nothing is seeded: the list starts empty and is filled by the person.

/** The comparison form of a size name: trimmed, single-spaced, lower-cased. */
export function sizeKey(name) {
  return String(name ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
}

function sizesFromQueued(records) {
  const out = new Map();
  for (const r of records) {
    if (r.entity_type !== 'delivery') continue;
    for (const e of r.payload?.returned_empties || []) {
      const key = sizeKey(e.size_name);
      if (!key || e.deposit_per_case === null || e.deposit_per_case === undefined) continue;
      if (out.has(key) && e.size_source !== 'changed') continue;
      out.set(key, {
        name_key: key, name: String(e.size_name).trim(), deposit_per_case: e.deposit_per_case,
        size_source: e.size_source || null, _local: true,
      });
    }
  }
  return out;
}

/**
 * @returns {Promise<Map<string, {name_key, name, deposit_per_case}>>} name_key → size.
 *   Never throws: with no connection and nothing held it is empty, and a size is asked.
 */
export async function loadEmptySizes() {
  let rows = [];
  try {
    const { data } = await loadWithCache(EMPTY_SIZES_CACHE, () => api.get('/incoming/empty-sizes'));
    rows = Array.isArray(data) ? data : [];
  } catch {
    const held = await readBackOfficeCache(EMPTY_SIZES_CACHE).catch(() => null);
    rows = Array.isArray(held?.value) ? held.value : [];
  }
  const map = new Map(rows.map((r) => [r.name_key || sizeKey(r.name), r]));
  for (const [key, s] of sizesFromQueued(await listRecords().catch(() => []))) {
    if (!map.has(key) || s.size_source === 'changed') map.set(key, s);
  }
  return map;
}

/** Sizes in the order they are offered: by name. */
export function sizeList(sizes) {
  return [...(sizes?.values?.() || [])].sort((a, b) => sizeKey(a.name).localeCompare(sizeKey(b.name)));
}
