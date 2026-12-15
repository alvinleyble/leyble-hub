import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { useSignedInUser } from '../context/AuthContext';
import { useShowEverything } from '../config/showEverything.js';
import { useSyncGate, isFirstSetup } from '../offline/sync.js';
import { useVersionChecked } from '../components/version/VersionGate';
import { SHOWCASE } from './showcase.js';
import { accountKey, hasSeenShowcase, markShowcaseSeen } from './seen.js';
import WhatsNewModal from './WhatsNewModal';

// The "What's new" showcase (ADR 0025). It lives inside the signed-in shell, below the
// first-time download gate and the must-update screen, so it can never open over the
// sign-in screen, the first-time download or the must-update screen: none of those
// render it.
//
// It opens on its own when all of these hold, and is recorded as seen the moment it does:
//   - someone is signed in;
//   - this device's first-time download has finished (the stored state, not only the
//     live gate, which reads "not pending" for a moment before the first sync starts);
//   - the launch version check has answered;
//   - the showcase's feature is visible on this device ("Show everything" for the first);
//   - this account has not seen this showcase on this device.
// Each of those is looked at again when it changes: app open, sign-in, an account
// switch, and "Show everything" flipped.

const WhatsNewContext = createContext({ available: false, open: () => {} });

/** `{ available, open }` — whether this device can show the showcase now, and a way to. */
export function useWhatsNew() {
  return useContext(WhatsNewContext);
}

export function featureVisible(showcase, { showEverything }) {
  return Boolean(showcase) && Boolean(showcase.isVisible({ showEverything }));
}

export function WhatsNewProvider({ children, showcase = SHOWCASE }) {
  const user = useSignedInUser();
  const account = accountKey(user);
  const { showEverything, ready } = useShowEverything();
  const { blocking } = useSyncGate();
  const versionChecked = useVersionChecked();
  const [shown, setShown] = useState(false);

  const visible = ready && featureVisible(showcase, { showEverything });
  const available = Boolean(account) && visible && !blocking;

  useEffect(() => {
    if (!available || !versionChecked || shown) return undefined;
    let alive = true;
    (async () => {
      if (await isFirstSetup().catch(() => true)) return;
      if (await hasSeenShowcase(user, showcase.id)) return;
      if (!alive) return;
      // Seen the moment it opens: closing it at any slide counts as shown.
      await markShowcaseSeen(user, showcase.id).catch(() => {});
      if (alive) setShown(true);
    })();
    return () => { alive = false; };
    // `user` is read through `account`; a new object for the same account re-checks nothing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [available, versionChecked, account, showcase, shown]);

  const open = useCallback(() => {
    if (available) setShown(true);
  }, [available]);
  const close = useCallback(() => setShown(false), []);

  return (
    <WhatsNewContext.Provider value={{ available, open }}>
      {children}
      {shown && showcase && <WhatsNewModal showcase={showcase} onClose={close} />}
    </WhatsNewContext.Provider>
  );
}
