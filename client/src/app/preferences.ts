import { useCallback, useEffect, useRef, useState } from "react";

/** A boolean preference kept in localStorage. */
export function useStoredFlag(key: string, fallback: boolean): [boolean, (value: boolean) => void] {
  const [value, setValue] = useState(() => {
    try {
      const stored = localStorage.getItem(key);
      return stored === null ? fallback : stored === "1";
    } catch {
      return fallback;
    }
  });
  const store = useCallback(
    (next: boolean) => {
      setValue(next);
      try {
        localStorage.setItem(key, next ? "1" : "0");
      } catch {
        /* storage unavailable: the choice lasts until the app closes */
      }
    },
    [key],
  );
  return [value, store];
}

/**
 * Run `action` once per launch, as soon as `enabled` and `ready` are both true.
 * It never retries: a failed attempt would ask for the administrator password
 * again on every status refresh, and something the user has since turned off
 * would turn itself back on.
 */
export function useOncePerLaunch(enabled: boolean, ready: boolean, action: () => Promise<unknown>) {
  const attempted = useRef(false);
  useEffect(() => {
    if (attempted.current || !enabled || !ready) return;
    attempted.current = true;
    // The status page shows whatever is still off, so there is nothing to add here.
    action().catch(() => {});
  });
}
