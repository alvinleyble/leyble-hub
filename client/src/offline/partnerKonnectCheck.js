import { api } from '../api/client.js';
import { loadWithCache, PK_CHECK_CACHE } from './backOfficeCache.js';
import { WEBSITE } from '../config/website.js';

// The PartnerKonnect check (GET /partnerkonnect/check): what PartnerKonnect asks for each
// SIV against what the app works out it should ask. The server works it out on every
// read and stores nothing; this device holds the last answer it got, like the other
// back-office screens (ADR 0015 §9), so the bar and the full list still show the last
// outcomes, naming their time, without a connection.

/**
 * @returns {Promise<{data:object, fromCache:boolean, cachedAt:string|null}>} throws when
 *   nothing is held; on the website (ADR 0027) nothing is ever held, so a failed read throws
 */
export function loadPartnerKonnectCheck({ website = WEBSITE } = {}) {
  return loadWithCache(PK_CHECK_CACHE, () => api.get('/partnerkonnect/check'), { website });
}
