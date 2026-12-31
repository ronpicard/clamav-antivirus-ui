import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { createAsyncRouter } from "../shared/async-router.js";
import { bashSingleQuote } from "../shared/elevate.js";
import { QUARANTINE_DIR, SAFE_CWD, SCAN_ROOT, clamscanBin, freshclamBin } from "../shared/environment.js";
import { runCmd } from "../shared/exec.js";
import { tailString } from "../shared/sse.js";
import { databaseArgs, exclusionArgs } from "./clamscan-args.js";
import { recordQuarantined } from "./quarantine-records.js";
import { parseScanOutputLine } from "./scan-output.js";
import { resolveCustomScanTarget, standardScanDirs } from "./scan-targets.js";

export const router = createAsyncRouter();

const CRON_USER = process.env.CRON_USER || os.userInfo().username;
const CRON_FIELD = /^[\d*\/,\-A-Za-z]+$/;

function crontabArgv(rest) {
  const isRoot = typeof process.getuid === "function" && process.getuid() === 0;
  return isRoot ? ["-u", CRON_USER, ...rest] : rest;
}

/** Puts a job on hold without losing it: to cron the line is a comment. */
const PAUSED = "#PAUSED# ";
const APP_COMMENT = /^#\s*ClamAV Control(?::\s*(.*))?/;

/** Indices of real job lines (paused ones included): not blank, not comments, not `NAME=value`. */
export function jobLineIndices(lines) {
  return lines.flatMap((line, index) => {
    const text = line.trim();
    const isJob = text && (text.startsWith(PAUSED) || !text.startsWith("#")) && !/^[A-Za-z_]\w*\s*=/.test(text);
    return isJob ? [index] : [];
  });
}

export function parseJobs(crontab) {
  const lines = crontab.split("\n");
  return jobLineIndices(lines).map((lineIndex, id) => {
    const line = lines[lineIndex];
    const text = line.trim().replace(PAUSED, "");
    const [, schedule = "", command = text] = text.match(/^(@\w+|(?:\S+\s+){4}\S+)\s+(.*)$/) ?? [];
    return {
      id,
      line,
      lineIndex,
      schedule,
      command,
      paused: line.trim().startsWith(PAUSED),
      kind: /freshclam/.test(command) ? "update" : /clamd?scan/.test(command) ? "scan" : "other",
      name: lines[lineIndex - 1]?.match(APP_COMMENT)?.[1] ?? null,
    };
  });
}

/** Pause, resume or reschedule job `id`. Returns null when it is no longer `expectedLine`. */
export function changeJob(crontab, id, expectedLine, { paused, schedule }) {
  const job = parseJobs(crontab)[id];
  if (!job || job.line !== expectedLine) return null;
  const lines = crontab.split("\n");
  lines[job.lineIndex] = `${paused ?? job.paused ? PAUSED : ""}${schedule?.trim() ?? job.schedule} ${job.command}`;
  return lines.join("\n");
}

/** Returns an error message, or null when the job is safe to append. */
export function validateJob({ schedule, command, comment }) {
  if (typeof schedule !== "string" || typeof command !== "string" || !command.trim()) {
    return "schedule and command are required strings";
  }
  // A crontab is line-oriented: a newline in any field would inject additional
  // entries (e.g. a second, hidden job), so reject rather than sanitize.
  if ([schedule, command, comment ?? ""].some((field) => /[\r\n]/.test(String(field)))) {
    return "schedule, command and comment must not contain newlines";
  }
  const fields = schedule.trim().split(/\s+/);
  if (fields.length !== 5 || !fields.every((field) => CRON_FIELD.test(field))) {
    return "schedule must be five cron fields (minute hour dom month dow)";
  }
  return null;
}

export function appendJob(crontab, { schedule, command, comment }) {
  const base = crontab === "" || crontab.endsWith("\n") ? crontab : `${crontab}\n`;
  const note = comment ? `# ${comment}\n` : "";
  return `${base}${note}${schedule.trim()} ${command.trim()}\n`;
}

/**
 * Remove job `id`, and the comment above it only when this app wrote it.
 * `expectedLine` guards against deleting the wrong job after the crontab was
 * edited elsewhere. Returns null when the job is no longer there.
 */
export function removeJob(crontab, id, expectedLine) {
  const lines = crontab.split("\n");
  const lineIndex = jobLineIndices(lines)[id];
  if (lineIndex === undefined) return null;
  if (expectedLine !== undefined && lines[lineIndex] !== expectedLine) return null;
  const ownsComment = APP_COMMENT.test(lines[lineIndex - 1] ?? "");
  lines.splice(ownsComment ? lineIndex - 1 : lineIndex, ownsComment ? 2 : 1);
  return lines.join("\n");
}

/**
 * Read the crontab. Only "no crontab for <user>" means empty; any other failure
 * must throw, because callers write back what they read and an unreadable
 * crontab treated as empty would erase the user's existing jobs.
 */
async function readCrontab() {
  const result = await runCmd("crontab", crontabArgv(["-l"]));
  if (result.code === 0) return result.stdout;
  if (/no crontab for/i.test(result.stderr)) return "";
  throw new Error(`Could not read crontab: ${result.stderr.trim() || `exit ${result.code}`}`);
}

async function writeCrontab(content) {
  const child = spawn("crontab", crontabArgv(["-"]), {
    cwd: SAFE_CWD,
    stdio: ["pipe", "ignore", "pipe"],
  });
  let stderr = "";
  child.stderr.on("data", (chunk) => {
    stderr += chunk;
  });
  await new Promise((resolve, reject) => {
    child.on("error", reject);
    child.stdin.on("error", reject);
    child.on("close", (code) =>
      code === 0 ? resolve() : reject(new Error(`crontab: ${stderr.trim() || `exit ${code}`}`)),
    );
    child.stdin.end(content || "\n");
  });
}

/** Serializes read-modify-write cycles so concurrent requests cannot drop jobs. */
let pendingUpdate = Promise.resolve();
function updateCrontab(transform) {
  const update = pendingUpdate.then(async () => {
    const next = transform(await readCrontab());
    if (next !== null) await writeCrontab(next);
    return next !== null;
  });
  pendingUpdate = update.catch(() => {});
  return update;
}

const LOG_FILES = {
  update: path.join(path.resolve(SCAN_ROOT), "freshclam-cron.log"),
  scan: path.join(path.resolve(SCAN_ROOT), "scheduled-scan.log"),
};

/**
 * The command cron runs for a task. Binaries are absolute because cron runs
 * with PATH=/usr/bin:/bin, which does not include Homebrew. Cron turns a bare %
 * into a newline, so it is escaped.
 */
export function taskCommand(kind, targets = standardScanDirs()) {
  const argv =
    kind === "update"
      ? [freshclamBin(), "--stdout"]
      : [clamscanBin(), "-r", "-i", "--stdout", ...databaseArgs(), ...exclusionArgs(), `--move=${QUARANTINE_DIR}`, ...targets];
  return `${argv.map(bashSingleQuote).join(" ")} >> ${bashSingleQuote(LOG_FILES[kind])} 2>&1`.replaceAll("%", "\\%");
}

/** The jobs offered by "ensure default jobs". */
export function presetJobs() {
  return [
    {
      title: "Nightly definition update",
      desc: "Every day at 2:15 AM",
      schedule: "15 2 * * *",
      command: taskCommand("update"),
      comment: "ClamAV Control: nightly definitions",
    },
    {
      title: "Weekly scan",
      desc: "Sundays at 3:30 AM",
      schedule: "30 3 * * 0",
      command: taskCommand("scan"),
      comment: "ClamAV Control: weekly scan",
    },
  ];
}

/** Jobs written before 2.3 used bare binary names that cron cannot find. */
function isOutdatedPreset(crontab, job) {
  const lines = crontab.split("\n");
  const next = lines[lines.indexOf(`# ${job.comment}`) + 1] ?? "";
  return next.startsWith(`${job.schedule} `) && /^(freshclam|clamdscan) /.test(next.slice(job.schedule.length + 1));
}

/** Add missing preset jobs and repair outdated ones. */
export function withPresetJobs(crontab, jobs) {
  const added = [];
  let next = crontab;
  for (const job of jobs) {
    if (next.includes(`# ${job.comment}`)) {
      if (!isOutdatedPreset(next, job)) continue;
      const lines = next.split("\n");
      lines.splice(lines.indexOf(`# ${job.comment}`), 2);
      next = lines.join("\n");
    }
    next = appendJob(next, job);
    added.push(job.comment);
  }
  return { next, added };
}

/**
 * Scheduled scans run without this app, so what they quarantined is only in
 * their log. Pick up the threat names and original folders from there.
 */
async function importScheduledFindings(log, quarantinedAt) {
  const threats = new Map();
  const moved = [];
  for (const line of log.split("\n").map(parseScanOutputLine)) {
    if (line?.kind === "found") threats.set(line.filePath, line.detail.replace(/ FOUND$/, ""));
    if (line?.kind === "moved") {
      const file = line.filePath;
      moved.push({ file, quarantinedAt, quarantinedAs: line.detail, threat: threats.get(file) ?? [...threats.values()].at(-1) ?? null });
    }
  }
  await recordQuarantined(moved, { onlyMissing: true });
}

/** When each kind of task last wrote to its log, and the end of that log. */
async function lastRuns() {
  const runs = {};
  for (const [kind, file] of Object.entries(LOG_FILES)) {
    const stat = await fs.stat(file).catch(() => null);
    if (!stat) continue;
    const log = tailString(await fs.readFile(file, "utf8"), 60_000);
    if (kind === "scan") await importScheduledFindings(log, stat.mtimeMs);
    runs[kind] = { at: stat.mtimeMs, log: tailString(log, 6000), infected: Number(log.match(/Infected files: (\d+)(?![\s\S]*Infected files:)/)?.[1] ?? 0) };
  }
  return runs;
}

router.use("/api/cron", (_req, res, next) => {
  if (process.platform !== "win32") return next();
  res.status(501).json({
    ok: false,
    error: "Cron is not available on Windows. Use Task Scheduler or run the app on Linux/macOS.",
  });
});

router.post("/api/cron/ensure-defaults", async (_req, res) => {
  await fs.mkdir(SCAN_ROOT, { recursive: true });
  await fs.mkdir(QUARANTINE_DIR, { recursive: true });
  let added = [];
  await updateCrontab((current) => {
    const result = withPresetJobs(current, presetJobs());
    added = result.added;
    return added.length ? result.next : null;
  });
  res.json({ ok: true, added });
});

router.get("/api/cron", async (_req, res) => {
  const raw = await readCrontab();
  res.json({ user: CRON_USER, jobs: parseJobs(raw), raw, lastRuns: await lastRuns() });
});

router.post("/api/cron", async (req, res) => {
  const { kind, paths, ...rest } = req.body ?? {};
  let job = rest;
  if (kind !== undefined) {
    if (kind !== "update" && kind !== "scan") return res.status(400).json({ error: "Unknown task" });
    const targets = kind === "scan" && Array.isArray(paths) && paths.length ? paths.map(resolveCustomScanTarget) : undefined;
    if (targets?.includes(null)) return res.status(400).json({ error: "Choose folders inside your home folder" });
    const name = kind === "update" ? "Update definitions" : targets ? `Scan ${targets.map((t) => path.basename(t)).join(", ")}` : "Quick scan";
    job = { ...rest, command: taskCommand(kind, targets), comment: `ClamAV Control: ${name}` };
  }
  const error = validateJob(job);
  if (error) return res.status(400).json({ error });
  // cron can't open the log, or clamscan the quarantine, unless the folders exist.
  await fs.mkdir(SCAN_ROOT, { recursive: true });
  await fs.mkdir(QUARANTINE_DIR, { recursive: true });
  await updateCrontab((current) => appendJob(current, job));
  res.json({ ok: true });
});

router.post("/api/cron/:id/change", async (req, res) => {
  const { line, paused, schedule } = req.body ?? {};
  if (typeof line !== "string") return res.status(400).json({ error: "line is required" });
  if (schedule !== undefined) {
    const error = validateJob({ schedule, command: "unchanged" });
    if (error) return res.status(400).json({ error });
  }
  const change = { paused: typeof paused === "boolean" ? paused : undefined, schedule };
  const changed = await updateCrontab((current) => changeJob(current, Number(req.params.id), line, change));
  if (!changed) {
    return res.status(409).json({ error: "That job changed or no longer exists. Refresh the list and try again." });
  }
  res.json({ ok: true });
});

router.delete("/api/cron/:id", async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 0) return res.status(400).json({ error: "Invalid job id" });
  const removed = await updateCrontab((current) => removeJob(current, id, req.body?.line));
  if (!removed) {
    return res.status(409).json({ error: "That job changed or no longer exists. Refresh the list and try again." });
  }
  res.json({ ok: true });
});
