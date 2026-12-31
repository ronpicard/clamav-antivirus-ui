import os from "node:os";
import fs from "node:fs/promises";
import path from "node:path";
import { spawn } from "node:child_process";
import { execFileAsync } from "../shared/exec.js";
import { SAFE_CWD, SCAN_ROOT } from "../shared/environment.js";
import { createAsyncRouter } from "../shared/async-router.js";

export const router = createAsyncRouter();

const CRON_USER = process.env.CRON_USER || os.userInfo().username;

function crontabArgv(rest) {
  const isRoot = typeof process.getuid === "function" && process.getuid() === 0;
  if (isRoot) {
    return ["-u", CRON_USER, ...rest];
  }
  return [...rest];
}

function cronUnsupported(res) {
  return res.status(501).json({
    error: "Cron is not available on Windows. Use Task Scheduler or run the app on Linux/macOS.",
  });
}

function jobLineIndices(lines) {
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].trim();
    if (t && !t.startsWith("#")) out.push(i);
  }
  return out;
}

async function readCrontabRaw() {
  try {
    const r = await execFileAsync("crontab", crontabArgv(["-l"]), {
      maxBuffer: 2 * 1024 * 1024,
      cwd: SAFE_CWD,
    });
    return r.stdout || "";
  } catch (e) {
    if (e.code === 1 && (!e.stdout || String(e.stdout).trim() === "")) return "";
    throw e;
  }
}

async function writeCrontabRaw(nextText) {
  const next = nextText.endsWith("\n") || nextText === "" ? nextText : `${nextText}\n`;
  const finalCrontab = next === "" ? "\n" : next;
  const child = spawn("crontab", crontabArgv(["-"]), { cwd: SAFE_CWD, stdio: ["pipe", "pipe", "pipe"] });
  child.stdin.write(finalCrontab);
  child.stdin.end();
  let err = "";
  child.stderr.on("data", (d) => {
    err += d.toString();
  });
  await new Promise((resolve, reject) => {
    child.on("error", reject);
    child.on("close", (c) => (c === 0 ? resolve() : reject(new Error(err || `exit ${c}`))));
  });
}

/** Same defaults as Schedules tab presets; skips any job whose marker comment already exists. */
async function ensureDefaultClamavCronJobs() {
  if (process.platform === "win32") {
    return { ok: true, skipped: true, added: [], detail: "Cron is not used on Windows" };
  }
  await fs.mkdir(SCAN_ROOT, { recursive: true });
  const base = path.resolve(SCAN_ROOT).replace(/[/\\]+$/, "");
  const freshLog = path.join(base, "freshclam-cron.log");
  const scanLog = path.join(base, "scheduled-scan.log");
  const jobs = [
    {
      marker: "ClamAV Control: nightly definitions",
      schedule: "15 2 * * *",
      command: `freshclam --foreground --stdout >> ${JSON.stringify(freshLog)} 2>&1`,
      comment: "ClamAV Control: nightly definitions",
    },
    {
      marker: "ClamAV Control: weekly scan",
      schedule: "30 3 * * 0",
      command: `clamdscan --fdpass -v ${JSON.stringify(base)} >> ${JSON.stringify(scanLog)} 2>&1 || true`,
      comment: "ClamAV Control: weekly scan",
    },
  ];
  let current = await readCrontabRaw();
  const added = [];
  for (const job of jobs) {
    if (current.includes(job.marker)) continue;
    const prefix = `# ${job.comment}\n`;
    const line = `${prefix}${job.schedule} ${job.command}\n`;
    current = current.endsWith("\n") || current === "" ? current + line : `${current}\n${line}`;
    added.push(job.marker);
  }
  if (added.length === 0) {
    return { ok: true, skipped: false, added: [], detail: "Default jobs already in crontab" };
  }
  await writeCrontabRaw(current);
  return { ok: true, skipped: false, added, detail: `Added ${added.length} cron job(s)` };
}

router.post("/api/cron/ensure-defaults", async (_req, res) => {
  try {
    const out = await ensureDefaultClamavCronJobs();
    res.json(out);
  } catch (e) {
    res.status(500).json({ ok: false, error: String(e.message || e), added: [] });
  }
});

router.get("/api/cron", async (_req, res) => {
  if (process.platform === "win32") {
    return cronUnsupported(res);
  }
  try {
    const { stdout, stderr } = await execFileAsync("crontab", crontabArgv(["-l"]), {
      maxBuffer: 2 * 1024 * 1024,
      cwd: SAFE_CWD,
    });
    const lines = stdout.split("\n");
    const indices = jobLineIndices(lines);
    const jobs = indices.map((lineIdx, id) => ({
      id,
      line: lines[lineIdx],
      lineIndex: lineIdx,
    }));
    res.json({ user: CRON_USER, jobs, raw: stdout, stderr: stderr || "" });
  } catch (e) {
    if (e.code === 1 && (!e.stdout || String(e.stdout).trim() === "")) {
      return res.json({ user: CRON_USER, jobs: [], raw: "", stderr: "" });
    }
    res.status(500).json({ error: String(e.message || e), stderr: e.stderr });
  }
});

router.post("/api/cron", async (req, res) => {
  if (process.platform === "win32") {
    return cronUnsupported(res);
  }
  const { schedule, command, comment } = req.body || {};
  if (typeof schedule !== "string" || typeof command !== "string") {
    return res.status(400).json({ error: "schedule and command are required strings" });
  }
  // A crontab is line-oriented: a newline in any field would inject additional
  // crontab entries (e.g. a second, hidden job). Reject control characters
  // outright rather than trying to sanitize them.
  if (/[\r\n]/.test(schedule) || /[\r\n]/.test(command)) {
    return res.status(400).json({ error: "schedule and command must not contain newlines" });
  }
  if (typeof comment === "string" && /[\r\n]/.test(comment)) {
    return res.status(400).json({ error: "comment must not contain newlines" });
  }
  if (!/^\S+\s+\S+\s+\S+\s+\S+\s+\S+/.test(schedule.trim())) {
    return res.status(400).json({ error: "schedule must be five cron fields (minute hour dom month dow)" });
  }
  let current = "";
  try {
    const r = await execFileAsync("crontab", crontabArgv(["-l"]), { maxBuffer: 2 * 1024 * 1024, cwd: SAFE_CWD });
    current = r.stdout || "";
  } catch {
    current = "";
  }
  const prefix = comment ? `# ${String(comment).replace(/\n/g, " ")}\n` : "";
  const line = `${prefix}${schedule.trim()} ${command.trim()}\n`;
  const next = current.endsWith("\n") || current === "" ? current + line : `${current}\n${line}`;
  const child = spawn("crontab", crontabArgv(["-"]), { cwd: SAFE_CWD, stdio: ["pipe", "pipe", "pipe"] });
  child.stdin.write(next);
  child.stdin.end();
  let err = "";
  child.stderr.on("data", (d) => {
    err += d.toString();
  });
  await new Promise((resolve, reject) => {
    child.on("error", reject);
    child.on("close", (c) => (c === 0 ? resolve() : reject(new Error(err || `exit ${c}`))));
  });
  res.json({ ok: true });
});

router.delete("/api/cron/:id", async (req, res) => {
  if (process.platform === "win32") {
    return cronUnsupported(res);
  }
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 0) {
    return res.status(400).json({ error: "Invalid job id" });
  }
  let raw = "";
  try {
    const r = await execFileAsync("crontab", crontabArgv(["-l"]), { maxBuffer: 2 * 1024 * 1024, cwd: SAFE_CWD });
    raw = r.stdout || "";
  } catch {
    return res.status(404).json({ error: "No crontab" });
  }
  const lines = raw.split("\n");
  const indices = jobLineIndices(lines);
  const lineIdx = indices[id];
  if (lineIdx === undefined) return res.status(404).json({ error: "Job not found" });

  let removeStart = lineIdx;
  let removeCount = 1;
  if (lineIdx > 0) {
    const prev = lines[lineIdx - 1].trim();
    if (prev.startsWith("#") && !/^#(PATH|MAIL|SHELL)=/i.test(prev)) {
      removeStart = lineIdx - 1;
      removeCount = 2;
    }
  }
  lines.splice(removeStart, removeCount);
  const next = lines.join("\n");
  const finalCrontab = next === "" ? "\n" : next.endsWith("\n") ? next : `${next}\n`;
  const child = spawn("crontab", crontabArgv(["-"]), { cwd: SAFE_CWD, stdio: ["pipe", "pipe", "pipe"] });
  child.stdin.write(finalCrontab);
  child.stdin.end();
  let err = "";
  child.stderr.on("data", (d) => {
    err += d.toString();
  });
  await new Promise((resolve, reject) => {
    child.on("error", reject);
    child.on("close", (c) => (c === 0 ? resolve() : reject(new Error(err || `exit ${c}`))));
  });
  res.json({ ok: true });
});
