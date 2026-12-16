import { useEffect, useState } from 'react';
import { loadMarkHistory } from '../../offline/priceHistory.js';

/**
 * What an SIV item's "up or down since last time" mark compares with:
 * `{ history, unknownKeys }`, or null until (and unless) it is read. Read in the
 * background: the form never waits for it, and with no connection it stays null and no
 * mark is shown.
 */
export default function useMarkHistory() {
  const [value, setValue] = useState(null);
  useEffect(() => {
    let live = true;
    loadMarkHistory().then((v) => { if (live && v?.history) setValue(v); }).catch(() => {});
    return () => { live = false; };
  }, []);
  return value;
}
