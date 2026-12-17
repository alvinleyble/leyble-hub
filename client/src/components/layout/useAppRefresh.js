import { useState, useCallback, useRef } from 'react';
import { refreshApp } from '../../offline/refresh.js';
import { useToast } from '../ui/Toast.jsx';
import { WEBSITE } from '../../config/website.js';

// Long enough that a refresh answered instantly still reads as "it did something".
const MIN_SPIN_MS = 400;

/**
 * The UI half of a refresh: runs `refreshApp()` and tracks whether it is running, for
 * the spinner at the top of the page. It speaks only when something is wrong — offline,
 * or the refresh itself failed. A normal refresh ends silently, like any other app.
 * The website (ADR 0027 #15) has nothing saved to show: there the screen that reloaded
 * says its own line when its read failed, and this says nothing about the connection.
 */
export function useAppRefresh({ website = WEBSITE } = {}) {
  const [refreshing, setRefreshing] = useState(false);
  const runningRef = useRef(false);
  const { addToast } = useToast();

  const refresh = useCallback(async () => {
    if (runningRef.current) return;
    runningRef.current = true;
    setRefreshing(true);
    const minSpin = new Promise((resolve) => setTimeout(resolve, MIN_SPIN_MS));
    try {
      const { online } = await refreshApp();
      await minSpin;
      if (!online && !website) addToast("You're offline — showing what's saved on this tablet.", 'info');
    } catch {
      await minSpin;
      addToast('Refresh failed. Please try again.', 'error');
    } finally {
      runningRef.current = false;
      setRefreshing(false);
    }
  }, [addToast, website]);

  return { refresh, refreshing };
}
