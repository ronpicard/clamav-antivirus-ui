import { useState } from "react";
import { CalendarClock, Database, FileSearch, Plus, SquareTerminal, Trash2 } from "lucide-react";
import { requestJson } from "../lib/api";
import { formatWhen, midSentence, plural } from "../lib/format";
import { describeCron, describeNextRun, describePlan, fromCron, toCron, WEEKDAYS, type Plan } from "../lib/schedule";
import type { LastRun, ScheduledJob } from "../lib/types";
import { useFeedback } from "../state/feedback";
import { useSchedules } from "../state/schedules";
import { FolderPicker } from "../ui/FolderPicker";
import { PathList } from "../ui/PathList";
import { Button, Card, Dialog, Empty, Field, Notice, Section, Spinner, Switch, Tabs } from "../ui/ui";

const KIND = {
  update: { icon: Database, label: "Update definitions" },
  scan: { icon: FileSearch, label: "Scan" },
  other: { icon: SquareTerminal, label: "Other command" },
} as const;

function PlanFields({ plan, onChange }: { plan: Plan; onChange: (plan: Plan) => void }) {
  return (
    <>
      <div className="field-row">
        <Field label="How often">
          <select value={plan.frequency} onChange={(e) => onChange({ ...plan, frequency: e.target.value as Plan["frequency"] })}>
            <option value="hourly">Every hour</option>
            <option value="daily">Every day</option>
            <option value="weekly">Every week</option>
            <option value="monthly">Every month</option>
          </select>
        </Field>
        {plan.frequency === "weekly" && (
          <Field label="On">
            <select value={plan.weekday} onChange={(e) => onChange({ ...plan, weekday: Number(e.target.value) })}>
              {WEEKDAYS.map((day, index) => <option key={day} value={index}>{day}</option>)}
            </select>
          </Field>
        )}
        {plan.frequency === "monthly" && (
          <Field label="On day">
            <select value={plan.monthday} onChange={(e) => onChange({ ...plan, monthday: Number(e.target.value) })}>
              {Array.from({ length: 28 }, (_, i) => <option key={i} value={i + 1}>{i + 1}</option>)}
            </select>
          </Field>
        )}
        {plan.frequency !== "hourly" && (
          <Field label="At">
            <input type="time" required value={plan.time} onChange={(e) => e.target.value && onChange({ ...plan, time: e.target.value })} />
          </Field>
        )}
      </div>
      <p className="muted">{describePlan(plan)}. The computer has to be awake at that time.</p>
    </>
  );
}

const DEFAULT_PLAN: Plan = { frequency: "weekly", time: "12:00", weekday: 0, monthday: 1 };

function NewSchedule({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const { fail, notify } = useFeedback();
  const [kind, setKind] = useState<ScheduledJob["kind"]>("scan");
  const [plan, setPlan] = useState(DEFAULT_PLAN);
  const [paths, setPaths] = useState<string[]>([]);
  const [command, setCommand] = useState("");
  const [cron, setCron] = useState("0 12 * * *");
  const [picking, setPicking] = useState(false);
  const [saving, setSaving] = useState(false);

  const save = async () => {
    setSaving(true);
    try {
      const body = kind === "other"
        ? { schedule: cron, command, comment: "ClamAV Control: Custom command" }
        : { kind, schedule: toCron(plan), paths: kind === "scan" ? paths : undefined };
      await requestJson("/api/cron", "POST", body);
      notify("Schedule added");
      onSaved();
    } catch (e) {
      fail(e);
      setSaving(false);
    }
  };

  if (picking) {
    return (
      <FolderPicker
        title="Scan a folder"
        files
        onClose={() => setPicking(false)}
        onPick={(path) => {
          setPaths([...new Set([...paths, path])]);
          setPicking(false);
        }}
      />
    );
  }
  return (
    <Dialog
      title="New schedule"
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button tone="primary" busy={saving} disabled={kind === "other" && (!command.trim() || !cron.trim())} onClick={() => void save()}>
            Add schedule
          </Button>
        </>
      }
    >
      <Tabs<ScheduledJob["kind"]>
        label="Task"
        value={kind}
        onChange={setKind}
        options={[{ id: "scan", label: "Scan" }, { id: "update", label: "Update definitions" }, { id: "other", label: "Custom command" }]}
      />
      {kind === "scan" && (
        <div className="field">
          <span className="field-label">What to scan</span>
          {paths.length ? <PathList paths={paths} onRemove={(path) => setPaths(paths.filter((p) => p !== path))} /> : <p className="muted">The same folders as a quick scan</p>}
          <div><Button small icon={Plus} onClick={() => setPicking(true)}>{paths.length ? "Add another" : "Choose folders instead"}</Button></div>
        </div>
      )}
      {kind === "other" ? (
        <>
          <Field label="Cron schedule" hint="Minute, hour, day of month, month, day of week">
            <input className="mono" value={cron} spellCheck={false} onChange={(e) => setCron(e.target.value)} />
          </Field>
          <Field label="Shell command">
            <input className="mono" value={command} spellCheck={false} placeholder="/path/to/program --option" onChange={(e) => setCommand(e.target.value)} />
          </Field>
        </>
      ) : (
        <PlanFields plan={plan} onChange={setPlan} />
      )}
    </Dialog>
  );
}

function EditTime({ job, plan: initial, onClose, onSave }: { job: ScheduledJob; plan: Plan; onClose: () => void; onSave: (schedule: string) => void }) {
  const [plan, setPlan] = useState(initial);
  return (
    <Dialog
      title={`When to run “${job.name || KIND[job.kind].label}”`}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button tone="primary" onClick={() => onSave(toCron(plan))}>Save</Button>
        </>
      }
    >
      <PlanFields plan={plan} onChange={setPlan} />
    </Dialog>
  );
}

function LastRunSummary({ kind, run }: { kind: "scan" | "update"; run: LastRun }) {
  return (
    <details className="past">
      <summary>
        <strong>{kind === "scan" ? "Last scheduled scan" : "Last scheduled update"}</strong>
        <span className={run.infected ? "text-danger" : "muted"}>{kind === "scan" && run.infected > 0 && `${plural(run.infected, "threat")} found`}</span>
        <time className="muted">{formatWhen(run.at)}</time>
      </summary>
      <div className="past-body"><pre className="output">{run.log}</pre></div>
    </details>
  );
}

export function SchedulePage() {
  const { list, error, reload } = useSchedules();
  const { fail, notify, confirm } = useFeedback();
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<ScheduledJob | null>(null);
  const [busy, setBusy] = useState(false);

  const run = async (action: () => Promise<unknown>, done?: string) => {
    setBusy(true);
    try {
      await action();
      if (done) notify(done);
    } catch (e) {
      fail(e);
    }
    await reload();
    setBusy(false);
  };
  const change = (job: ScheduledJob, change: { paused?: boolean; schedule?: string }) =>
    run(() => requestJson(`/api/cron/${job.id}/change`, "POST", { line: job.line, ...change }));
  const remove = async (job: ScheduledJob) => {
    const yes = await confirm({
      title: "Remove this schedule?",
      body: job.kind === "other" ? <code>{job.command}</code> : `${job.name || KIND[job.kind].label}, ${midSentence(describeCron(job.schedule))}`,
      confirm: "Remove",
      danger: true,
    });
    if (yes) await run(() => requestJson(`/api/cron/${job.id}`, "DELETE", { line: job.line }), "Schedule removed");
  };

  const ours = list?.jobs.filter((job) => job.kind !== "other" || job.name) ?? [];
  const others = list?.jobs.filter((job) => job.kind === "other" && !job.name) ?? [];
  const editingPlan = editing && fromCron(editing.schedule);
  const { update, scan } = list?.lastRuns ?? {};

  const row = (job: ScheduledJob) => {
    const { icon: Icon, label } = KIND[job.kind];
    const next = describeNextRun(job.schedule);
    return (
      <li key={job.line + job.id} className={job.paused ? "job job-paused" : "job"}>
        <span className="row-icon tone-neutral" aria-hidden><Icon size={18} strokeWidth={1.9} /></span>
        <div className="row-text">
          <strong>{job.name || label}</strong>
          <div className="muted">{describeCron(job.schedule)}{job.paused ? ". Paused" : next && `. Next: ${next}`}</div>
          {job.kind === "other" && <code className="job-command">{job.command}</code>}
        </div>
        <div className="row-control">
          {fromCron(job.schedule) && <Button small tone="quiet" disabled={busy} onClick={() => setEditing(job)}>Change time</Button>}
          <button type="button" className="icon-button" aria-label={`Remove ${job.name || label}`} disabled={busy} onClick={() => void remove(job)}>
            <Trash2 size={16} aria-hidden />
          </button>
          <Switch label={`Run ${job.name || label}`} checked={!job.paused} disabled={busy} onChange={(on) => void change(job, { paused: !on })} />
        </div>
      </li>
    );
  };

  return (
    <>
      <div className="page-head">
        <h1>Schedule</h1>
        {list && <Button tone="primary" icon={Plus} onClick={() => setAdding(true)}>New schedule</Button>}
      </div>
      <p className="lead">Scans and updates that run by themselves, even when this app is closed.</p>
      {error && <Notice tone={/Windows/.test(error) ? "info" : "danger"}>{error}</Notice>}
      <Section>
        {!list && !error && <Spinner />}
        {list && (
          <Card>
            {ours.length ? <ul>{ours.map(row)}</ul> : (
              <Empty icon={CalendarClock} title="Nothing is scheduled">
                <span>A daily update and a weekly scan are a good start.</span>
                <Button busy={busy} onClick={() => void run(() => requestJson("/api/cron/ensure-defaults", "POST", {}), "Schedules added")}>Add both</Button>
              </Empty>
            )}
          </Card>
        )}
      </Section>
      {(update || scan) && (
        <Section title="Results" description="Threats found by a scheduled scan are moved to quarantine.">
          <Card>
            {scan && <LastRunSummary kind="scan" run={scan} />}
            {update && <LastRunSummary kind="update" run={update} />}
          </Card>
        </Section>
      )}
      {others.length > 0 && (
        <Section title="Other jobs in your crontab" description="These weren't created by this app.">
          <Card><ul>{others.map(row)}</ul></Card>
        </Section>
      )}
      {list?.raw && (
        <details className="disclosure">
          <summary>Show the raw crontab</summary>
          <pre className="output">{list.raw}</pre>
        </details>
      )}
      {adding && <NewSchedule onClose={() => setAdding(false)} onSaved={() => { setAdding(false); void reload(); }} />}
      {editing && editingPlan && (
        <EditTime job={editing} plan={editingPlan} onClose={() => setEditing(null)} onSave={(schedule) => { setEditing(null); void change(editing, { schedule }); }} />
      )}
    </>
  );
}
