import { useCallback, useEffect, useState } from "react";
import { AppNavigation, NAV_ITEMS, type TabId } from "./app/navigation";
import { errorText, requestJson } from "./app/api";
import { useOncePerLaunch, useStoredFlag } from "./app/preferences";
import { EMPTY_SCAN_SESSION, type Health, type ScanSessionState } from "./app/types";
import { protectionProblems } from "./app/health";
import { Dashboard } from "./app/panels/Dashboard";
import { ScanPanel } from "./app/panels/ScanPanel";
import { RealtimePanel } from "./app/panels/RealtimePanel";
import { QuarantinePanel } from "./app/panels/QuarantinePanel";
import { AutoInstallPanel } from "./app/panels/AutoInstallPanel";
import { CronPanel } from "./app/panels/CronPanel";
import { ConfigPanel } from "./app/panels/ConfigPanel";
import { DnsPanel } from "./app/panels/DnsPanel";
import { SettingsPanel } from "./app/panels/SettingsPanel";
import { InstructionsPanel } from "./app/panels/InstructionsPanel";

export default function App() {
  const [tab, setTab] = useState<TabId>("home");
  const [health, setHealth] = useState<Health | null>(null);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const [scanSession, setScanSession] = useState<ScanSessionState>(EMPTY_SCAN_SESSION);
  const [autoStartRealtime, setAutoStartRealtime] = useStoredFlag("clamav-autort-realtime", true);
  const [autoStartDaemon, setAutoStartDaemon] = useStoredFlag("clamav-autostart-daemon", false);
  const [autoEnsureCronDefaults, setAutoEnsureCronDefaults] = useStoredFlag("clamav-autostart-cron", false);

  const refresh = useCallback(async (silent?: boolean) => {
    if (!silent) setLoading(true);
    setErr(null);
    try {
      setHealth(await requestJson<Health>("/api/health"));
    } catch (e) {
      setErr(errorText(e));
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const ready = !!health && !err;
  useOncePerLaunch(autoStartRealtime, ready, async () => {
    if (health?.realtimeMonitor?.running) return;
    await requestJson("/api/realtime/start", "POST", {});
    await refresh(true);
  });
  useOncePerLaunch(autoStartDaemon, ready, async () => {
    if (health?.clamav.daemonResponding) return;
    await requestJson("/api/actions/clamd-service", "POST", { action: "start" });
    await refresh(true);
  });
  useOncePerLaunch(autoEnsureCronDefaults, ready, () => requestJson("/api/cron/ensure-defaults", "POST", {}));

  const activeTab = NAV_ITEMS.find((item) => item.id === tab) ?? NAV_ITEMS[0];
  const problems = protectionProblems(health);
  const protectionReady = !!health && problems.length === 0;

  return (
    <div className="app-shell">
      <AppNavigation
        activeTab={tab}
        protectionReady={protectionReady}
        statusDetail={err ? "Can't reach the local service" : problems[0]?.short ?? null}
        loading={loading}
        onSelect={setTab}
      />
      <main className="app-main">
        {tab !== "home" && (
          <header className="page-header">
            <div>
              <div className="page-eyebrow">{activeTab.group}</div>
              <h1>{activeTab.label}</h1>
              <p>{activeTab.title}</p>
            </div>
          </header>
        )}

        {err && (
          <div className="card card-error" role="alert">
            <h2 className="card-error-title">Cannot reach the app</h2>
            <p className="card-error-detail">{err}</p>
            <button type="button" className="btn btn-primary card-error-retry" onClick={() => void refresh()}>
              Try again
            </button>
          </div>
        )}

        <div
          className={`panel-wrap panel-wrap-flex ${tab === "scan" ? "scan-panel-hidden" : ""}`}
          key={tab === "scan" ? "scan-persistent" : tab}
        >
          {tab === "home" && (
            <Dashboard health={health} loading={loading} onRefresh={refresh} onNavigate={setTab} />
          )}
          {tab === "realtime" && <RealtimePanel health={health} onRefresh={refresh} />}
          {tab === "auto-install" && <AutoInstallPanel health={health} onRefreshAll={refresh} />}
          {tab === "quarantine" && <QuarantinePanel />}
          {tab === "cron" && <CronPanel />}
          {tab === "config" && <ConfigPanel />}
          {tab === "dns" && <DnsPanel health={health} onRefresh={refresh} />}
          {tab === "settings" && (
            <SettingsPanel
              health={health}
              loading={loading}
              connectionErr={err}
              autoStartRealtime={autoStartRealtime}
              onAutoStartRealtimeChange={setAutoStartRealtime}
              autoStartDaemon={autoStartDaemon}
              onAutoStartDaemonChange={setAutoStartDaemon}
              autoEnsureCronDefaults={autoEnsureCronDefaults}
              onAutoEnsureCronDefaultsChange={setAutoEnsureCronDefaults}
              onRefresh={refresh}
            />
          )}
          {tab === "instructions" && <InstructionsPanel />}
        </div>
        <div className={`panel-wrap panel-wrap-flex ${tab === "scan" ? "" : "scan-panel-hidden"}`}>
          <ScanPanel health={health} session={scanSession} setSession={setScanSession} />
        </div>
      </main>
    </div>
  );
}
