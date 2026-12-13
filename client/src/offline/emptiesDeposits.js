import { api } from '../api/client.js';
import { loadWithCache, readBackOfficeCache, EMPTIES_DEPOSITS_CACHE } from './backOfficeCache.js';
import { listRecords } from './outbox.js';
import { emptiesCodeKey } from '../pages/incoming/sivForm.js';

// The deposit of each code in an SIV's printed EMPTIES block ("304" → ₱124.00),
// remembered on the server (migration 066) the first time an SIV is saved with that code
// and a deposit, and offered on every device after that — the way the sizes of empties
// that go back are (emptySizes.js). This device holds the last list it read and layers
// on top the deposits in SIVs still waiting in its outbox, so a deposit learned blind is
// offered on the next SIV. Nothing is seeded.

function depositsFromQueued(records) {
  const out = new Map();
  for (const r of records) {
    if (r.entity_type !== 'delivery') continue;
    for (const e of r.payload?.empties || []) {
      const key = emptiesCodeKey(e.code);
      if (!key || e.deposit_per_case === null || e.deposit_per_case === undefined || e.deposit_per_case === '') continue;
      const strong = e.deposit_source === 'paper' || e.deposit_source === 'changed';
      if (out.has(key) && !strong) continue;
      out.set(key, {
        code_key: key, code: String(e.code).trim(), deposit_per_case: e.deposit_per_case,
        deposit_source: e.deposit_source || null, _local: true,
      });
    }
  }
  return out;
}

/**
 * @returns {Promise<Map<string, {code_key, code, deposit_per_case}>>} code key → deposit.
 *   Never throws: with no connection and nothing held it is empty, and the deposit is typed.
 */
export async function loadEmptiesDeposits() {
  let rows = [];
  try {
    const { data } = await loadWithCache(EMPTIES_DEPOSITS_CACHE, () => api.get('/incoming/empties-deposits'));
    rows = Array.isArray(data) ? data : [];
  } catch {
    const held = await readBackOfficeCache(EMPTIES_DEPOSITS_CACHE).catch(() => null);
    rows = Array.isArray(held?.value) ? held.value : [];
  }
  const map = new Map(rows.map((r) => [r.code_key || emptiesCodeKey(r.code), r]));
  for (const [key, d] of depositsFromQueued(await listRecords().catch(() => []))) {
    const strong = d.deposit_source === 'paper' || d.deposit_source === 'changed';
    if (!map.has(key) || strong) map.set(key, d);
  }
  return map;
}
