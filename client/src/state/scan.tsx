import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { requestJson } from "../lib/api";
import type { ScanHistoryEntry, ScanMode, ScanState } from "../lib/types";
import { useApp } from "./app";
import { useFeedback } from "./feedback";

type ScanStore = {
  /** The running scan, or the last one of this session until dismissed. */
  scan: ScanState | null;
  running: boolean;
  start: (mode: ScanMode, paths?: string[]) => Promise<void>;
  cancel: () => Promise<void>;
  dismiss: () => void;
  history: ScanHistoryEntry[] | null;
  clearHistory: () => Promise<void>;
};

const ScanContext = createContext<ScanStore>(null!);
export const useScan = () => useContext(ScanContext);

const ACTIVE = ["queued", "preparing", "running"];
const MAX_RECONNECTS = 6;
const STARTING: ScanState = {
  status: "queued",
  filesScanned: 0,
  totalFiles: null,
  progress: 0,
  progressExact: false,
  currentFile: "",
  infectedCount: 0,
  quarantinedCount: 0,
  skippedCount: 0,
  threats: [],
  scanLines: [],
};

export function ScanProvider({ children }: { children: ReactNode }) {
  const { fail } = useFeedback();
  const { go } = useApp();
  const [scan, setScan] = useState<ScanState | null>(null);
  const [scanId, setScanId] = useState<string | null>(null);
  const [history, setHistory] = useState<ScanHistoryEntry[] | null>(null);
  const cancelRequested = useRef(false);

  const loadHistory = useCallback(async () => {
    try {
      setHistory((await requestJson<{ items: ScanHistoryEntry[] }>("/api/scan/history")).items);
    } catch {
      setHistory((current) => current ?? []);
    }
  }, []);

  useEffect(() => {
    void loadHistory();
    // Pick up a scan that was already running before this window (re)loaded.
    requestJson<{ scanId: string | null }>("/api/scan/active").then(({ scanId: active }) => {
      if (!active) return;
      setScan(STARTING);
      setScanId(active);
    }, () => {});
  }, [loadHistory]);

  useEffect(() => {
    if (!scanId) return;
    let reconnects = 0;
    const stream = new EventSource(`/api/scan/stream?id=${encodeURIComponent(scanId)}`);
    stream.onmessage = (event) => {
      reconnects = 0;
      const { type, ...state } = JSON.parse(event.data);
      setScan(state);
      if (type !== "done") return;
      stream.close();
      setScanId(null);
      void loadHistory();
    };
    stream.onerror = () => {
      // The browser reconnects by itself after a blip; give up only when that keeps failing.
      if (stream.readyState === EventSource.CONNECTING && ++reconnects <= MAX_RECONNECTS) return;
      stream.close();
      setScanId(null);
      setScan((s) => s && { ...s, status: "error", spawnError: "Lost the connection to the scan. Its result will appear under Past scans." });
      void loadHistory();
    };
    return () => stream.close();
  }, [scanId, loadHistory]);

  const start = useCallback(
    async (mode: ScanMode, paths?: string[]) => {
      go("scan");
      cancelRequested.current = false;
      setScan({ ...STARTING, mode });
      try {
        const reply = await requestJson<{ scanId: string }>("/api/scan/start", "POST", { mode, paths });
        setScanId(reply.scanId);
        if (cancelRequested.current) await requestJson("/api/scan/cancel", "POST", { id: reply.scanId });
      } catch (e) {
        setScan(null);
        fail(e);
      }
    },
    [go, fail],
  );

  const cancel = useCallback(async () => {
    cancelRequested.current = true;
    if (!scanId) return;
    try {
      await requestJson("/api/scan/cancel", "POST", { id: scanId });
    } catch (e) {
      fail(e);
    }
  }, [scanId, fail]);

  const clearHistory = useCallback(async () => {
    try {
      await requestJson("/api/scan/history/clear", "POST", {});
      setHistory([]);
    } catch (e) {
      fail(e);
    }
  }, [fail]);

  return (
    <ScanContext.Provider
      value={{
        scan,
        running: !!scan && ACTIVE.includes(scan.status),
        start,
        cancel,
        dismiss: () => setScan(null),
        history,
        clearHistory,
      }}
    >
      {children}
    </ScanContext.Provider>
  );
}
