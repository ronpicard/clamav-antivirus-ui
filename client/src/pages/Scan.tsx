import { useEffect, useRef, useState } from "react";
import { FolderSearch, HardDrive, History, Plus, ShieldAlert, ShieldCheck, TriangleAlert, Zap } from "lucide-react";
import { baseName, formatDuration, formatWhen, plural, shortFolder, shortPath } from "../lib/format";
import { isInstalled } from "../lib/health";
import type { ScanHistoryEntry, ScanLine, ScanMode, ScanState, Threat } from "../lib/types";
import { useApp } from "../state/app";
import { useFeedback } from "../state/feedback";
import { useScan } from "../state/scan";
import { FolderPicker } from "../ui/FolderPicker";
import { PathList } from "../ui/PathList";
import { Button, Card, Empty, Notice, Section } from "../ui/ui";

function ThreatList({ threats }: { threats: Threat[] }) {
  return (
    <ul className="threats">
      {threats.map((threat, index) => (
        <li key={index}>
          <div>
            <strong>{baseName(threat.file)}</strong>
            <span className="muted path">{shortFolder(threat.file)}</span>
          </div>
          <span className="threat-name">{threat.threat}</span>
          <span className={threat.quarantinedAs ? "muted" : "text-danger"}>
            {threat.quarantinedAs ? "Quarantined" : "Still in place"}
          </span>
        </li>
      ))}
    </ul>
  );
}

const LINE_TAGS: Record<ScanLine["status"], string> = { ok: "OK", found: "THREAT", skip: "SKIPPED", info: "" };

function FileLog({ lines }: { lines: ScanLine[] }) {
  const ref = useRef<HTMLDivElement>(null);
  const atEnd = useRef(true);
  useEffect(() => {
    if (atEnd.current && ref.current) ref.current.scrollTop = ref.current.scrollHeight;
  }, [lines]);
  if (!lines.length) return null;
  return (
    <details className="disclosure">
      <summary>Show checked files</summary>
      <div
        ref={ref}
        className="output file-log"
        onScroll={({ currentTarget: el }) => {
          atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
        }}
      >
        {lines.map((line, index) => (
          <div key={index} className={`line-${line.status}`}>
            <b>{LINE_TAGS[line.status]}</b> {line.file} {line.status !== "ok" && line.detail}
          </div>
        ))}
      </div>
    </details>
  );
}

function RunningScan({ scan, onCancel }: { scan: ScanState; onCancel: () => Promise<void> }) {
  const [stopping, setStopping] = useState(false);
  const counting = scan.status !== "running";
  const remaining = scan.etaSeconds && scan.etaSeconds > 0 ? `about ${formatDuration(scan.etaSeconds * 1000)} left` : null;
  return (
    <Card className="scan-live">
      <div className="scan-live-head">
        <div>
          <h2>{scan.targetLabel ?? "Starting the scan"}</h2>
          <p className="muted">
            {counting ? "Counting files" : [`${plural(scan.filesScanned, "file")} checked`, remaining].filter(Boolean).join(", ")}
          </p>
        </div>
        <Button
          busy={stopping}
          onClick={() => {
            setStopping(true);
            void onCancel();
          }}
        >
          Stop
        </Button>
      </div>
      <div
        className={`progress${counting ? " progress-waiting" : ""}`}
        role="progressbar"
        aria-label="Scan progress"
        aria-valuenow={counting ? undefined : Math.round(scan.progress)}
      >
        <span style={{ width: `${counting ? 30 : Math.max(1, scan.progress)}%` }} />
      </div>
      <p className="scan-current muted">{scan.currentFile ? shortPath(scan.currentFile) : " "}</p>
      {scan.threats.length > 0 && <ThreatList threats={scan.threats} />}
      <FileLog lines={scan.scanLines} />
    </Card>
  );
}

function describeOutcome(scan: Pick<ScanState, "status" | "infectedCount" | "quarantinedCount" | "spawnError">) {
  if (scan.status === "cancelled") return { icon: TriangleAlert, tone: "warn", title: "Scan stopped" };
  if (scan.status === "error") return { icon: TriangleAlert, tone: "danger", title: "The scan could not finish" };
  if (!scan.infectedCount) return { icon: ShieldCheck, tone: "ok", title: "No threats found" };
  return { icon: ShieldAlert, tone: "danger", title: `${plural(scan.infectedCount, "threat")} found` };
}

function ScanResult({ scan, onDone }: { scan: ScanState; onDone: () => void }) {
  const { go } = useApp();
  const { icon: Icon, tone, title } = describeOutcome(scan);
  const left = scan.infectedCount - scan.quarantinedCount;
  const facts = [
    `${plural(scan.filesScanned, "file")} checked`,
    scan.startedAt && scan.endedAt && `in ${formatDuration(scan.endedAt - scan.startedAt)}`,
  ].filter(Boolean);
  return (
    <Card className="scan-live">
      <div className="scan-live-head">
        <span className={`row-icon tone-${tone}`}><Icon size={22} aria-hidden /></span>
        <div>
          <h2>{title}</h2>
          <p className="muted">{facts.join(" ")}</p>
        </div>
        {scan.quarantinedCount > 0 && <Button onClick={() => go("quarantine")}>Review quarantine</Button>}
        <Button tone="primary" onClick={onDone}>Done</Button>
      </div>
      {scan.status === "error" && <Notice tone="danger">{scan.spawnError || `ClamAV exited with code ${scan.exitCode}.`}</Notice>}
      {scan.status === "completed" && left > 0 && (
        <Notice tone="danger">
          {plural(left, "threat")} could not be moved to quarantine, usually because of file permissions. Delete {left === 1 ? "it" : "them"} yourself.
        </Notice>
      )}
      {scan.skippedCount > 0 && (
        <Notice tone="info">
          {plural(scan.skippedCount, "file")} could not be read and {scan.skippedCount === 1 ? "was" : "were"} skipped.
        </Notice>
      )}
      {scan.threats.length > 0 && <ThreatList threats={scan.threats} />}
      <FileLog lines={scan.scanLines} />
    </Card>
  );
}

function ScanSetup() {
  const { health, go } = useApp();
  const { start } = useScan();
  const [mode, setMode] = useState<ScanMode>("quick");
  const [paths, setPaths] = useState<string[]>([]);
  const [picking, setPicking] = useState(false);

  const quickFolders = health?.scan?.quickDirs.map(baseName).join(", ");
  const options = [
    { id: "quick", icon: Zap, title: "Quick scan", text: quickFolders ? `The places downloads end up: ${quickFolders}` : "The places downloads end up" },
    { id: "full", icon: HardDrive, title: "Full scan", text: "Every file on this computer. This can take hours, and protected system files are skipped" },
    { id: "custom", icon: FolderSearch, title: "Choose what to scan", text: "Any files or folders in your home folder" },
  ] as const;
  const blocked = health && (!isInstalled(health) ? "ClamAV isn't installed yet." : health.clamav.definitionsInstalled === false ? "Virus definitions haven't been downloaded yet." : null);

  return (
    <Section>
      {blocked && (
        <Notice tone="warn">
          <span>{blocked}</span>
          <Button small onClick={() => go("settings", "engine")}>Set up ClamAV</Button>
        </Notice>
      )}
      <Card>
        <div role="radiogroup" aria-label="What to scan">
          {options.map(({ id, icon: Icon, title, text }) => (
            <label key={id} className="choice">
              <input type="radio" name="scan-mode" checked={mode === id} onChange={() => setMode(id)} />
              <Icon size={20} strokeWidth={1.8} aria-hidden />
              <span>
                <strong>{title}</strong>
                <span className="muted">{text}</span>
              </span>
            </label>
          ))}
        </div>
        {mode === "custom" && (
          <div className="choice-extra">
            {paths.length > 0 && <PathList paths={paths} onRemove={(path) => setPaths(paths.filter((p) => p !== path))} />}
            <Button small icon={Plus} onClick={() => setPicking(true)}>Add a file or folder</Button>
          </div>
        )}
        <div className="card-foot">
          <Button
            tone="primary"
            disabled={!health || !!blocked || (mode === "custom" && !paths.length)}
            onClick={() => void start(mode, mode === "custom" ? paths : undefined)}
          >
            Start scan
          </Button>
          <span className="muted">Anything harmful is moved to quarantine, where you decide what happens to it.</span>
        </div>
      </Card>
      {picking && (
        <FolderPicker
          title="Add a file or folder"
          files
          onClose={() => setPicking(false)}
          onPick={(path) => {
            setPaths([...new Set([...paths, path])]);
            setPicking(false);
          }}
        />
      )}
    </Section>
  );
}

function PastScan({ entry }: { entry: ScanHistoryEntry }) {
  const { icon: Icon, tone, title } = describeOutcome({ quarantinedCount: 0, spawnError: null, ...entry });
  const facts = [
    entry.filesScanned !== undefined && `${plural(entry.filesScanned, "file")} checked`,
    entry.startedAt && formatDuration(entry.endedAt - entry.startedAt),
    entry.skippedCount ? `${plural(entry.skippedCount, "file")} skipped` : null,
  ].filter(Boolean);
  return (
    <details className="past">
      <summary>
        <span className={`tone-${tone}`}><Icon size={17} aria-hidden /></span>
        <strong>{title}</strong>
        {/* Labels from before 2.3 list example folders in brackets. */}
        <span className="muted">{entry.targetLabel.replace(/ \(.*\)$/, "")}</span>
        <time className="muted">{formatWhen(entry.endedAt)}</time>
      </summary>
      <div className="past-body">
        {facts.length > 0 && <p>{facts.join(", ")}</p>}
        {entry.spawnError && <Notice tone="danger">{entry.spawnError}</Notice>}
        {entry.targetPath && <PathList paths={entry.targetPath.split(", ")} />}
        {!!entry.threats?.length && <ThreatList threats={entry.threats} />}
        {!entry.threats && !!entry.findings?.length && <pre className="output">{entry.findings.join("\n")}</pre>}
        {entry.logTail && (
          <details className="disclosure">
            <summary>Show the end of the ClamAV log</summary>
            <pre className="output">{entry.logTail}</pre>
          </details>
        )}
      </div>
    </details>
  );
}

const HISTORY_PREVIEW = 8;

function PastScans() {
  const { history, clearHistory } = useScan();
  const { confirm } = useFeedback();
  const [all, setAll] = useState(false);
  if (!history) return null;
  const clear = async () => {
    const yes = await confirm({
      title: "Clear the scan history?",
      body: "The list of past scans is deleted. Quarantined files are kept.",
      confirm: "Clear history",
      danger: true,
    });
    if (yes) await clearHistory();
  };
  return (
    <Section title="Past scans" actions={history.length > 0 && <Button small tone="quiet" onClick={() => void clear()}>Clear history</Button>}>
      <Card>
        {!history.length && <Empty icon={History} title="No scans yet">Results are kept here so you can look back at them.</Empty>}
        {history.slice(0, all ? undefined : HISTORY_PREVIEW).map((entry) => <PastScan key={entry.id} entry={entry} />)}
        {!all && history.length > HISTORY_PREVIEW && (
          <button type="button" className="show-all" onClick={() => setAll(true)}>Show all {history.length} scans</button>
        )}
      </Card>
    </Section>
  );
}

export function ScanPage() {
  const { scan, running, cancel, dismiss } = useScan();
  return (
    <>
      <h1>Scan</h1>
      {!scan ? <ScanSetup /> : (
        <Section>{running ? <RunningScan scan={scan} onCancel={cancel} /> : <ScanResult scan={scan} onDone={dismiss} />}</Section>
      )}
      {!running && <PastScans />}
    </>
  );
}
