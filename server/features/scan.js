import path from "node:path";
import fs from "node:fs/promises";
import crypto from "node:crypto";
import { clamscanBin, QUARANTINE_DIR, SCAN_ROOT } from "../shared/environment.js";
import { spawnTracked } from "../shared/child-processes.js";
import { definitionsStatus } from "./definitions.js";
import { databaseArgs, exclusionArgs } from "./clamscan-args.js";
import { recordQuarantined } from "./quarantine-records.js";
import { computeScanProgressDetails } from "./scan-progress.js";
import { sseWrite, tailString } from "../shared/sse.js";
import { parseScanOutputLine } from "./scan-output.js";
import { countScanTargets, resolveScanRequest, scanTargetLabel } from "./scan-targets.js";
import { createAsyncRouter } from "../shared/async-router.js";

export const router = createAsyncRouter();

const HISTORY_FILE = path.join(SCAN_ROOT, ".clamav-gui-scan-history.json");

const SCAN_HISTORY_MAX = 80;

const scanSessions = new Map();

/** clamscan arguments for a live session: recursive, one output line per file. */
function buildClamscanArgs(targets) {
  return [
    "-r",
    "-v",
    "--stdout",
    ...databaseArgs(),
    ...exclusionArgs(),
    `--move=${QUARANTINE_DIR}`,
    ...targets,
  ];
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
    startedAt: session.startedAt,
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
    quarantinedCount: session.quarantinedCount,
    skippedCount: session.skippedCount,
    threats: session.threats,
    scanLines: session.scanLines.slice(-200),
    stdoutTail: tailString(session.output, 8000),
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
const THREATS_MAX = 1000;
/** A full-system scan prints hundreds of megabytes; only the end is ever shown. */
const OUTPUT_TAIL_CHARS = 12_000;
const STATE_PUSH_INTERVAL_MS = 75;

function handleScanLine(session, line) {
  if (/^(LibClamAV )?Error:/i.test(line)) session.lastError = line.trim();
  const parsed = parseScanOutputLine(line);
  if (!parsed) return;
  if (parsed.kind === "scanning") {
    session.currentFile = parsed.filePath;
  } else if (parsed.kind === "moved") {
    session.quarantinedCount++;
    // ClamAV may print a resolved path here, so fall back to the latest finding.
    const waiting = session.threats.filter((threat) => !threat.quarantinedAs);
    const threat = waiting.find((t) => t.file === parsed.filePath) ?? waiting.at(-1);
    if (threat) threat.quarantinedAs = parsed.detail;
  } else {
    session.filesScanned++;
    session.currentFile = parsed.filePath;
    session.scanLines.push({
      file: parsed.filePath,
      status: parsed.kind,
      detail: parsed.detail || null,
    });
    if (session.scanLines.length > SCAN_LOG_MAX) session.scanLines.shift();
  }
  if (parsed.kind === "skip") session.skippedCount++;
  if (parsed.kind === "found") {
    session.infectedCount++;
    if (session.threats.length < THREATS_MAX) {
      session.threats.push({
        file: parsed.filePath,
        threat: parsed.detail.replace(/ FOUND$/, ""),
        quarantinedAs: null,
      });
    }
  }
  const now = Date.now();
  if (parsed.kind === "found" || now - session.lastSsePush >= STATE_PUSH_INTERVAL_MS) {
    session.lastSsePush = now;
    pushScanState(session);
  }
}

/**
 * Feed one output stream to the session line by line. stdout and stderr each
 * need their own buffer, or a half-written line of one is glued to the other.
 */
function followScanOutput(session, stream) {
  let pending = "";
  stream.setEncoding("utf8");
  stream.on("data", (chunk) => {
    session.output = (session.output + chunk).slice(-OUTPUT_TAIL_CHARS);
    const lines = (pending + chunk).split(/\r?\n/);
    pending = lines.pop();
    for (const line of lines) handleScanLine(session, line);
  });
  stream.on("end", () => handleScanLine(session, pending));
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
    quarantinedCount: session.quarantinedCount,
    skippedCount: session.skippedCount,
    infected: !!session.infected,
    spawnError: session.spawnError || null,
    threats: session.threats.slice(0, 200),
    logTail: tailString(session.output, OUTPUT_TAIL_CHARS),
  };
  try {
    await recordQuarantined(session.threats.filter((threat) => threat.quarantinedAs));
    await appendHistoryEntry(entry);
  } catch (e) {
    console.error("scan history write failed", e);
  }
  // Kept for clients that connect, or reconnect, after the scan has ended.
  session.result = {
    ...buildScanStatePayload(session),
    type: "done",
    exitCode: session.exitCode,
    exitSignal: session.exitSignal,
    spawnError: session.spawnError,
    endedAt,
  };
  broadcastScan(session, session.result);
  for (const client of session.sseClients) client.end();
  session.sseClients.clear();
  const t = setTimeout(() => scanSessions.delete(session.id), 120_000);
  t.unref?.();
}

/** Turn how clamscan ended into the session's final status. */
async function concludeScan(session) {
  session.infected = session.infectedCount > 0;
  if (session.cancelRequested || session.exitSignal === "SIGTERM") {
    session.status = "cancelled";
    return;
  }
  // Exit 2 means "some errors occurred", which a single unreadable file is
  // enough to cause. It is only a failure when nothing could be scanned.
  const scannedWithErrors = session.exitCode === 2 && session.filesScanned > session.skippedCount;
  if (session.exitCode === 0 || session.exitCode === 1 || scannedWithErrors) {
    session.status = "completed";
    return;
  }
  session.status = "error";
  if (session.spawnError?.includes("ENOENT")) {
    session.spawnError = "clamscan binary not found. Is ClamAV installed?";
  } else if ((await definitionsStatus()).installed === false) {
    session.spawnError = "No virus definitions are installed. Download them from the Overview page.";
  } else {
    session.spawnError ??= `clamscan exited with code ${session.exitCode}. ${session.lastError ?? ""}`.trim();
  }
}

async function runScanSession(scanId) {
  const session = scanSessions.get(scanId);
  if (!session) return;

  session.status = "preparing";
  pushScanState(session);

  try {
    const { total, partial } = await countScanTargets(
      session.targets,
      () => session.cancelRequested,
    );
    session.totalFiles = total;
    session.countPartial = partial;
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

  await fs.mkdir(QUARANTINE_DIR, { recursive: true });
  const child = spawnTracked(clamscanBin(), buildClamscanArgs(session.targets));
  session.child = child;
  followScanOutput(session, child.stdout);
  followScanOutput(session, child.stderr);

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
  await concludeScan(session);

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
  if (session.result) {
    sseWrite(res, session.result);
    return res.end();
  }
  session.sseClients.add(res);
  sseWrite(res, buildScanStatePayload(session));
  const keepalive = setInterval(() => {
    try {
      res.write(": keepalive\n\n");
    } catch {
      clearInterval(keepalive);
    }
  }, 25_000);
  res.on("close", () => {
    clearInterval(keepalive);
    session.sseClients.delete(res);
  });
});

const activeSession = () => [...scanSessions.values()].find((session) => !session.result) ?? null;

/** Lets a reloaded window pick up the scan that is still running. */
router.get("/api/scan/active", (_req, res) => {
  res.json({ scanId: activeSession()?.id ?? null });
});

router.post("/api/scan/start", async (req, res) => {
  const { target, targets, mode } = resolveScanRequest(req.body || {});
  if (!target || !targets || targets.length === 0) {
    return res.status(400).json({
      error:
        "Choose a file or folder inside your home folder.",
    });
  }
  for (const t of targets) {
    try {
      await fs.access(t);
    } catch {
      return res.status(404).json({ error: `Path not found: ${t}` });
    }
  }
  if (activeSession()) return res.status(409).json({ error: "A scan is already running." });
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
    quarantinedCount: 0,
    skippedCount: 0,
    currentFile: "",
    sseClients: new Set(),
    output: "",
    threats: [],
    scanLines: [],
    startedAt: Date.now(),
    cancelRequested: false,
    lastError: null,
    spawnError: null,
    result: null,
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

// POST rather than DELETE on /api/scan/history, which the desktop shell serves itself.
router.post("/api/scan/history/clear", async (_req, res) => {
  await fs.rm(HISTORY_FILE, { force: true });
  res.json({ ok: true });
});
