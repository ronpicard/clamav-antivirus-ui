import crypto from "node:crypto";
import fsSync from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { runCmd } from "../shared/exec.js";
import { clamscanBin, QUARANTINE_DIR } from "../shared/environment.js";
import { spawnTracked } from "../shared/child-processes.js";
import { isInside, realPath, withoutNestedPaths } from "../shared/paths.js";
import { createAsyncRouter } from "../shared/async-router.js";
import { databaseArgs } from "./clamscan-args.js";
import { recordQuarantined } from "./quarantine-records.js";
import { parseScanOutputLine } from "./scan-output.js";
import { getSettings, isExcluded, onSettingsChange } from "./settings.js";

export const router = createAsyncRouter();

const EVENT_RING_SIZE = 200;
const SCAN_CONCURRENCY = 2;
const SCAN_TIMEOUT_MS = 60_000;
/** Wait for a file to stop changing, so a download is scanned once, when complete. */
const SETTLE_MS = 500;
const TRUST_RESTORED_MS = 60_000;

const SKIPPED_EXTENSIONS = new Set([".log", ".tmp", ".swp", ".lock", ".pid", ".sock"]);
const SKIPPED_DIRS = ["/proc", "/sys", "/dev"];
/** Folders clamscan unpacks archives into; scanning those would never end. */
const CLAMSCAN_TEMP = /-scantemp\.|(^|[\\/])clamav-[0-9a-f]{16,}/;

const monitor = {
  running: false,
  method: null, // "fswatch" | "inotifywait" | "node-fswatch"
  watchedDirs: [],
  filesScanned: 0,
  threatsFound: 0,
  lastEvent: null,
  events: [],
  startedAt: null,
  error: null,
};

/** The active backend: `{ close() }`. Late events from a previous one are ignored. */
let watcher = null;
let draining = false;
const queue = new Set();
const settling = new Map();
const sseClients = new Set();
/** sha256 → expiry, for files the user has just taken out of quarantine. */
const trusted = new Map();

function sendToClients(payload) {
  for (const client of sseClients) {
    try {
      client.write(`data: ${JSON.stringify(payload)}\n\n`);
    } catch {
      /* client went away; its close handler removes it */
    }
  }
}

function pushEvent(event) {
  const stamped = { file: null, detail: null, ts: Date.now(), ...event };
  monitor.events.push(stamped);
  if (monitor.events.length > EVENT_RING_SIZE) monitor.events.shift();
  monitor.lastEvent = stamped;
  sendToClients({
    ...stamped,
    filesScanned: monitor.filesScanned,
    threatsFound: monitor.threatsFound,
  });
}

export function rtSnapshot() {
  const { events: _events, ...snapshot } = monitor;
  return snapshot;
}

async function hashFile(filePath) {
  const hash = crypto.createHash("sha256");
  for await (const chunk of fsSync.createReadStream(filePath)) hash.update(chunk);
  return hash.digest("hex");
}

/**
 * Don't re-quarantine a file the user is restoring. Matched by content, since
 * the restored copy may get a new name and modification time.
 */
export async function trustRestoredFile(filePath) {
  if (!monitor.running) return;
  trusted.set(await hashFile(filePath), Date.now() + TRUST_RESTORED_MS);
}

async function isTrusted(filePath) {
  for (const [hash, expiry] of trusted) {
    if (expiry < Date.now()) trusted.delete(hash);
  }
  return trusted.size > 0 && trusted.has(await hashFile(filePath));
}

/** Map a finished clamscan run to an event status; file names never decide it. */
export function classifyRealtimeResult({ code, stdout, stderr }) {
  if (code === 0) return { status: "clean", detail: null };
  if (code === 1) {
    const found = stdout
      .split(/\r?\n/)
      .map(parseScanOutputLine)
      .find((line) => line?.kind === "found");
    return { status: "threat", detail: found?.detail.replace(/ FOUND$/, "") ?? "Threat detected" };
  }
  if (/ENOENT/.test(stderr)) return { status: "error", detail: "clamscan not found" };
  return { status: "error", detail: `exit ${code}: ${(stderr || stdout).trim().slice(0, 200)}` };
}

async function scanFile(filePath) {
  const stat = await fs.stat(filePath).catch(() => null);
  if (!stat?.isFile() || stat.size === 0) return;
  if (await isTrusted(filePath).catch(() => false)) {
    const detail = `${path.basename(filePath)} was restored from quarantine, so it was not rescanned`;
    pushEvent({ file: filePath, status: "info", detail });
    return;
  }

  let result;
  try {
    await fs.mkdir(QUARANTINE_DIR, { recursive: true });
    const args = ["-v", "--stdout", "--no-summary", `--move=${QUARANTINE_DIR}`, ...databaseArgs(), filePath];
    const run = await runCmd(clamscanBin(), args, { timeout: SCAN_TIMEOUT_MS });
    result = classifyRealtimeResult(run);
    const moved = run.stdout.split(/\r?\n/).map(parseScanOutputLine).find((line) => line?.kind === "moved");
    if (moved) await recordQuarantined([{ quarantinedAs: moved.detail, threat: result.detail, file: filePath }]);
  } catch (error) {
    result = { status: "error", detail: String(error).slice(0, 200) };
  }
  if (result.status !== "error") monitor.filesScanned++;
  if (result.status === "threat") monitor.threatsFound++;
  pushEvent({ file: filePath, ...result });
}

async function drainQueue() {
  if (draining) return;
  draining = true;
  try {
    while (queue.size > 0) {
      const batch = [...queue].slice(0, SCAN_CONCURRENCY);
      for (const file of batch) queue.delete(file);
      await Promise.all(batch.map(scanFile));
    }
  } finally {
    draining = false;
  }
}

export function shouldSkipRealtimePath(filePath) {
  return (
    SKIPPED_EXTENSIONS.has(path.extname(filePath).toLowerCase()) ||
    CLAMSCAN_TEMP.test(filePath) ||
    path.basename(filePath).startsWith(".clamav-gui-") ||
    isExcluded(filePath) ||
    [QUARANTINE_DIR, realPath(QUARANTINE_DIR), ...SKIPPED_DIRS].some((dir) => isInside(dir, filePath))
  );
}

/** Queue a file once it has been quiet for SETTLE_MS; repeated events restart the wait. */
function fileChanged(filePath) {
  if (!monitor.running || shouldSkipRealtimePath(filePath)) return;
  clearTimeout(settling.get(filePath));
  const timer = setTimeout(() => {
    settling.delete(filePath);
    queue.add(filePath);
    void drainQueue();
  }, SETTLE_MS);
  settling.set(filePath, timer);
}

function defaultWatchDirs() {
  const home = os.homedir();
  const dirs = ["Downloads", "Documents", "Desktop"].map((name) => path.join(home, name));
  if (process.platform === "darwin") dirs.push(path.join(home, "Applications"));
  dirs.push(process.platform === "win32" ? os.tmpdir() : "/tmp");
  return dirs.filter(isDirectory);
}

function watchDirs() {
  const chosen = getSettings().watchedFolders?.filter(isDirectory) ?? [];
  return chosen.length ? chosen : defaultWatchDirs();
}

function isDirectory(dir) {
  return fsSync.statSync(dir, { throwIfNoEntry: false })?.isDirectory() ?? false;
}

function firstExisting(paths) {
  return paths.find((candidate) => fsSync.existsSync(candidate));
}

/** A backend that prints one changed path per line. */
function watchWithTool(bin, args) {
  const child = spawnTracked(bin, args, { stdio: ["ignore", "pipe", "ignore"] });
  const handle = { close: () => child.kill("SIGTERM") };
  let pending = "";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    if (watcher !== handle) return;
    const lines = (pending + chunk).split("\n");
    pending = lines.pop();
    for (const line of lines) if (line) fileChanged(line);
  });
  const fail = (reason) => {
    // A watcher that was stopped on purpose, or already replaced, is not a failure.
    if (watcher !== handle) return;
    stop(`${path.basename(bin)} ${reason}`);
  };
  child.on("error", (error) => fail(`error: ${error.message}`));
  child.on("exit", (code) => fail(`exited unexpectedly (code ${code})`));
  return handle;
}

function watchWithNode(dirs) {
  const watchers = [];
  for (const dir of dirs) {
    try {
      const w = fsSync.watch(dir, { recursive: true }, (_type, name) => {
        if (name) fileChanged(path.join(dir, name));
      });
      // Without a listener, a watched folder being deleted would crash the helper.
      w.on("error", () => w.close());
      watchers.push(w);
    } catch {
      /* this folder can't be watched; the others still can */
    }
  }
  return watchers.length ? { close: () => watchers.forEach((w) => w.close()) } : null;
}

function openWatcher(dirs) {
  if (process.platform === "darwin") {
    const bin = firstExisting(["/opt/homebrew/bin/fswatch", "/usr/local/bin/fswatch"]);
    const events = ["Created", "Updated", "MovedTo", "Renamed"].flatMap((name) => ["--event", name]);
    if (bin) return { method: "fswatch", handle: watchWithTool(bin, ["--recursive", ...events, ...dirs]) };
  }
  if (process.platform === "linux") {
    const bin = firstExisting(["/usr/bin/inotifywait", "/usr/local/bin/inotifywait"]);
    const args = ["-m", "-r", "-e", "create,close_write,moved_to", "--format", "%w%f", ...dirs];
    if (bin) return { method: "inotifywait", handle: watchWithTool(bin, args) };
  }
  return { method: "node-fswatch", handle: watchWithNode(dirs) };
}

function start(requestedDirs) {
  if (monitor.running) return { ok: false, error: "Already running" };
  const dirs = withoutNestedPaths((requestedDirs ?? watchDirs()).map(realPath));
  if (!dirs.length) return { ok: false, error: "No valid directories to watch" };
  const { method, handle } = openWatcher(dirs);
  if (!handle) return { ok: false, error: "No file watching backend available" };

  watcher = handle;
  Object.assign(monitor, {
    running: true,
    method,
    watchedDirs: dirs,
    filesScanned: 0,
    threatsFound: 0,
    events: [],
    startedAt: Date.now(),
    error: null,
  });
  pushEvent({ status: "info", detail: `Started watching ${dirs.length} folder${dirs.length === 1 ? "" : "s"}` });
  return { ok: true, method, dirs };
}

/** Stop watching. `error` is set when the backend failed rather than the user stopping it. */
function stop(error = null) {
  if (!monitor.running) return { ok: false, error: "Not running" };
  const closing = watcher;
  watcher = null;
  closing.close();
  for (const timer of settling.values()) clearTimeout(timer);
  settling.clear();
  queue.clear();
  monitor.running = false;
  monitor.error = error;
  pushEvent({
    status: error ? "error" : "info",
    detail: error ? `Real-time monitoring stopped: ${error}` : "Real-time monitoring stopped",
  });
  sendToClients({ type: "stopped" });
  for (const client of sseClients) client.end();
  sseClients.clear();
  return { ok: true };
}

onSettingsChange((next, previous) => {
  const changed = JSON.stringify(next.watchedFolders) !== JSON.stringify(previous.watchedFolders);
  if (!changed || !monitor.running) return;
  stop();
  start();
});

router.get("/api/realtime/status", (_req, res) => {
  res.json({ ...rtSnapshot(), folders: watchDirs() });
});

router.post("/api/realtime/start", (req, res) => {
  const dirs = req.body?.dirs;
  if (dirs === undefined || dirs === null) return res.json(start());
  const valid =
    Array.isArray(dirs) &&
    dirs.length > 0 &&
    dirs.every((dir) => typeof dir === "string" && path.isAbsolute(dir) && isDirectory(dir));
  if (!valid) {
    return res.status(400).json({ ok: false, error: "dirs must be absolute paths of existing folders" });
  }
  res.json(start(dirs));
});

router.post("/api/realtime/stop", (_req, res) => {
  res.json(stop());
});

router.get("/api/realtime/events", (_req, res) => {
  res.json({ events: monitor.events });
});

router.get("/api/realtime/stream", (_req, res) => {
  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });
  res.write(`data: ${JSON.stringify({ type: "snapshot", ...rtSnapshot() })}\n\n`);
  sseClients.add(res);
  res.on("close", () => sseClients.delete(res));
});
