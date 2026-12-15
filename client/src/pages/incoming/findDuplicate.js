import { paperNumberKey } from '../../utils/sivTotals.js';
import { fmtDay } from './TruckloadDialogs.jsx';

/**
 * The live SIV already holding a Delivery No, as far as this device can see, among these
 * truckloads (the Incoming list merged with the papers waiting to sync). The server is
 * the final word.
 * @returns {(exceptId) => (deliveryNoKey) => object|null}
 */
export function makeFindDuplicate(all) {
  return (exceptId) => (key) => {
    if (!key) return null;
    for (const t of all) {
      if (t.status === 'voided') continue;
      const hit = (t.sivs || []).find((s) => String(s.id) !== String(exceptId)
        && (s.delivery_no_key || paperNumberKey(s.delivery_no)) === key);
      // When it was entered and which truck it is on, for the paper left out because of it.
      if (hit) {
        return {
          ...hit,
          _entered: hit.created_at ? fmtDay(hit.created_at) : null,
          _where: hit._unsynced || t._local ? 'waiting to sync on this device' : `on the truck of ${fmtDay(t.received_at)}`,
        };
      }
    }
    return null;
  };
}
