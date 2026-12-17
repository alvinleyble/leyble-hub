import React, { createContext, useContext, useState, useEffect, useCallback } from 'react';
import { Capacitor } from '@capacitor/core';
import { App } from '@capacitor/app';
import { api } from '../../api/client';
import { getAppInfo, isBelowMinVersion } from '../../version/appVersion';
import RequiredUpdateScreen from './RequiredUpdateScreen';
import { WEBSITE } from '../../config/website';

// Whether the launch check below has answered yet (either way). Outside a VersionGate
// (tests, screens mounted alone) there is no check to wait for, so it reads as done.
// The "What's new" popup waits on it, so it never opens in the moment before a
// below-minimum install is replaced by the must-update screen (ADR 0025).
const VersionCheckContext = createContext(true);
export function useVersionChecked() {
  return useContext(VersionCheckContext);
}

/**
 * VersionGate: enforces minimum required version on app launch and foreground resume.
 *
 * If the installed app is below the minimum required version, normal app use is immediately
 * blocked and RequiredUpdateScreen is rendered.
 * If offline or server unreachable, existing offline operation is preserved.
 */
export default function VersionGate({ children, website = WEBSITE }) {
  // ADR 0027 — the website is rebuilt from its branch on every push, so it has no old
  // copies to send to an app store, and the server lets it through by its own rule. It
  // never asks the Android build number question at all.
  if (website) return <VersionCheckContext.Provider value>{children}</VersionCheckContext.Provider>;
  return <AppVersionGate>{children}</AppVersionGate>;
}

function AppVersionGate({ children }) {
  const [blocked, setBlocked] = useState(false);
  const [appId, setAppId] = useState('com.leyble.hub');
  const [checked, setChecked] = useState(false);

  const checkVersion = useCallback(async () => {
    try {
      const info = await getAppInfo();
      if (info?.id) setAppId(info.id);

      const res = await api.get('/version', { retry: false });
      // A confirmed check is authoritative in both directions: block a genuinely
      // below-minimum install, but also clear a previously-latched block once this
      // (now correctly-initialized) install proves it meets the minimum. Without the
      // `else`, a stale/false block from an earlier request (e.g. one issued before
      // native app info finished loading) would never un-latch.
      setBlocked(Boolean(res?.min_version) && isBelowMinVersion(info, res.min_version));
    } catch (err) {
      if (err?.status === 426 || err?.data?.code === 'update_required') {
        setBlocked(true);
      }
      // Preserve existing offline operation on network errors
    } finally {
      setChecked(true);
    }
  }, []);

  useEffect(() => {
    // Check on initial app launch
    checkVersion();

    // Listen for reactive update_required events dispatched by api/client.js on 426 responses
    const handleUpdateRequired = () => {
      setBlocked(true);
    };
    window.addEventListener('leyble:update-required', handleUpdateRequired);

    // Foreground listener for Native Android
    let appStateHandle = null;
    if (Capacitor.isNativePlatform()) {
      App.addListener('appStateChange', (state) => {
        if (state?.isActive) {
          checkVersion();
        }
      }).then((handle) => {
        appStateHandle = handle;
      }).catch(() => {});
    }

    // Foreground listeners for browser / dev
    const handleVisibilityChange = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        checkVersion();
      }
    };
    const handleWindowFocus = () => {
      checkVersion();
    };

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibilityChange);
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('focus', handleWindowFocus);
    }

    return () => {
      window.removeEventListener('leyble:update-required', handleUpdateRequired);
      if (appStateHandle?.remove) {
        appStateHandle.remove();
      }
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibilityChange);
      }
      if (typeof window !== 'undefined') {
        window.removeEventListener('focus', handleWindowFocus);
      }
    };
  }, [checkVersion]);

  if (blocked) {
    return <RequiredUpdateScreen appId={appId} />;
  }

  return <VersionCheckContext.Provider value={checked}>{children}</VersionCheckContext.Provider>;
}
