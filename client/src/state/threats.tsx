import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { errorText, requestJson } from "../lib/api";
import { baseName } from "../lib/format";
import type { QuarantineItem, RtEvent } from "../lib/types";
import { useApp } from "./app";
import { useFeedback } from "./feedback";
import { useScan } from "./scan";

type Threats = {
  events: RtEvent[];
  counts: { filesScanned: number; threatsFound: number };
  quarantine: QuarantineItem[] | null;
  quarantineError: string | null;
  reloadQuarantine: () => Promise<void>;
};

const ThreatsContext = createContext<Threats>(null!);
export const useThreats = () => useContext(ThreatsContext);

const MAX_EVENTS = 200;

/** Follows real-time events on every page, so a blocked threat is announced wherever the user is. */
export function ThreatsProvider({ children }: { children: ReactNode }) {
  const { health, refresh, go } = useApp();
  const { fail } = useFeedback();
  const { scan } = useScan();
  const [events, setEvents] = useState<RtEvent[]>([]);
  const [counts, setCounts] = useState({ filesScanned: 0, threatsFound: 0 });
  const [quarantine, setQuarantine] = useState<QuarantineItem[] | null>(null);
  const [quarantineError, setQuarantineError] = useState<string | null>(null);

  const reloadQuarantine = useCallback(async () => {
    try {
      setQuarantine((await requestJson<{ items: QuarantineItem[] }>("/api/quarantine")).items);
      setQuarantineError(null);
    } catch (e) {
      setQuarantineError(errorText(e));
    }
  }, []);
  useEffect(() => void reloadQuarantine(), [reloadQuarantine, scan?.quarantinedCount]);

  const latest = useRef({ refresh, go, fail, reloadQuarantine });
  latest.current = { refresh, go, fail, reloadQuarantine };

  // A restart (after changing the watched folders) ends the stream, so follow `startedAt` too.
  const running = health?.realtimeMonitor?.running ?? false;
  const startedAt = health?.realtimeMonitor?.startedAt ?? null;
  useEffect(() => {
    if (!running) return;
    const stream = new EventSource("/api/realtime/stream");
    stream.onmessage = (event) => {
      const message = JSON.parse(event.data);
      if (message.type === "stopped") {
        stream.close();
        void latest.current.refresh();
        return;
      }
      setCounts({ filesScanned: message.filesScanned, threatsFound: message.threatsFound });
      if (message.type === "snapshot") {
        // Also fills the gap after a reconnect.
        requestJson<{ events: RtEvent[] }>("/api/realtime/events").then((r) => setEvents(r.events), () => {});
        return;
      }
      setEvents((current) => [...current, message as RtEvent].slice(-MAX_EVENTS));
      if (message.status !== "threat") return;
      void latest.current.reloadQuarantine();
      latest.current.fail(new Error(`${message.detail} was found in ${baseName(message.file)}`), {
        action: { label: "Review in Quarantine", run: () => latest.current.go("quarantine") },
      });
    };
    return () => stream.close();
  }, [running, startedAt]);

  return (
    <ThreatsContext.Provider value={{ events, counts, quarantine, quarantineError, reloadQuarantine }}>
      {children}
    </ThreatsContext.Provider>
  );
}
