import { Archive, CalendarClock, Database, FileSearch, Flame, Activity, type LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { daysAgo, formatAge, formatWhen, plural, startOfDay } from "../lib/format";
import { isInstalled, protectionProblems, STALE_DEFINITIONS_DAYS, type Problem } from "../lib/health";
import { fromCron, nextRun } from "../lib/schedule";
import type { ScanHistoryEntry } from "../lib/types";
import { useApp } from "../state/app";
import { useScan } from "../state/scan";
import { useSchedules } from "../state/schedules";
import { useThreats } from "../state/threats";
import { Button, Card, Row, Section, Spinner, Switch } from "../ui/ui";

function StatusBand() {
  const { health, offline, go, updateDefinitions, definitions, switchProtection, switching } = useApp();
  const { start, running, scan } = useScan();
  if (!health) {
    return (
      <div className="band band-unknown">
        <h1>{offline ? "Status unknown" : "Checking this computer…"}</h1>
      </div>
    );
  }
  const problems = protectionProblems(health);
  const [first, ...others] = problems;
  const fixes: Record<Problem["id"], ReactNode> = {
    install: <Button onClick={() => go("settings", "engine")}>Set up ClamAV</Button>,
    definitions: <Button busy={definitions.running} onClick={updateDefinitions}>Download definitions</Button>,
    stale: <Button busy={definitions.running} onClick={updateDefinitions}>Update definitions</Button>,
    realtime: <Button busy={switching === "realtime"} onClick={() => void switchProtection("realtime", true)}>Turn on</Button>,
    firewall: <Button busy={switching === "firewall"} onClick={() => void switchProtection("firewall", true)}>Turn on firewall</Button>,
  };
  const canScan = isInstalled(health) && health.clamav.definitionsInstalled !== false;
  const watched = health.realtimeMonitor?.watchedDirs.length ?? 0;

  return (
    <div className={`band band-${!first ? "ok" : first.serious ? "danger" : "warn"}`}>
      <h1>{first ? first.title : "This computer is protected"}</h1>
      <p>
        {first
          ? `${first.text}${others.length ? ` Also: ${others.map((p) => p.title.toLowerCase()).join(", ")}.` : ""}`
          : `Watching ${plural(watched, "folder")} for new threats.`}
      </p>
      <div className="band-actions">
        {first && fixes[first.id]}
        {running ? (
          <Button onClick={() => go("scan")}>Scan in progress, {Math.round(scan?.progress ?? 0)}%</Button>
        ) : (
          canScan && <Button onClick={() => void start("quick")}>Run a quick scan</Button>
        )}
      </div>
    </div>
  );
}

const DAYS_SHOWN = 30;

/** One mark per day: whether anything was scanned, and whether it was clean. */
function ScanCalendar({ history }: { history: ScanHistoryEntry[] }) {
  const today = startOfDay(Date.now());
  const days = Array.from({ length: DAYS_SHOWN }, (_, index) => {
    const date = new Date(today);
    date.setDate(date.getDate() - (DAYS_SHOWN - 1 - index));
    const scans = history.filter((scan) => startOfDay(scan.endedAt) === date.getTime());
    const threats = scans.reduce((sum, scan) => sum + scan.infectedCount, 0);
    const finished = scans.filter((scan) => scan.status === "completed").length;
    const state = threats ? "threat" : finished ? "clean" : scans.length ? "partial" : "none";
    const summary = threats
      ? `${plural(threats, "threat")} found`
      : finished
        ? `${plural(finished, "scan")}, nothing found`
        : scans.length
          ? "Scan not finished"
          : "No scan";
    const label = date.toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" });
    return { key: date.getTime(), state, title: `${label}: ${summary}` };
  });
  const scanned = days.filter((day) => day.state === "clean" || day.state === "threat").length;
  return (
    <Card className="calendar">
      <div
        className="calendar-days"
        role="img"
        aria-label={`Scans were completed on ${scanned} of the last ${DAYS_SHOWN} days`}
      >
        {days.map((day) => (
          <span key={day.key} className={`day day-${day.state}`} title={day.title} />
        ))}
      </div>
      <div className="calendar-axis muted">
        <span>{DAYS_SHOWN - 1} days ago</span>
        <ul>
          <li><i className="day day-clean" /> Clean</li>
          <li><i className="day day-threat" /> Threat found</li>
          <li><i className="day day-partial" /> Not finished</li>
        </ul>
        <span>Today</span>
      </div>
    </Card>
  );
}

function Fact({ icon: Icon, label, value, detail, onClick }: {
  icon: LucideIcon;
  label: string;
  value: ReactNode;
  detail: ReactNode;
  onClick: () => void;
}) {
  return (
    <button type="button" className="fact" onClick={onClick}>
      <span className="fact-label"><Icon size={15} aria-hidden /> {label}</span>
      <strong>{value}</strong>
      <span className="muted">{detail}</span>
    </button>
  );
}

export function Overview() {
  const { health, go, definitions, updateDefinitions, switchProtection, switching } = useApp();
  const { history } = useScan();
  const { quarantine, counts } = useThreats();
  const { list } = useSchedules();

  const installed = isInstalled(health);
  const realtime = !!health?.realtimeMonitor?.running;
  const firewall = health?.firewall?.active;
  const updatedAt = health?.clamav.definitionsUpdatedAt;
  const stale = !updatedAt || daysAgo(updatedAt) > STALE_DEFINITIONS_DAYS;
  const last = history?.[0];
  const next = list?.jobs
    .filter((job) => !job.paused && job.kind !== "other")
    .flatMap((job) => {
      const plan = fromCron(job.schedule);
      return plan ? [{ job, at: nextRun(plan).getTime() }] : [];
    })
    .sort((a, b) => a.at - b.at)[0];

  return (
    <>
      <StatusBand />
      <div className="facts">
        <Fact
          icon={FileSearch}
          label="Last scan"
          value={last ? formatWhen(last.endedAt) : history ? "Never" : "…"}
          detail={
            !last ? "Run one to check this computer"
            : last.status !== "completed" ? (last.status === "cancelled" ? "Stopped before it finished" : "Did not finish")
            : last.infectedCount ? `${plural(last.infectedCount, "threat")} found`
            : `${plural(last.filesScanned ?? 0, "file")} checked, nothing found`
          }
          onClick={() => go("scan")}
        />
        <Fact
          icon={Archive}
          label="Quarantine"
          value={quarantine ? (quarantine.length ? plural(quarantine.length, "file") : "Empty") : "…"}
          detail={quarantine?.length ? "Isolated and waiting for your decision" : "No threats are being held"}
          onClick={() => go("quarantine")}
        />
        <Fact
          icon={CalendarClock}
          label="Next scheduled task"
          value={next ? formatWhen(next.at) : "None"}
          detail={next ? next.job.name || (next.job.kind === "scan" ? "Scan" : "Update definitions") : "Set up automatic scans"}
          onClick={() => go("schedule")}
        />
      </div>

      <Section title="Protection">
        <Card>
          <Row
            icon={Activity}
            tone={realtime ? "ok" : "warn"}
            title="Real-time protection"
            control={
              <Switch
                label="Real-time protection"
                checked={realtime}
                busy={switching === "realtime"}
                disabled={!installed || !!switching}
                onChange={(on) => void switchProtection("realtime", on)}
              />
            }
          >
            {realtime ? `${plural(counts.filesScanned, "file")} checked since it was turned on` : "Checks new and changed files as they arrive"}
          </Row>
          <Row
            icon={Database}
            tone={!installed || stale ? "warn" : "ok"}
            title="Virus definitions"
            control={
              <Button small busy={definitions.running} disabled={!installed} onClick={updateDefinitions}>
                {definitions.running ? "Updating" : "Update now"}
              </Button>
            }
          >
            {definitions.running
              ? (definitions.lines.at(-1) ?? "Contacting the ClamAV servers")
              : updatedAt
                ? `Updated ${formatAge(updatedAt)}`
                : "Not downloaded yet"}
          </Row>
          <Row
            icon={Flame}
            tone={firewall ? "ok" : firewall === false ? "warn" : "neutral"}
            title="Firewall"
            control={
              <Switch
                label="Firewall"
                checked={firewall === true}
                busy={switching === "firewall"}
                disabled={typeof firewall !== "boolean" || !!switching}
                onChange={(on) => void switchProtection("firewall", on)}
              />
            }
          >
            {typeof firewall === "boolean" ? "Blocks unwanted incoming connections" : health ? "Its state can't be read on this system" : "Checking"}
          </Row>
        </Card>
      </Section>

      <Section title={`Scans in the last ${DAYS_SHOWN} days`}>
        {history ? <ScanCalendar history={history} /> : <Spinner />}
      </Section>
    </>
  );
}
