import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { createAsyncRouter } from "../shared/async-router.js";
import { bashSingleQuote } from "../shared/elevate.js";
import { SAFE_CWD, SCAN_ROOT, clamdscanBin, freshclamBin } from "../shared/environment.js";
import { runCmd } from "../shared/exec.js";

export const router = createAsyncRouter();

const CRON_USER = process.env.CRON_USER || os.userInfo().username;
const CRON_FIELD = /^[\d*\/,\-A-Za-z]+$/;

function crontabArgv(rest) {
  const isRoot = typeof process.getuid === "function" && process.getuid() === 0;
  return isRoot ? ["-u", CRON_USER, ...rest] : rest;
}

/** Indices of real job lines: not blank, not comments, not `NAME=value`. */
export function jobLineIndices(lines) {
  return lines.flatMap((line, index) => {
    const text = line.trim();
    const isJob = text && !text.startsWith("#") && !/^[A-Za-z_]\w*\s*=/.test(text);
    return isJob ? [index] : [];
  });
}

export function parseJobs(crontab) {
  const lines = crontab.split("\n");
  return jobLineIndices(lines).map((lineIndex, id) => ({ id, line: lines[lineIndex], lineIndex }));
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
  const ownsComment = /^#\s*ClamAV Control\b/.test(lines[lineIndex - 1] ?? "");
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

/**
 * The jobs offered as presets and by "ensure default jobs". Binaries are
 * absolute because cron runs with PATH=/usr/bin:/bin, which does not include
 * Homebrew.
 */
export function presetJobs() {
  const folder = path.resolve(SCAN_ROOT);
  const quoted = (name) => bashSingleQuote(path.join(folder, name));
  return [
    {
      title: "Nightly definition update",
      desc: "Every day at 2:15 AM",
      schedule: "15 2 * * *",
      command: `${bashSingleQuote(freshclamBin())} --stdout >> ${quoted("freshclam-cron.log")} 2>&1`,
      comment: "ClamAV Control: nightly definitions",
    },
    {
      title: "Weekly scan folder check",
      desc: "Sundays at 3:30 AM",
      schedule: "30 3 * * 0",
      command: `${bashSingleQuote(clamdscanBin())} --fdpass -v ${bashSingleQuote(folder)} >> ${quoted("scheduled-scan.log")} 2>&1`,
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

router.use("/api/cron", (_req, res, next) => {
  if (process.platform !== "win32") return next();
  res.status(501).json({
    ok: false,
    error: "Cron is not available on Windows. Use Task Scheduler or run the app on Linux/macOS.",
  });
});

router.post("/api/cron/ensure-defaults", async (_req, res) => {
  await fs.mkdir(SCAN_ROOT, { recursive: true });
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
  res.json({ user: CRON_USER, jobs: parseJobs(raw), raw, presets: presetJobs() });
});

router.post("/api/cron", async (req, res) => {
  const job = req.body ?? {};
  const error = validateJob(job);
  if (error) return res.status(400).json({ error });
  await updateCrontab((current) => appendJob(current, job));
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
