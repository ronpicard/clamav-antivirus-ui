import path from "node:path";
import fsSync from "node:fs";
import fs from "node:fs/promises";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import {
  CLAMDSCAN_BIN,
  CLAMDSCAN_PASS_FLAG,
  CLAMD_CONF,
  CLAMSCAN_BIN,
  QUARANTINE_DIR,
  SAFE_CWD,
  SCAN_ROOT,
} from "../shared/environment.js";
import { readFileSafeSync } from "../shared/files.js";
import { computeScanProgressDetails } from "./scan-progress.js";
import { sseWrite, tailString } from "../shared/sse.js";
import { parseScanOutputLine } from "./scan-output.js";
import { countScanTargets, resolveScanRequest, scanTargetLabel } from "./scan-targets.js";
import { runCmd } from "../shared/exec.js";
import { createAsyncRouter } from "../shared/async-router.js";

export const router = createAsyncRouter();

const HISTORY_FILE = path.join(SCAN_ROOT, ".clamav-gui-scan-history.json");

const SCAN_HISTORY_MAX = 80;

const scanSessions = new Map();

/** Build clamdscan args for one-shot scanning (non-streaming). */
async function buildClamdscanScanArgs(targetPath) {
  if (fsSync.existsSync(CLAMD_CONF)) {
    return ["--config-file", CLAMD_CONF, CLAMDSCAN_PASS_FLAG, "-v", targetPath];
  }
  return [CLAMDSCAN_PASS_FLAG, "-v", targetPath];
}

/** Build clamscan args for streaming per-file output in live scan sessions. */
function buildClamscanArgs(targets) {
  const paths = Array.isArray(targets) ? targets : [targets];
  const args = ["-r", "-v", "--stdout"];
  if (fsSync.existsSync(CLAMD_CONF)) {
    const r = readFileSafeSync(CLAMD_CONF);
    if (r) {
      const dbMatch = r.match(/^\s*DatabaseDirectory\s+(.+)$/im);
      if (dbMatch) {
        const dbDir = dbMatch[1].trim();
        if (fsSync.existsSync(dbDir)) args.push("--database", dbDir);
      }
    }
  }
  try { fsSync.mkdirSync(QUARANTINE_DIR, { recursive: true }); } catch { /* ignore */ }
  // Don't descend into the quarantine folder. It usually lives under a scanned
  // dir (~/Documents), so without this every scan re-detects already-quarantined
  // malware — inflating the infected count and having clamscan re-`--move` files
  // onto themselves. `--exclude-dir` takes a POSIX regex matched against each
  // directory path; anchor it to the (regex-escaped) quarantine path so it
  // excludes that folder and its subtree only.
  args.push(`--exclude-dir=^${regexEscape(QUARANTINE_DIR)}`);
  args.push(`--move=${QUARANTINE_DIR}`);
  args.push(...paths);
  return args;
}

function regexEscape(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function buildScanStatePayload(session) {
  const { progress, etaSeconds, filesPerSecond, etaConfidence } = computeScanProgressDetails(session);
  session.lastProgress = progress;
  return {
    type: "state",
    scanId: session.id,
    status: session.status,
    mode: session.mode,
    targetLabel: session.targetLabel,
    targetPath: session.targetPath,
    filesScanned: session.filesScanned,
    totalFiles: session.totalFiles,
    countPartial: session.countPartial,
    progress,
    progressExact: !!(session.totalFiles && !session.countPartial),
    etaSeconds,
    etaConfidence,
    filesPerSecond,
    currentFile: session.currentFile,
    infectedCount: session.infectedCount,
    scanLines: session.scanLines.slice(-200),
    stdoutTail: tailString(session.stdout + session.stderr, 8000),
  };
}

function broadcastScan(session, obj) {
  for (const res of session.sseClients) {
    try {
      sseWrite(res, obj);
    } catch {
      /* closed */
    }
  }
}

function pushScanState(session) {
  broadcastScan(session, buildScanStatePayload(session));
}

async function readHistoryFile() {
  try {
    const raw = await fs.readFile(HISTORY_FILE, "utf8");
    const j = JSON.parse(raw);
    return Array.isArray(j) ? j : [];
  } catch {
    return [];
  }
}

async function appendHistoryEntry(entry) {
  const prev = await readHistoryFile();
  prev.unshift(entry);
  await fs.mkdir(SCAN_ROOT, { recursive: true });
  await fs.writeFile(HISTORY_FILE, JSON.stringify(prev.slice(0, SCAN_HISTORY_MAX), null, 2), "utf8");
}

const SCAN_LOG_MAX = 500;

function feedScanChunk(session, chunk) {
  session.lineBuf += chunk;
  const parts = session.lineBuf.split(/\r?\n/);
  session.lineBuf = parts.pop() || "";
  for (const line of parts) {
    const raw = line.trim();
    if (!raw) continue;
    const parsed = parseScanOutputLine(raw);
    if (parsed) {
      if (parsed.kind === "scanning") {
        session.currentFile = parsed.filePath;
      } else if (parsed.kind === "ok" || parsed.kind === "found" || parsed.kind === "skip") {
        session.filesScanned++;
        session.currentFile = parsed.filePath;
        session.scanLines.push({ file: parsed.filePath, status: parsed.kind, detail: parsed.detail || null });
      }
      if (parsed.kind === "found") {
        session.infectedCount++;
        session.findings.push(`${parsed.filePath}: ${parsed.detail}`);
      }
    }
    if (session.scanLines.length > SCAN_LOG_MAX) {
      session.scanLines = session.scanLines.slice(-SCAN_LOG_MAX);
    }
    const now = Date.now();
    const urgent = parsed?.kind === "found";
    if (urgent || now - (session.lastSsePush || 0) >= 75) {
      session.lastSsePush = now;
      pushScanState(session);
    }
  }
}

async function finishScanSession(session) {
  const endedAt = Date.now();
  const entry = {
    id: session.id,
    startedAt: session.startedAt,
    endedAt,
    mode: session.mode,
    targetLabel: session.targetLabel,
    targetPath: session.targetPath,
    status: session.status,
    exitCode: session.exitCode,
    exitSignal: session.exitSignal,
    filesScanned: session.filesScanned,
    infectedCount: session.infectedCount,
    infected: !!session.infected,
    spawnError: session.spawnError || null,
    findings: session.findings.slice(0, 200),
    logTail: tailString(session.stdout + session.stderr, 12_000),
  };
  try {
    await appendHistoryEntry(entry);
  } catch (e) {
    console.error("scan history write failed", e);
  }
  broadcastScan(session, {
    type: "done",
    ...buildScanStatePayload(session),
    exitCode: session.exitCode,
    exitSignal: session.exitSignal,
    spawnError: session.spawnError,
    findings: session.findings,
  });
  const t = setTimeout(() => scanSessions.delete(session.id), 120_000);
  t.unref?.();
}

async function runScanSession(scanId) {
  const session = scanSessions.get(scanId);
  if (!session) return;

  session.status = "preparing";
  pushScanState(session);

  try {
    let totalAll = 0;
    let partialAny = false;
    for (const t of session.targets) {
      const { total, partial } = await countScanTargets(t);
      totalAll += total;
      if (partial) partialAny = true;
    }
    session.totalFiles = totalAll;
    session.countPartial = partialAny;
    pushScanState(session);
  } catch {
    session.totalFiles = null;
    session.countPartial = true;
    pushScanState(session);
  }

  if (session.cancelRequested) {
    session.status = "cancelled";
    pushScanState(session);
    await finishScanSession(session);
    return;
  }

  session.status = "running";
  pushScanState(session);

  const scanArgs = buildClamscanArgs(session.targets);
  const child = spawn(CLAMSCAN_BIN, scanArgs, {
    cwd: SAFE_CWD,
    env: { ...process.env },
  });
  session.child = child;

  child.stdout?.on("data", (d) => {
    const s = d.toString();
    session.stdout += s;
    feedScanChunk(session, s);
  });
  child.stderr?.on("data", (d) => {
    const s = d.toString();
    session.stderr += s;
    feedScanChunk(session, s);
  });

  await new Promise((resolve) => {
    child.on("error", (e) => {
      session.spawnError = String(e.message || e);
      resolve();
    });
    child.on("close", (code, signal) => {
      session.exitCode = code;
      session.exitSignal = signal;
      resolve();
    });
  });

  session.child = null;
  if (session.lineBuf.trim()) {
    feedScanChunk(session, "\n");
  }

  if (session.cancelRequested || session.exitSignal === "SIGTERM") {
    session.status = "cancelled";
  } else if (session.spawnError) {
    session.status = "error";
    if (session.spawnError.includes("ENOENT")) {
      session.spawnError = "clamscan binary not found. Is ClamAV installed?";
    }
  } else if (session.exitCode === 0 || session.exitCode === 1) {
    session.status = "completed";
    session.infected = session.exitCode === 1;
  } else if (session.exitCode === 2) {
    session.status = "error";
    if (!session.spawnError) {
      session.spawnError = `Scanner error (exit 2). ${(session.stderr || "").slice(0, 300)}`;
    }
  } else {
    session.status = "error";
    if (!session.spawnError) {
      session.spawnError = `clamscan exited with code ${session.exitCode}. ${(session.stderr || "").slice(0, 300)}`;
    }
  }

  pushScanState(session);
  await finishScanSession(session);
}

router.get("/api/scan/stream", (req, res) => {
  const scanId = typeof req.query.id === "string" ? req.query.id : "";
  const session = scanSessions.get(scanId);
  if (!session) {
    return res.status(404).json({ error: "Scan not found" });
  }
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  if (typeof res.flushHeaders === "function") res.flushHeaders();
  session.sseClients.add(res);
  sseWrite(res, buildScanStatePayload(session));
  const keepalive = setInterval(() => {
    try {
      res.write(": keepalive\n\n");
    } catch {
      clearInterval(keepalive);
    }
  }, 25_000);
  req.on("close", () => {
    clearInterval(keepalive);
    session.sseClients.delete(res);
  });
});

router.post("/api/scan/start", async (req, res) => {
  const { target, targets, mode } = resolveScanRequest(req.body || {});
  if (!target || !targets || targets.length === 0) {
    return res.status(400).json({
      error:
        "Invalid path. Standard scan covers Downloads, Documents, Desktop. Custom: use an absolute path under your home directory.",
    });
  }
  for (const t of targets) {
    try {
      await fs.access(t);
    } catch {
      return res.status(404).json({ error: `Path not found: ${t}` });
    }
  }
  const scanId = crypto.randomUUID();
  const session = {
    id: scanId,
    mode,
    targets,
    targetPath: targets.join(", "),
    targetLabel: scanTargetLabel(mode, target),
    status: "queued",
    child: null,
    totalFiles: null,
    countPartial: false,
    filesScanned: 0,
    infectedCount: 0,
    currentFile: "",
    sseClients: new Set(),
    stdout: "",
    stderr: "",
    lineBuf: "",
    findings: [],
    scanLines: [],
    startedAt: Date.now(),
    cancelRequested: false,
    spawnError: null,
    exitCode: null,
    exitSignal: null,
    infected: false,
    lastProgress: 0,
    lastSsePush: 0,
    progressSamples: [],
  };
  scanSessions.set(scanId, session);
  res.json({
    scanId,
    mode,
    targetPath: target,
    targetLabel: session.targetLabel,
  });
  runScanSession(scanId).catch(async (e) => {
    const s = scanSessions.get(scanId);
    if (!s) return;
    s.status = "error";
    s.spawnError = String(e.message || e);
    pushScanState(s);
    await finishScanSession(s);
  });
});

router.post("/api/scan/cancel", (req, res) => {
  const id = req.body?.id;
  if (typeof id !== "string" || !id) {
    return res.status(400).json({ error: "id is required" });
  }
  const session = scanSessions.get(id);
  if (!session) {
    return res.status(404).json({ error: "Scan not found" });
  }
  session.cancelRequested = true;
  if (session.child) {
    try {
      session.child.kill("SIGTERM");
    } catch {
      /* ignore */
    }
  }
  res.json({ ok: true });
});

router.get("/api/scan/history", async (_req, res) => {
  try {
    const items = await readHistoryFile();
    res.json({ items });
  } catch (e) {
    res.status(500).json({ error: String(e.message || e) });
  }
});

router.post("/api/scan", async (req, res) => {
  const { target, mode } = resolveScanRequest(req.body || {});
  if (!target) {
    return res.status(400).json({
      error:
        "Invalid path. Quick scan uses your scan folder. Custom: use a subpath there, or an absolute path under your home directory or scan folder.",
    });
  }
  try {
    await fs.access(target);
  } catch {
    return res.status(404).json({ error: "Path not found" });
  }
  try {
    const scanArgs = await buildClamdscanScanArgs(target);
    const { stdout, stderr, code } = await runCmd(CLAMDSCAN_BIN, scanArgs, {
      timeout: 3_600_000,
    });
    res.json({
      ok: code === 0 || code === 1,
      code,
      stdout,
      stderr,
      infected: code === 1,
      mode,
      target,
    });
  } catch (e) {
    const msg = String(e.message || e);
    const isEnoent = msg.includes("ENOENT") || msg.includes("not found");
    res.status(isEnoent ? 502 : 500).json({
      ok: false,
      error: isEnoent
        ? "clamdscan binary not found. Make sure ClamAV is installed."
        : `Scan failed: ${msg}`,
      mode,
      target,
    });
  }
});
