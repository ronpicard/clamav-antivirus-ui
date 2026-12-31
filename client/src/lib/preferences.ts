import { useCallback, useEffect, useRef, useState } from "react";

function readStored(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStored(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* storage unavailable: the choice lasts until the app closes */
  }
}

/** A boolean preference kept in localStorage. */
export function useStoredFlag(key: string, fallback: boolean): [boolean, (value: boolean) => void] {
  const [value, setValue] = useState(() => {
    const stored = readStored(key);
    return stored === null ? fallback : stored === "1";
  });
  const store = useCallback(
    (next: boolean) => {
      setValue(next);
      writeStored(key, next ? "1" : "0");
    },
    [key],
  );
  return [value, store];
}

export type Theme = "system" | "light" | "dark";
const THEME_KEY = "clamav-theme";
const systemIsDark = window.matchMedia("(prefers-color-scheme: dark)");

function storedTheme(): Theme {
  const stored = readStored(THEME_KEY);
  return stored === "light" || stored === "dark" ? stored : "system";
}

let currentTheme = storedTheme();

export function applyTheme() {
  document.documentElement.dataset.theme =
    currentTheme === "system" ? (systemIsDark.matches ? "dark" : "light") : currentTheme;
}

systemIsDark.addEventListener("change", () => applyTheme());

export function useTheme(): [Theme, (theme: Theme) => void] {
  const [theme, setTheme] = useState(currentTheme);
  const store = useCallback((next: Theme) => {
    writeStored(THEME_KEY, next);
    currentTheme = next;
    applyTheme();
    setTheme(next);
  }, []);
  return [theme, store];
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
    // The Overview shows whatever is still off, so there is nothing to add here.
    action().catch(() => {});
  });
}
