import { useCallback, useRef } from 'react';

// One list's reads, in the order they were started. The returned function marks a read's
// start and answers its check: is it still the latest read started for that list?
//
// The website asks it before a read that failed changes the screen (ADR 0027 #15). A
// failed read there replaces the rows with its one line, or with a held copy, and
// nothing reads again by itself, so one that fails after a newer read was started says
// nothing.
export default function useLatestRead() {
  const started = useRef(0);
  return useCallback(() => {
    const mine = ++started.current;
    return () => mine === started.current;
  }, []);
}
