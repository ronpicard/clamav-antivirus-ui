import { useCallback, useEffect, useState } from "react";
import { CalendarClock, Plus, RefreshCw } from "lucide-react";
import { api, errorText, requestJson } from "../api";
import { EmptyState } from "../components";
import type { CronJob, CronPreset } from "../types";

export function CronPanel() {
  const [jobs, setJobs] = useState<CronJob[]>([]);
  const [raw, setRaw] = useState("");
  const [schedule, setSchedule] = useState("0 3 * * *");
  const [command, setCommand] = useState("");
  const [comment, setComment] = useState("ClamAV Control job");
  const [msg, setMsg] = useState<string | null>(null);
  const [presets, setPresets] = useState<CronPreset[]>([]);
  const [cronBlocked, setCronBlocked] = useState(false);

  const load = useCallback(async () => {
    setMsg(null);
    try {
      const r = await api("/api/cron");
      if (r.status === 501) {
        setCronBlocked(true);
        setJobs([]);
        setRaw("");
        return;
      }
      setCronBlocked(false);
      const j = await r.json();
      if (!r.ok) throw new Error(j.error);
      setJobs(j.jobs || []);
      setRaw(j.raw || "");
      setPresets(j.presets || []);
    } catch (e) {
      setMsg(errorText(e));
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const add = async () => {
    setMsg(null);
    try {
      await requestJson("/api/cron", "POST", { schedule, command, comment });
      await load();
      setMsg("Job added to your crontab.");
    } catch (e) {
      setMsg(errorText(e));
    }
  };

  const remove = async ({ id, line }: CronJob) => {
    setMsg(null);
    try {
      await requestJson(`/api/cron/${id}`, "DELETE", { line });
      await load();
      setMsg("Job removed.");
    } catch (e) {
      setMsg(errorText(e));
    }
  };

  if (cronBlocked) {
    return (
      <div className="card fade-in">
        <p className="hint">
          Cron is not available on Windows. Use <strong>Task Scheduler</strong> to run{" "}
          <code>freshclam</code> or <code>clamdscan</code> on a schedule. Use the Status page for one-off updates
          and scans.
        </p>
      </div>
    );
  }

  return (
    <div className="card fade-in">
      <div className={`schedule-status-banner ${jobs.length > 0 ? "has-jobs" : ""}`}>
        <div>
          <div className="count" aria-live="polite">
            {jobs.length}
          </div>
        </div>
        <div className="label">
          {jobs.length === 0
            ? "No scheduled jobs. Add one below."
            : jobs.length === 1
              ? "1 active job"
              : `${jobs.length} active jobs`}
        </div>
      </div>

      <p className="hint cron-format-hint">
        Cron format: min hour dom month dow. Presets use your scan folder path.
      </p>

      <p className="section-label">Quick presets</p>
      <div className="preset-grid">
        {presets.map((p) => (
          <button
            key={p.title}
            type="button"
            className="preset-btn"
            onClick={() => {
              setSchedule(p.schedule);
              setCommand(p.command);
              setComment(p.comment);
            }}
          >
            <strong>{p.title}</strong>
            <span className="preset-desc">{p.desc}</span>
          </button>
        ))}
      </div>

      <label htmlFor="sched">When (cron schedule)</label>
      <input
        id="sched"
        type="text"
        value={schedule}
        onChange={(e) => setSchedule(e.target.value)}
        placeholder="0 3 * * *"
        className="cron-input"
      />
      <label htmlFor="cmd">Shell command</label>
      <input
        id="cmd"
        type="text"
        value={command}
        onChange={(e) => setCommand(e.target.value)}
        placeholder="Pick a preset above or type a command"
        className="cron-input"
      />
      <label htmlFor="cmt">Note (comment above the job)</label>
      <input
        id="cmt"
        type="text"
        value={comment}
        onChange={(e) => setComment(e.target.value)}
        className="cron-input cron-input-last"
      />
      <div className="action-grid">
        <button type="button" className="btn btn-primary" onClick={add} disabled={!schedule.trim() || !command.trim()}>
          <Plus size={14} aria-hidden /> Add to crontab
        </button>
        <button type="button" className="btn btn-ghost" onClick={load}>
          <RefreshCw size={14} aria-hidden /> Refresh list
        </button>
      </div>

      {msg && <p className="hint">{msg}</p>}

      <p className="section-label section-gap">Scheduled jobs</p>
      {jobs.length === 0 && (
        <EmptyState icon={CalendarClock} title="No active jobs yet">
          Use a quick preset above, or write your own schedule and add it to your crontab.
        </EmptyState>
      )}
      {jobs.length > 0 && (
        <div className="cron-job-list">
          {jobs.map((j, index) => (
            <div key={j.id} className="timer-job-card">
              <div>
                <div className="job-meta">Job #{index + 1}</div>
                <div className="job-line">{j.line}</div>
              </div>
              <button type="button" className="btn btn-danger" onClick={() => remove(j)}>
                Remove
              </button>
            </div>
          ))}
        </div>
      )}

      <details className="advanced">
        <summary>Raw crontab text</summary>
        <pre className="log-box log-box-tall">
          {raw || "(empty)"}
        </pre>
      </details>
    </div>
  );
}
