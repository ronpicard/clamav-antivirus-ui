import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { errorText, requestJson } from "../lib/api";
import { setHome } from "../lib/format";
import { useOncePerLaunch, useStoredFlag } from "../lib/preferences";
import type { AppSettings, Health } from "../lib/types";
import { useFeedback } from "./feedback";

const HEALTH_INTERVAL_MS = 60_000;

export const PAGES = ["overview", "scan", "live", "quarantine", "schedule", "settings"] as const;
export type Page = (typeof PAGES)[number];
export const SETTINGS_SECTIONS = ["general", "engine", "configuration", "network", "help"] as const;
export type SettingsSection = (typeof SETTINGS_SECTIONS)[number];

type Route = { page: Page; section: SettingsSection };

/** `#settings/engine` → { page: "settings", section: "engine" }. */
function readRoute(): Route {
  const [page, section] = location.hash.slice(1).split("/");
  return {
    page: PAGES.find((p) => p === page) ?? "overview",
    section: SETTINGS_SECTIONS.find((s) => s === section) ?? "general",
  };
}

type DefinitionsUpdate = { running: boolean; progress: number; lines: string[] };

type AppState = Route & {
  go: (page: Page, section?: SettingsSection) => void;
  health: Health | null;
  /** Set when the helper can't be reached. */
  offline: string | null;
  refresh: () => Promise<void>;
  settings: AppSettings | null;
  saveSettings: (change: Partial<AppSettings>) => Promise<void>;
  definitions: DefinitionsUpdate;
  updateDefinitions: () => void;
  /** Turns real-time protection, the firewall or the daemon on or off. Never throws. */
  switchProtection: (what: "realtime" | "firewall" | "daemon", on: boolean) => Promise<void>;
  switching: string | null;
  autoStart: Record<"realtime" | "daemon" | "schedules", [boolean, (on: boolean) => void]>;
};

const AppContext = createContext<AppState>(null!);
export const useApp = () => useContext(AppContext);

const SWITCHES = {
  realtime: { on: "Real-time protection is on", off: "Real-time protection is off" },
  firewall: { on: "Firewall is on", off: "Firewall is off" },
  daemon: { on: "Background engine started", off: "Background engine stopped" },
};

export function AppProvider({ children }: { children: ReactNode }) {
  const { notify, fail } = useFeedback();
  const [route, setRoute] = useState(readRoute);
  const [health, setHealth] = useState<Health | null>(null);
  const [offline, setOffline] = useState<string | null>(null);
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [definitions, setDefinitions] = useState<DefinitionsUpdate>({ running: false, progress: 0, lines: [] });
  const [switching, setSwitching] = useState<string | null>(null);
  const autoRealtime = useStoredFlag("clamav-autort-realtime", true);
  const autoDaemon = useStoredFlag("clamav-autostart-daemon", false);
  const autoSchedules = useStoredFlag("clamav-autostart-cron", false);

  useEffect(() => {
    const follow = () => setRoute(readRoute());
    addEventListener("hashchange", follow);
    return () => removeEventListener("hashchange", follow);
  }, []);
  const go = useCallback((page: Page, section?: SettingsSection) => {
    location.hash = section ? `${page}/${section}` : page;
  }, []);

  const refresh = useCallback(async () => {
    try {
      const next = await requestJson<Health>("/api/health");
      setHome(next.paths.home);
      setHealth(next);
      setOffline(null);
    } catch (e) {
      setOffline(errorText(e));
    }
  }, []);
  useEffect(() => {
    void refresh();
    requestJson<AppSettings>("/api/settings").then(setSettings, () => {});
    const timer = setInterval(() => document.hidden || void refresh(), HEALTH_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [refresh]);

  const saveSettings = useCallback(
    async (change: Partial<AppSettings>) => {
      try {
        setSettings(await requestJson<AppSettings>("/api/settings", "PUT", change));
        void refresh();
      } catch (e) {
        fail(e);
      }
    },
    [refresh, fail],
  );

  const switchProtection = useCallback<AppState["switchProtection"]>(
    async (what, on) => {
      setSwitching(what);
      try {
        if (what === "realtime") await requestJson(`/api/realtime/${on ? "start" : "stop"}`, "POST", {});
        else if (what === "firewall") await requestJson("/api/actions/firewall", "POST", { action: on ? "on" : "off" });
        else await requestJson("/api/actions/clamd-service", "POST", { action: on ? "start" : "stop" });
        notify(SWITCHES[what][on ? "on" : "off"]);
      } catch (e) {
        fail(e);
      } finally {
        await refresh();
        setSwitching(null);
      }
    },
    [refresh, notify, fail],
  );

  const updating = useRef(false);
  const updateDefinitions = useCallback(() => {
    if (updating.current) return;
    updating.current = true;
    setDefinitions({ running: true, progress: 0, lines: [] });
    const stream = new EventSource("/api/actions/freshclam-stream");
    const finish = () => {
      updating.current = false;
      stream.close();
      setDefinitions((d) => ({ ...d, running: false }));
      void refresh();
    };
    stream.onmessage = (event) => {
      const message = JSON.parse(event.data);
      if (message.type === "progress") setDefinitions((d) => ({ ...d, progress: message.progress }));
      if (message.type === "line") setDefinitions((d) => ({ ...d, lines: [...d.lines, message.text].slice(-200) }));
      if (message.type !== "done") return;
      finish();
      if (message.ok) notify("Virus definitions are up to date");
      else {
        const reason = String(message.stderr || message.stdout || message.error || "").match(/ERROR: (.+)/)?.[1];
        fail(new Error(`Definitions could not be updated. ${reason ?? message.error ?? "See the update log for details."}`), {
          action: { label: "Show the update log", run: () => go("settings", "engine") },
        });
      }
    };
    stream.onerror = () => {
      finish();
      fail(new Error("The definitions update was interrupted. Another update may already be running."));
    };
  }, [refresh, notify, fail, go]);

  const ready = !!health && !offline;
  useOncePerLaunch(autoRealtime[0], ready, async () => {
    if (health?.realtimeMonitor?.running) return;
    await requestJson("/api/realtime/start", "POST", {});
    await refresh();
  });
  useOncePerLaunch(autoDaemon[0], ready, async () => {
    if (health?.clamav.daemonResponding) return;
    await requestJson("/api/actions/clamd-service", "POST", { action: "start" });
    await refresh();
  });
  useOncePerLaunch(autoSchedules[0], ready, () => requestJson("/api/cron/ensure-defaults", "POST", {}));

  const value = useMemo<AppState>(
    () => ({
      ...route,
      go,
      health,
      offline,
      refresh,
      settings,
      saveSettings,
      definitions,
      updateDefinitions,
      switchProtection,
      switching,
      autoStart: { realtime: autoRealtime, daemon: autoDaemon, schedules: autoSchedules },
    }),
    // The setters inside the auto-start pairs are stable, so their values are enough.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [route, go, health, offline, refresh, settings, saveSettings, definitions, updateDefinitions, switchProtection, switching, autoRealtime[0], autoDaemon[0], autoSchedules[0]],
  );
  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}
