import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Check, Copy } from "lucide-react";
import { errorText, requestJson } from "../../lib/api";
import { formatAge, shortPath } from "../../lib/format";
import type { Command, InstallStatus } from "../../lib/types";
import { useApp } from "../../state/app";
import { useFeedback } from "../../state/feedback";
import { Button, Card, Notice, Row, Section, Spinner, Switch } from "../../ui/ui";

function Commands({ commands }: { commands: Command[] }) {
  const { notify, fail } = useFeedback();
  return (
    <div className="commands">
      {commands.map(({ title, command }) => (
        <div key={title}>
          <span className="field-label">{title}</span>
          <div className="command">
            <code>{command}</code>
            <button
              type="button"
              className="icon-button"
              aria-label={`Copy the command for ${title}`}
              onClick={() => navigator.clipboard.writeText(command).then(() => notify("Command copied"), () => fail(new Error("Select the command to copy it")))}
            >
              <Copy size={15} aria-hidden />
            </button>
          </div>
        </div>
      ))}
    </div>
  );
}

function Step({ number, done, title, children, action }: { number: number; done: boolean; title: string; children: ReactNode; action: ReactNode }) {
  return (
    <li className={done ? "step step-done" : "step"}>
      <span className="step-mark" aria-label={done ? "Done" : undefined}>{done ? <Check size={15} aria-hidden /> : number}</span>
      <div className="row-text">
        <strong>{title}</strong>
        <div className="muted">{children}</div>
      </div>
      {!done && <div className="row-control">{action}</div>}
    </li>
  );
}

const DONE = {
  "brew-install": "ClamAV is installed",
  "ensure-config": "ClamAV is configured",
  "fix-brew-permissions": "File ownership repaired",
  uninstall: "ClamAV was removed",
};
type Task = keyof typeof DONE;

export function Engine() {
  const { health, refresh, definitions, updateDefinitions, switchProtection, switching } = useApp();
  const { notify, fail, confirm } = useFeedback();
  const [status, setStatus] = useState<InstallStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [task, setTask] = useState<Task | null>(null);

  const load = useCallback(async () => {
    try {
      setStatus(await requestJson<InstallStatus>("/api/install/status"));
      setError(null);
    } catch (e) {
      setError(errorText(e));
    }
  }, []);
  useEffect(() => void load(), [load]);

  const run = async (next: Task) => {
    setTask(next);
    try {
      if (next === "uninstall") await requestJson("/api/install/uninstall", "POST", {});
      else await requestJson("/api/install/step", "POST", { step: next });
      notify(DONE[next]);
    } catch (e) {
      fail(e);
    }
    await Promise.all([load(), refresh()]);
    setTask(null);
  };
  const uninstall = async () => {
    const yes = await confirm({
      title: "Uninstall ClamAV?",
      body: "This computer will no longer be scanned or protected. Quarantined files are kept. You may be asked for your password.",
      confirm: "Uninstall",
      danger: true,
    });
    if (yes) await run("uninstall");
  };

  if (error) return <Section><Notice tone="danger"><span>{error}</span><Button small onClick={() => void load()}>Try again</Button></Notice></Section>;
  if (!status || !health) return <Section><Spinner /></Section>;

  const { clamav } = health;
  const installed = status.binaries.freshclamOk && status.binaries.clamdscanOk;
  const hasDefinitions = clamav.definitionsInstalled !== false;
  const configured = status.paths.confExists && status.paths.listenerConfigured;
  const ready = installed && hasDefinitions && (configured || !status.canAutomate);
  const daemon = clamav.daemonResponding || !!health.clamdService?.running;
  const downloadButton = <Button tone="primary" busy={definitions.running} disabled={!installed || !!task} onClick={updateDefinitions}>Download</Button>;

  return (
    <>
      {!ready && (
        <Section title="Set up ClamAV" description="ClamAV is the free antivirus engine this app controls.">
          <Card>
            <ol>
              <Step
                number={1}
                done={installed}
                title="Install ClamAV"
                action={status.canAutomate && <Button tone="primary" busy={task === "brew-install"} disabled={!!task} onClick={() => void run("brew-install")}>Install</Button>}
              >
                {installed ? `Version ${clamav.version ?? "unknown"}`
                  : status.canAutomate ? "Uses Homebrew. This takes a few minutes"
                  : status.platform === "darwin" ? "Automatic setup needs Homebrew. Install it with the command below, then come back"
                  : "Run the command for your system, then come back"}
              </Step>
              {status.canAutomate && (
                <Step
                  number={2}
                  done={installed && configured}
                  title="Create its configuration"
                  action={<Button tone="primary" busy={task === "ensure-config"} disabled={!installed || !!task} onClick={() => void run("ensure-config")}>Create</Button>}
                >
                  Sets the folders ClamAV uses on this computer
                </Step>
              )}
              <Step number={status.canAutomate ? 3 : 2} done={installed && hasDefinitions} title="Download virus definitions" action={downloadButton}>
                {definitions.running ? (definitions.lines.at(-1) ?? "Contacting the ClamAV servers") : "The list of known threats, a few hundred megabytes"}
              </Step>
            </ol>
            {!installed && !status.canAutomate && <div className="pad"><Commands commands={status.manualSteps} /></div>}
          </Card>
          {!installed && <div><Button small onClick={() => { void load(); void refresh(); }}>Check again</Button></div>}
        </Section>
      )}

      {installed && (
        <Section title="Engine">
          <Card>
            <Row title="ClamAV">{clamav.version ? `Version ${clamav.version}` : "Installed. Its version could not be read"}</Row>
            <Row title="Virus definitions" control={<Button small busy={definitions.running} disabled={!!task} onClick={updateDefinitions}>Update now</Button>}>
              {[clamav.signatureVersion && `Version ${clamav.signatureVersion}`, clamav.definitionsUpdatedAt ? `Updated ${formatAge(clamav.definitionsUpdatedAt)}` : "Not downloaded yet"].filter(Boolean).join(". ")}
            </Row>
            <Row
              title="Background engine (clamd)"
              control={<Switch label="Background engine" checked={daemon} busy={switching === "daemon"} disabled={!!switching || !!task} onChange={(on) => void switchProtection("daemon", on)} />}
            >
              {clamav.daemonResponding ? "Running" : daemon ? "Starting. Loading the definitions takes a moment" : "Off. This app doesn't need it, but other programs such as mail servers might"}
            </Row>
          </Card>
          {definitions.lines.length > 0 && (
            <details className="disclosure" open={definitions.running}>
              <summary>Show the update log</summary>
              <pre className="output">{definitions.lines.join("\n")}</pre>
            </details>
          )}
        </Section>
      )}

      <Section title="Folders">
        <Card>
          <Row title="Quarantine"><code>{shortPath(health.quarantine?.dir ?? "")}</code></Row>
          <Row title="Logs and app data"><code>{shortPath(health.paths.scanRoot)}</code></Row>
          <Row title="Configuration"><code>{status.paths.clamdConf}</code></Row>
        </Card>
      </Section>

      {installed && (
        <Section title="Maintenance">
          <Card>
            {status.canAutomate && (
              <Row title="Repair file ownership" control={<Button small busy={task === "fix-brew-permissions"} disabled={!!task} onClick={() => void run("fix-brew-permissions")}>Repair</Button>}>
                Try this when Homebrew or updates fail with “permission denied”
              </Row>
            )}
            {status.uninstall.canAutomated && (
              <Row title="Uninstall ClamAV" control={<Button small tone="danger" busy={task === "uninstall"} disabled={!!task} onClick={() => void uninstall()}>Uninstall</Button>}>
                Removes the engine, not this app
              </Row>
            )}
            {!status.uninstall.canAutomated && <div className="pad"><Commands commands={status.uninstall.manualSteps} /></div>}
          </Card>
        </Section>
      )}
    </>
  );
}
