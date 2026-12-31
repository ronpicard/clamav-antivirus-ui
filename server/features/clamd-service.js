import fsSync from "node:fs";
import { readFileSafe } from "../shared/files.js";
import {
  CLAMDSCAN_BIN,
  CLAMDSCAN_PASS_FLAG,
  CLAMD_CONF,
  ELEVATE_SERVICES,
} from "../shared/environment.js";
import {
  SERVICE_CMD_TIMEOUT_MS,
  combineExecOutput,
  execQuick,
  execService,
  runCmd,
} from "../shared/exec.js";
import { resolveBrewPath, resolveHomebrewBin, runBrewDarwinFirstThenElevate } from "./homebrew.js";
import {
  BREW_RETRY_AFTER_PERMISSION_MS,
  isLikelyPermissionFailure,
  resolvePkexec,
  runWindowsElevatedCmdC,
} from "../shared/elevate.js";
import { logFromExecService, terminalLogEntry } from "../shared/terminal-log.js";
import { createAsyncRouter } from "../shared/async-router.js";

export const router = createAsyncRouter();

function parseClamdConfText(content) {
  const hints = { unixSocket: null, tcpHost: "127.0.0.1", tcpPort: null };
  if (!content) return hints;
  for (const line of content.split("\n")) {
    const t = line.replace(/#.*/, "").trim();
    if (!t) continue;
    let m = t.match(/^LocalSocket\s+(.+)$/i);
    if (m) hints.unixSocket = m[1].trim().replace(/^["']|["']$/g, "");
    m = t.match(/^TCPSocket\s+(\d+)/i);
    if (m) hints.tcpPort = Number(m[1]);
    m = t.match(/^TCPAddr\s+(\S+)/i);
    if (m) hints.tcpHost = m[1].trim();
  }
  return hints;
}

const DARWIN_CLAMD_SOCKET_CANDIDATES = [
  "/opt/homebrew/var/run/clamav/clamd.sock",
  "/opt/homebrew/var/run/clamav/clamd.ctl",
  "/usr/local/var/run/clamav/clamd.sock",
  "/usr/local/var/run/clamav/clamd.ctl",
  "/tmp/clamd.socket",
];

export async function parseClamdConnectionFromDisk() {
  const hints = { unixSocket: null, tcpHost: "127.0.0.1", tcpPort: null };
  const r = await readFileSafe(CLAMD_CONF);
  if (r.ok) Object.assign(hints, parseClamdConfText(r.content));
  if (process.platform === "darwin") {
    if (!hints.unixSocket || !fsSync.existsSync(hints.unixSocket)) {
      for (const p of DARWIN_CLAMD_SOCKET_CANDIDATES) {
        if (fsSync.existsSync(p)) {
          hints.unixSocket = p;
          break;
        }
      }
    }
  }
  return hints;
}

/** Ping clamd via clamdscan --ping. Try with --config-file first, then bare --fdpass. */
export async function tryClamdPing() {
  const attempts = [];

  if (fsSync.existsSync(CLAMD_CONF)) {
    attempts.push({
      args: ["--config-file", CLAMD_CONF, "--ping", "1"],
      label: `config:${CLAMD_CONF}`,
    });
  }
  attempts.push({ args: ["--ping", "1"], label: "default --ping" });
  const probeFile = process.platform === "win32"
    ? "NUL"
    : fsSync.existsSync("/usr/bin/true")
      ? "/usr/bin/true"
      : fsSync.existsSync("/bin/true")
        ? "/bin/true"
        : "/dev/null";
  attempts.push({ args: [CLAMDSCAN_PASS_FLAG, probeFile], label: `${CLAMDSCAN_PASS_FLAG} probe` });

  let last = "";
  for (const { args, label } of attempts) {
    const r = await runCmd(CLAMDSCAN_BIN, args, { timeout: 20_000 });
    const out = (r.stdout || "") + (r.stderr || "");
    if (r.code === 0 || /PONG|OK|Empty file/i.test(out)) {
      return { ok: true, method: label, detail: out.trim().slice(0, 300) };
    }
    last = out.trim().slice(0, 500) || `exit ${r.code}`;
  }
  return { ok: false, method: null, detail: last || "clamdscan could not reach clamd" };
}

export async function getClamdServiceState() {
  const pl = process.platform;
  if (pl === "linux") {
    for (const unit of ["clamav-daemon", "clamav-clamd", "clamd"]) {
      const st = await execQuick("systemctl", ["is-active", unit]);
      if (st.ok && st.stdout.trim() === "active") {
        return { running: true, unit, method: "systemd" };
      }
    }
    return { running: false, unit: null, method: "systemd" };
  }
  if (pl === "darwin") {
    let pg = await execQuick("pgrep", ["-x", "clamd"]);
    if (pg.ok && pg.stdout.trim()) {
      return { running: true, unit: "clamd", method: "pgrep -x" };
    }
    // Match only an executable named exactly `clamd`; a bare /clamd/ test also
    // hits the `clamdscan --ping` this same health check runs concurrently.
    pg = await execQuick("pgrep", ["-fl", "clamd"]);
    if (pg.ok && /^\s*\d+\s+(?:\S*\/)?clamd(?:\s|$)/m.test(pg.stdout || "")) {
      return { running: true, unit: "clamd", method: "pgrep" };
    }
    const brew = resolveHomebrewBin();
    const bl = await execQuick(brew, ["services", "list"]);
    if (bl.ok && /^\s*clamav\s+started\b/im.test(bl.stdout || "")) {
      return { running: true, unit: "clamav", method: "brew services" };
    }
    return { running: false, unit: null, method: "process" };
  }
  if (pl === "win32") {
    for (const name of ["ClamAV Scanner", "ClamD", "clamav-daemon"]) {
      const sc = await execQuick("sc", ["query", name]);
      if (sc.ok && /RUNNING/i.test(sc.stdout)) {
        return { running: true, unit: name, method: "sc" };
      }
    }
    return { running: false, unit: null, method: "sc" };
  }
  return { running: false, unit: null, method: "unknown" };
}

async function runClamdServiceAction(action) {
  if (!["start", "stop", "restart"].includes(action)) {
    return { ok: false, error: "Invalid action", terminalLogs: [] };
  }
  const pl = process.platform;
  if (pl === "linux") {
    const terminalLogs = [];
    const pk = await resolvePkexec();
    const attempts = [];
    for (const unit of ["clamav-daemon", "clamav-clamd", "clamd"]) {
      const rUser = await execService("systemctl", [action, unit]);
      terminalLogs.push(
        logFromExecService(`systemctl ${action} (${unit}, user)`, "systemctl", [action, unit], rUser),
      );
      if (rUser.ok) {
        return { ok: true, method: "systemctl (user)", unit, elevated: false, terminalLogs };
      }
      attempts.push(`user ${unit}: ${combineExecOutput(rUser) || "failed"}`);
      if (
        ELEVATE_SERVICES &&
        pk &&
        isLikelyPermissionFailure(combineExecOutput(rUser))
      ) {
        await new Promise((r) => setTimeout(r, BREW_RETRY_AFTER_PERMISSION_MS));
        const rPk = await execService(pk, ["systemctl", action, unit]);
        terminalLogs.push(
          logFromExecService(`pkexec systemctl ${action} (${unit})`, pk, ["systemctl", action, unit], rPk, {
            elevated: true,
          }),
        );
        if (rPk.ok) {
          return {
            ok: true,
            method: "pkexec systemctl (after permission failure — password prompt)",
            unit,
            elevated: true,
            terminalLogs,
          };
        }
        attempts.push(`pkexec ${unit}: ${combineExecOutput(rPk) || "failed"}`);
      }
    }
    const hint = !ELEVATE_SERVICES
      ? "Elevation is off (CLAMAV_GUI_NO_ELEVATE=1). Remove it to use pkexec, or run sudo systemctl … in a terminal."
      : pk
        ? "pkexec may have been canceled or polkit denied systemctl. Try: sudo systemctl start clamav-daemon"
        : "pkexec not found. Install policykit (pkexec) or run sudo systemctl … in a terminal.";
    return {
      ok: false,
      error: attempts.join("\n"),
      elevated: false,
      hint,
      terminalLogs,
    };
  }
  if (pl === "darwin") {
    const terminalLogs = [];
    const brewPath = (await resolveBrewPath()) || resolveHomebrewBin();
    const tryNames = ["clamav", "clamd"];
    let anyAdminRetry = false;

    const rb = async (args) => {
      const r = await runBrewDarwinFirstThenElevate(brewPath, args, { timeout: SERVICE_CMD_TIMEOUT_MS });
      if (Array.isArray(r.terminalLogs)) terminalLogs.push(...r.terminalLogs);
      if (r.brewUsedAdminRetry) anyAdminRetry = true;
      return r.code === 0;
    };

    if (action === "restart") {
      for (const name of tryNames) {
        if (await rb(["services", "restart", name])) {
          return {
            ok: true,
            method: anyAdminRetry ? "brew services restart (user then admin retry)" : "brew services restart (user)",
            unit: name,
            brew: brewPath,
            elevated: anyAdminRetry,
            terminalLogs,
          };
        }
      }
      for (const name of tryNames) {
        await rb(["services", "stop", name]);
      }
      for (const name of tryNames) {
        if (await rb(["services", "start", name])) {
          return {
            ok: true,
            method: anyAdminRetry ? "brew services stop+start (user then admin retry)" : "brew services stop+start (user)",
            unit: name,
            brew: brewPath,
            elevated: anyAdminRetry,
            terminalLogs,
          };
        }
      }
    } else {
      const brewCmd = action === "start" ? "start" : "stop";
      for (const name of tryNames) {
        if (await rb(["services", brewCmd, name])) {
          return {
            ok: true,
            method: anyAdminRetry ? `brew services ${brewCmd} (user then admin retry)` : `brew services ${brewCmd} (user)`,
            unit: name,
            brew: brewPath,
            elevated: anyAdminRetry,
            terminalLogs,
          };
        }
      }
    }

    return {
      ok: false,
      error: "brew services failed for clamav and clamd (including admin retry if a permission error triggered it).",
      brew: brewPath,
      elevated: anyAdminRetry,
      hint:
        "brew runs as your user first; wait for that attempt to finish. If macOS reported a permission problem, approve the one administrator dialog for a single retry. Do not use sudo brew as your default.",
      terminalLogs,
    };
  }
  if (pl === "win32") {
    const terminalLogs = [];
    const uac = async (cmdline) => {
      const r = await runWindowsElevatedCmdC(cmdline);
      terminalLogs.push(
        terminalLogEntry({
          label: `UAC (powershell RunAs): ${cmdline}`,
          argv: ["cmd", "/c", cmdline],
          stdout: r.stdout,
          stderr: r.stderr,
          code: r.ok ? 0 : 1,
          extra: { elevated: true },
        }),
      );
      return r;
    };
    const netCall = async (args, label) => {
      const r = await execService("net", args);
      terminalLogs.push(logFromExecService(label, "net", args, r));
      return r;
    };

    if (ELEVATE_SERVICES) {
      if (action === "restart") {
        await uac("net stop ClamD");
        let r = await uac("net start ClamD");
        if (r.ok) return { ok: true, method: "UAC + net", unit: "ClamD", elevated: true, terminalLogs };
        await uac('net stop "ClamAV Scanner"');
        r = await uac('net start "ClamAV Scanner"');
        if (r.ok) return { ok: true, method: "UAC + net", unit: "ClamAV Scanner", elevated: true, terminalLogs };
        return {
          ok: false,
          error: combineExecOutput(r) || "Elevated net restart failed for ClamD and ClamAV Scanner.",
          elevated: true,
          hint: "Approve the UAC prompt, or start the service from services.msc as Administrator.",
          terminalLogs,
        };
      }
      const net = action === "start" ? "start" : "stop";
      let r = await uac(`net ${net} ClamD`);
      if (r.ok) return { ok: true, method: "UAC + net", unit: "ClamD", elevated: true, terminalLogs };
      r = await uac(`net ${net} "ClamAV Scanner"`);
      if (r.ok) return { ok: true, method: "UAC + net", unit: "ClamAV Scanner", elevated: true, terminalLogs };
      return {
        ok: false,
        error: combineExecOutput(r) || "Elevated net command failed",
        elevated: true,
        hint: "Approve the UAC prompt. If the service name differs, use Services (services.msc).",
        terminalLogs,
      };
    }
    if (action === "restart") {
      await netCall(["stop", "ClamD"], "net stop ClamD");
      const b = await netCall(["start", "ClamD"], "net start ClamD");
      if (b.ok) return { ok: true, method: "net", unit: "ClamD", elevated: false, terminalLogs };
      await netCall(["stop", "ClamAV Scanner"], 'net stop "ClamAV Scanner"');
      const b2 = await netCall(["start", "ClamAV Scanner"], 'net start "ClamAV Scanner"');
      if (b2.ok) return { ok: true, method: "net", unit: "ClamAV Scanner", elevated: false, terminalLogs };
      return {
        ok: false,
        error: `${combineExecOutput(b)}\n${combineExecOutput(b2)}`,
        elevated: false,
        hint: "Run without elevation disabled, or run the app as Administrator.",
        terminalLogs,
      };
    }
    const net = action === "start" ? "start" : "stop";
    let r = await netCall([net, "ClamD"], `net ${net} ClamD`);
    if (r.ok) return { ok: true, method: "net", unit: "ClamD", elevated: false, terminalLogs };
    r = await netCall([net, "ClamAV Scanner"], `net ${net} ClamAV Scanner`);
    if (r.ok) return { ok: true, method: "net", unit: "ClamAV Scanner", elevated: false, terminalLogs };
    return {
      ok: false,
      error: combineExecOutput(r) || "net command failed",
      elevated: false,
      hint: "Windows often needs elevation for net start (UAC).",
      terminalLogs,
    };
  }
  return { ok: false, error: "Unsupported platform", terminalLogs: [] };
}

router.post("/api/actions/clamd-service", async (req, res) => {
  const action = req.body?.action;
  if (!["start", "stop", "restart"].includes(action)) {
    return res.status(400).json({ ok: false, error: "action must be start, stop, or restart" });
  }
  const r = await runClamdServiceAction(action);
  res.json(r);
});

router.post("/api/actions/restart-clamd", async (_req, res) => {
  if (process.platform === "darwin") {
    const brewPath = await resolveBrewPath();
    if (brewPath) {
      const attempts = [
        ["services", "restart", "clamav"],
        ["services", "stop", "clamav"],
        ["services", "start", "clamav"],
      ];
      const log = [];
      const terminalLogs = [];
      let ok = false;
      for (const args of attempts) {
        const r = await runBrewDarwinFirstThenElevate(brewPath, args, { timeout: 120_000 });
        if (Array.isArray(r.terminalLogs)) terminalLogs.push(...r.terminalLogs);
        log.push({
          args: args.join(" "),
          code: r.code,
          brewUsedAdminRetry: !!r.brewUsedAdminRetry,
          stderr: r.stderr?.slice?.(0, 2000),
        });
        if (r.code === 0 && (args[1] === "restart" || args[1] === "start")) {
          ok = true;
          break;
        }
      }
      if (ok) {
        return res.json({ ok: true, method: "brew-services", log, terminalLogs });
      }
      return res.json({
        ok: false,
        method: "brew-services",
        log,
        terminalLogs,
        message:
          "brew services could not restart ClamAV. Try Auto-install → Configure daemon, then Start daemon. brew runs as your user first; a permission error triggers one administrator retry.",
      });
    }
    return res.json({
      ok: false,
      method: "none",
      message: "Homebrew not found. Install Homebrew or restart clamd from the Dashboard service controls.",
      terminalLogs: [],
    });
  }

  const r = await execService("service", ["clamav-daemon", "restart"]);
  const entry = logFromExecService(
    "service clamav-daemon restart",
    "service",
    ["clamav-daemon", "restart"],
    r,
  );
  if (r.ok) {
    return res.json({ ok: true, method: "service", terminalLogs: [entry] });
  }
  return res.json({
    ok: false,
    method: "none",
    message:
      "No service manager restarted clamd. On Linux use systemctl or service clamav-daemon restart. On macOS use Homebrew and the Auto-install tab.",
    terminalLogs: [entry],
  });
});
