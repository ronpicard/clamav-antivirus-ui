import { useEffect, useRef } from "react";
import {
  Activity,
  Archive,
  CalendarClock,
  House,
  ScanSearch,
  Settings,
  type LucideIcon,
} from "lucide-react";
import { protectionProblems } from "./lib/health";
import { Overview } from "./pages/Overview";
import { ScanPage } from "./pages/Scan";
import { LivePage } from "./pages/Live";
import { QuarantinePage } from "./pages/Quarantine";
import { SchedulePage } from "./pages/Schedule";
import { SettingsPage } from "./pages/settings/Settings";
import { AppProvider, PAGES, useApp, type Page } from "./state/app";
import { FeedbackProvider } from "./state/feedback";
import { ScanProvider, useScan } from "./state/scan";
import { ThreatsProvider, useThreats } from "./state/threats";
import { Button, Notice } from "./ui/ui";

const NAV: Record<Page, { label: string; icon: LucideIcon; view: () => JSX.Element }> = {
  overview: { label: "Overview", icon: House, view: Overview },
  scan: { label: "Scan", icon: ScanSearch, view: ScanPage },
  live: { label: "Real-time", icon: Activity, view: LivePage },
  quarantine: { label: "Quarantine", icon: Archive, view: QuarantinePage },
  schedule: { label: "Schedule", icon: CalendarClock, view: SchedulePage },
  settings: { label: "Settings", icon: Settings, view: SettingsPage },
};

function Sidebar() {
  const { page, go, health } = useApp();
  const { scan, running } = useScan();
  const { quarantine } = useThreats();
  const problems = protectionProblems(health);
  const badge: Partial<Record<Page, string>> = {
    scan: running ? (scan?.status === "running" ? `${Math.round(scan.progress)}%` : "…") : undefined,
    quarantine: quarantine?.length ? String(quarantine.length) : undefined,
  };
  const state = !health ? "unknown" : problems.length ? (problems[0].serious ? "danger" : "warn") : "ok";

  return (
    <aside className="sidebar">
      <div className="brand">
        <img src="/clamav-control.svg" alt="" width={30} height={30} />
        <span>ClamAV Control</span>
      </div>
      <nav aria-label="Main">
        {PAGES.map((id) => {
          const { label, icon: Icon } = NAV[id];
          return (
            <button
              key={id}
              type="button"
              title={label}
              aria-current={page === id ? "page" : undefined}
              className={id === "settings" ? "nav-last" : undefined}
              onClick={() => go(id)}
            >
              <Icon size={18} strokeWidth={1.9} aria-hidden />
              <span className="nav-label">{label}</span>
              {badge[id] && <span className="nav-badge">{badge[id]}</span>}
              {id === "overview" && <span className={`nav-dot state-${state}`} aria-hidden />}
            </button>
          );
        })}
      </nav>
    </aside>
  );
}

function Shell() {
  const { page, section, go, offline, refresh } = useApp();
  const main = useRef<HTMLElement>(null);
  const View = NAV[page].view;

  useEffect(() => {
    main.current?.scrollTo(0, 0);
  }, [page, section]);

  useEffect(() => {
    // Cmd/Ctrl + 1…6 switches pages, like tabs elsewhere.
    const onKey = (event: KeyboardEvent) => {
      const target = PAGES[Number(event.key) - 1];
      if (!target || !(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return;
      event.preventDefault();
      go(target);
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [go]);

  return (
    <div className="shell">
      <Sidebar />
      <main ref={main}>
        <div className="page">
          {offline && (
            <Notice tone="danger">
              <span>{offline}</span>
              <Button small onClick={() => void refresh()}>
                Try again
              </Button>
            </Notice>
          )}
          <View />
        </div>
      </main>
    </div>
  );
}

export default function App() {
  return (
    <FeedbackProvider>
      <AppProvider>
        <ScanProvider>
          <ThreatsProvider>
            <Shell />
          </ThreatsProvider>
        </ScanProvider>
      </AppProvider>
    </FeedbackProvider>
  );
}
