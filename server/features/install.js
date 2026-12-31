import path from "node:path";
import fs from "node:fs/promises";
import os from "node:os";
import fsSync from "node:fs";
import {
  brewExecutableSync,
  homebrewPrefixFromBrew,
  resolveBrewPath,
  runBrewDarwinFirstThenElevate,
} from "./homebrew.js";
import { writeFileSafe } from "../shared/files.js";
import {
  CLAMDSCAN_BIN,
  CLAMD_CONF,
  ELEVATE_SERVICES,
  FRESHCLAM_BIN,
  FRESHCLAM_CONF,
} from "../shared/environment.js";
import { combineExecOutput, execService, runCmd } from "../shared/exec.js";
import {
  BREW_RETRY_AFTER_PERMISSION_MS,
  bashSingleQuote,
  isLikelyPermissionFailure,
  resolvePkexec,
  runDarwinAdminBash,
} from "../shared/elevate.js";
import { logFromExecService, terminalLogEntry } from "../shared/terminal-log.js";
import { createAsyncRouter } from "../shared/async-router.js";

export const router = createAsyncRouter();

function clamdConfDefinesListener(content) {
  for (const line of content.split(/\n/)) {
    const t = line.trim();
    if (!t || t.startsWith("#")) continue;
    if (/^(LocalSocket|TCPSocket)\s/i.test(t)) return true;
  }
  return false;
}

function insertHomebrewClamdBlock(content, prefix) {
  const block = `\n# ClamAV Control — Homebrew listener (added automatically)\nDatabaseDirectory ${prefix}/var/lib/clamav\nLocalSocket ${prefix}/var/run/clamav/clamd.sock\nFixStaleSocket yes\n`;
  const needle = "# Example";
  const idx = content.indexOf(needle);
  if (idx >= 0) {
    const lineEnd = content.indexOf("\n", idx);
    if (lineEnd === -1) return content + block;
    return content.slice(0, lineEnd + 1) + block + content.slice(lineEnd + 1);
  }
  return block + content;
}

async function ensureHomebrewClamdLayout(brewPath, clamdConfPath) {
  const prefix =
    (await homebrewPrefixFromBrew(brewPath)) ||
    brewExecutableSync()?.replace(/\/bin\/brew$/, "") ||
    "/opt/homebrew";
  const runDir = path.join(prefix, "var", "run", "clamav");
  await fs.mkdir(runDir, { recursive: true });

  let content;
  let existed = false;
  try {
    content = await fs.readFile(clamdConfPath, "utf8");
    existed = true;
  } catch {
    const sample = path.join(path.dirname(clamdConfPath), "clamd.conf.sample");
    try {
      content = await fs.readFile(sample, "utf8");
      existed = false;
    } catch {
      content = `##
## Minimal clamd.conf for Homebrew (created by ClamAV Control)
##
# Example
`;
      existed = false;
    }
  }

  content = content
    .split("\n")
    .map((line) => (line.trim() === "Example" ? "# Example" : line))
    .join("\n");

  let changed = false;
  if (!clamdConfDefinesListener(content)) {
    content = insertHomebrewClamdBlock(content, prefix);
    changed = true;
  }

  if (!existed || changed) {
    await writeFileSafe(clamdConfPath, content);
  }

  let freshclamWrote = false;
  const freshclamConf = FRESHCLAM_CONF;
  try {
    await fs.access(freshclamConf);
  } catch {
    const dbDir = path.join(prefix, "var", "lib", "clamav");
    await fs.mkdir(dbDir, { recursive: true });
    const sample = path.join(path.dirname(freshclamConf), "freshclam.conf.sample");
    let fc;
    try {
      fc = await fs.readFile(sample, "utf8");
    } catch {
      fc = `##\n## freshclam.conf (created by ClamAV Control)\n##\n# Example\n`;
    }
    fc = fc.split("\n").map((line) => (line.trim() === "Example" ? "# Example" : line)).join("\n");
    if (!/^\s*DatabaseDirectory\s/m.test(fc)) {
      fc += `\n# ClamAV Control — Homebrew database path (added automatically)\nDatabaseDirectory ${dbDir}\n`;
    }
    if (!/^\s*DatabaseMirror\s/m.test(fc)) {
      fc += `DatabaseMirror database.clamav.net\n`;
    }
    await writeFileSafe(freshclamConf, fc);
    freshclamWrote = true;
  }

  return { prefix, runDir, clamdConfPath, wrote: !existed || changed, freshclamWrote, listenerConfigured: clamdConfDefinesListener(content) };
}

async function gatherInstallStatus() {
  const pl = process.platform;
  const brewPath = pl === "darwin" ? await resolveBrewPath() : null;
  let brewVersion = null;
  let clamavFromBrew = false;
  if (brewPath) {
    const v = await runCmd(brewPath, ["--version"]);
    if (v.code === 0) brewVersion = (v.stdout || "").split("\n")[0].trim() || "ok";
    const listed = await runCmd(brewPath, ["list", "clamav"]);
    clamavFromBrew = listed.code === 0;
  }

  const prefix = pl === "darwin" ? await homebrewPrefixFromBrew(brewPath) : null;
  let confExists = false;
  let listenerConfigured = false;
  try {
    const raw = await fs.readFile(CLAMD_CONF, "utf8");
    confExists = true;
    listenerConfigured = clamdConfDefinesListener(raw);
  } catch {
    confExists = false;
  }

  const clamdscan = await runCmd(CLAMDSCAN_BIN, ["--version"]).catch((e) => ({
    code: 1,
    stdout: "",
    stderr: String(e),
  }));
  const freshclam = await runCmd(FRESHCLAM_BIN, ["--version"]).catch((e) => ({
    code: 1,
    stdout: "",
    stderr: String(e),
  }));

  const canAutomate = pl === "darwin" && !!brewPath;
  const manualSteps = [];
  if (pl === "darwin" && !brewPath) {
    manualSteps.push({
      title: "Install Homebrew (if needed)",
      command: '/bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"',
    });
  }
  if (pl === "darwin" && brewPath) {
    manualSteps.push({ title: "Install ClamAV", command: `${brewPath} install clamav` });
    manualSteps.push({
      title: "Start daemon",
      command: `${brewPath} services start clamav`,
    });
  }
  if (pl === "linux") {
    manualSteps.push({
      title: "Debian / Ubuntu",
      command: "sudo apt update && sudo apt install -y clamav clamav-daemon clamav-freshclam",
    });
    manualSteps.push({
      title: "Fedora",
      command: "sudo dnf install -y clamav clamav-update clamd",
    });
  }
  if (pl === "win32") {
    manualSteps.push({
      title: "Windows installer",
      command: "Download ClamAV for Windows from https://www.clamav.net/downloads",
    });
  }

  return {
    platform: pl,
    canAutomate,
    brew: {
      path: brewPath,
      version: brewVersion,
      clamavInstalled: clamavFromBrew,
    },
    paths: {
      homebrewPrefix: prefix,
      clamdConf: CLAMD_CONF,
      confExists,
      listenerConfigured,
    },
    binaries: {
      clamdscanOk: clamdscan.code === 0 || String(clamdscan.stdout + clamdscan.stderr).includes("ClamAV"),
      freshclamOk: !(freshclam.stderr || "").includes("ENOENT") || freshclam.code === 0 || String(freshclam.stdout + freshclam.stderr).includes("ClamAV"),
    },
    manualSteps,
    uninstall: buildUninstallHints(pl, brewPath, clamavFromBrew),
  };
}

function buildUninstallHints(pl, brewPath, clamavFromBrew) {
  const manualSteps = [];
  if (pl === "darwin" && brewPath) {
    manualSteps.push({
      title: "Stop service and remove formula",
      command: `${brewPath} services stop clamav 2>/dev/null; ${brewPath} services stop clamd 2>/dev/null; ${brewPath} uninstall --force clamav; ${brewPath} autoremove`,
    });
  }
  if (pl === "linux") {
    manualSteps.push({
      title: "Debian / Ubuntu (terminal)",
      command: "sudo apt-get remove --purge -y clamav clamav-daemon clamav-freshclam",
    });
    manualSteps.push({
      title: "Fedora",
      command: "sudo dnf remove -y clamav clamav-update clamd",
    });
  }
  if (pl === "win32") {
    manualSteps.push({
      title: "Windows",
      command: "Settings → Apps → ClamAV → Uninstall (or run the ClamAV uninstaller from Program Files)",
    });
  }
  const canAutomated =
    (pl === "darwin" && !!brewPath && clamavFromBrew) || (pl === "linux" && ELEVATE_SERVICES);
  return { canAutomated, manualSteps };
}

async function uninstallHomebrewClamav(brewPath) {
  const phases = [];
  const push = (name, r, extra = {}) => {
    phases.push({
      name,
      ok: r.code === 0,
      code: r.code,
      stderr: String(r.stderr || "").slice(0, 4000),
      stdout: String(r.stdout || "").slice(0, 2000),
      terminalLogs: Array.isArray(r.terminalLogs) ? r.terminalLogs : undefined,
      ...extra,
    });
  };

  const brewRun = (args, timeout) => runBrewDarwinFirstThenElevate(brewPath, args, { timeout });

  for (const svc of ["clamav", "clamd"]) {
    const r = await brewRun(["services", "stop", svc], 120_000);
    push(`brew services stop ${svc}`, r, { brewUsedAdminRetry: !!r.brewUsedAdminRetry });
  }

  const u = await brewRun(["uninstall", "--force", "clamav"], 600_000);
  push("brew uninstall --force clamav", u, { brewUsedAdminRetry: !!u.brewUsedAdminRetry });

  const a = await brewRun(["autoremove"], 180_000);
  push("brew autoremove", a, { brewUsedAdminRetry: !!a.brewUsedAdminRetry });

  const plist = path.join(os.homedir(), "Library", "LaunchAgents", "homebrew.mxcl.clamav.plist");
  try {
    await fs.unlink(plist);
    phases.push({ name: "removed ~/Library/LaunchAgents/homebrew.mxcl.clamav.plist", ok: true });
  } catch (e) {
    phases.push({
      name: "removed user LaunchAgents plist",
      ok: false,
      detail: String(e.message || e),
    });
  }

  const prefix = await homebrewPrefixFromBrew(brewPath);
  if (prefix) {
    const sock = path.join(prefix, "var", "run", "clamav", "clamd.sock");
    try {
      await fs.unlink(sock);
      phases.push({ name: "removed clamd socket (as user)", ok: true });
    } catch {
      const adm = await runDarwinAdminBash(`rm -f ${bashSingleQuote(sock)}`);
      phases.push({
        name: "removed clamd socket (admin rm only — no brew)",
        ok: adm.ok,
        detail: combineExecOutput(adm).slice(0, 2000),
        stdout: adm.stdout,
        stderr: adm.stderr,
        terminalLogs: [
          logFromExecService(
            "osascript admin shell: rm -f clamd.sock",
            "/usr/bin/osascript",
            ["-e", "(administrator password)"],
            adm,
            { via: "rm only, no brew" },
          ),
        ],
      });
    }
  }

  return {
    ok: u.code === 0,
    phases,
    brewPolicy: "user_first_then_one_admin_retry_if_permission_error",
  };
}

async function uninstallLinuxClamav() {
  const phases = [];
  const pk = await resolvePkexec();

  const tryApt = async (usePk) => {
    const cmd = usePk && pk ? pk : "apt-get";
    const args =
      usePk && pk
        ? ["apt-get", "remove", "-y", "--purge", "clamav", "clamav-daemon", "clamav-freshclam"]
        : ["remove", "-y", "--purge", "clamav", "clamav-daemon", "clamav-freshclam"];
    return execService(cmd, args);
  };

  const tryDnf = async (usePk) => {
    const cmd = usePk && pk ? pk : "dnf";
    const args =
      usePk && pk
        ? ["dnf", "remove", "-y", "clamav", "clamav-update", "clamd"]
        : ["remove", "-y", "clamav", "clamav-update", "clamd"];
    return execService(cmd, args);
  };

  let r = await tryApt(false);
  phases.push({
    name: "apt-get remove/purge (user)",
    ok: r.ok,
    stdout: r.stdout,
    stderr: r.stderr,
    detail: combineExecOutput(r).slice(0, 4000),
  });
  if (r.ok) return { ok: true, phases, elevated: false };

  if (ELEVATE_SERVICES && pk && isLikelyPermissionFailure(combineExecOutput(r))) {
    await new Promise((t) => setTimeout(t, BREW_RETRY_AFTER_PERMISSION_MS));
    r = await tryApt(true);
    phases.push({
      name: "pkexec apt-get remove/purge (after permission failure)",
      ok: r.ok,
      stdout: r.stdout,
      stderr: r.stderr,
      detail: combineExecOutput(r).slice(0, 4000),
    });
    if (r.ok) return { ok: true, phases, elevated: true };
  }

  r = await tryDnf(false);
  phases.push({
    name: "dnf remove (user)",
    ok: r.ok,
    stdout: r.stdout,
    stderr: r.stderr,
    detail: combineExecOutput(r).slice(0, 4000),
  });
  if (r.ok) return { ok: true, phases, elevated: false };

  if (ELEVATE_SERVICES && pk && isLikelyPermissionFailure(combineExecOutput(r))) {
    await new Promise((t) => setTimeout(t, BREW_RETRY_AFTER_PERMISSION_MS));
    r = await tryDnf(true);
    phases.push({
      name: "pkexec dnf remove (after permission failure)",
      ok: r.ok,
      stdout: r.stdout,
      stderr: r.stderr,
      detail: combineExecOutput(r).slice(0, 4000),
    });
    if (r.ok) return { ok: true, phases, elevated: true };
  }

  if (!ELEVATE_SERVICES) {
    return {
      ok: false,
      phases,
      message:
        "Uninstall as user failed. Enable elevation (unset CLAMAV_GUI_NO_ELEVATE) for pkexec, or run sudo apt/dnf in a terminal.",
    };
  }
  if (!pk) {
    return {
      ok: false,
      phases,
      message: "pkexec not found. Run sudo apt remove … or sudo dnf remove … in a terminal.",
    };
  }

  return {
    ok: false,
    phases,
    elevated: false,
    message: "Neither apt nor dnf uninstall succeeded. Remove ClamAV packages manually.",
  };
}

function terminalLogsFromUninstallPhases(phases) {
  const out = [];
  for (const p of phases || []) {
    if (Array.isArray(p.terminalLogs) && p.terminalLogs.length) {
      out.push(...p.terminalLogs);
      continue;
    }
    out.push(
      terminalLogEntry({
        label: p.name,
        argv: [],
        stdout: p.stdout != null ? String(p.stdout) : "",
        stderr: [p.stderr, p.detail].filter(Boolean).join("\n").trim(),
        code: typeof p.code === "number" ? p.code : p.ok ? 0 : 1,
      }),
    );
  }
  return out;
}

// --- API ---

router.get("/api/install/status", async (_req, res) => {
  try {
    const status = await gatherInstallStatus();
    res.json({ ok: true, ...status });
  } catch (e) {
    res.status(500).json({ ok: false, error: String(e.message || e) });
  }
});

router.post("/api/install/step", async (req, res) => {
  const step = typeof req.body?.step === "string" ? req.body.step : "";
  const brewPath = await resolveBrewPath();

  try {
    if (step === "brew-install") {
      if (process.platform !== "darwin" || !brewPath) {
        return res.status(400).json({
          ok: false,
          step,
          message: "Automatic install requires macOS and Homebrew in PATH or a standard location.",
        });
      }
      const r = await runBrewDarwinFirstThenElevate(brewPath, ["install", "clamav"], { timeout: 900_000 });
      return res.json({
        ok: r.code === 0,
        step,
        code: r.code,
        stdout: r.stdout,
        stderr: r.stderr,
        brewUsedAdminRetry: !!r.brewUsedAdminRetry,
        terminalLogs: r.terminalLogs || [],
      });
    }

    if (step === "ensure-config") {
      if (process.platform !== "darwin" || !brewPath) {
        return res.status(400).json({
          ok: false,
          step,
          message: "Config helper requires macOS and Homebrew.",
        });
      }
      const out = await ensureHomebrewClamdLayout(brewPath, CLAMD_CONF);
      return res.json({
        ok: true,
        step,
        ...out,
        terminalLogs: [
          terminalLogEntry({
            label: "ensure-config (filesystem + clamd.conf)",
            argv: ["ensureHomebrewClamdLayout", CLAMD_CONF],
            stdout: `wrote=${out.wrote} listenerConfigured=${out.listenerConfigured} prefix=${out.prefix}`,
            stderr: "",
            code: 0,
          }),
        ],
      });
    }

    if (step === "start-service") {
      if (process.platform !== "darwin" || !brewPath) {
        return res.status(400).json({
          ok: false,
          step,
          message: "Start service requires macOS and Homebrew.",
        });
      }
      const r = await runBrewDarwinFirstThenElevate(brewPath, ["services", "start", "clamav"], {
        timeout: 120_000,
      });
      return res.json({
        ok: r.code === 0,
        step,
        code: r.code,
        stdout: r.stdout,
        stderr: r.stderr,
        brewUsedAdminRetry: !!r.brewUsedAdminRetry,
        terminalLogs: r.terminalLogs || [],
      });
    }

    if (step === "fix-brew-permissions") {
      if (process.platform !== "darwin" || !brewPath) {
        return res.status(400).json({ ok: false, step, message: "Only needed on macOS with Homebrew." });
      }
      const prefix = await homebrewPrefixFromBrew(brewPath) || "/opt/homebrew";
      const username = os.userInfo().username;
      const dirs = [
        path.join(prefix, "Cellar", "clamav"),
        path.join(prefix, "opt", "clamav"),
        path.join(prefix, "var", "homebrew", "linked", "clamav"),
      ].filter((d) => fsSync.existsSync(d));
      const scriptBody = `
set +e
export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:$PATH"
USER=${bashSingleQuote(username)}
${dirs.map((d) => `chown -R "$USER:admin" ${bashSingleQuote(d)} 2>/dev/null`).join("\n")}
chown -R "$USER:admin" ${bashSingleQuote(path.join(prefix, "etc", "clamav"))} 2>/dev/null
chown -R "$USER:admin" ${bashSingleQuote(path.join(prefix, "var", "run", "clamav"))} 2>/dev/null
chown -R "$USER:admin" ${bashSingleQuote(path.join(prefix, "var", "lib", "clamav"))} 2>/dev/null
echo "clamav-gui: Restored Homebrew ClamAV ownership to $USER:admin"
exit 0
`;
      const r = await runDarwinAdminBash(scriptBody);
      return res.json({
        ok: r.ok,
        step,
        terminalLogs: [
          terminalLogEntry({
            label: "fix-brew-permissions (chown Cellar/clamav back to your user)",
            argv: ["chown", "-R", `${username}:admin`, "…clamav dirs…"],
            stdout: r.stdout,
            stderr: r.stderr,
            code: r.ok ? 0 : 1,
            extra: { via: "osascript: do shell script … with administrator privileges" },
          }),
        ],
      });
    }

    return res.status(400).json({ ok: false, error: `Unknown step: ${step}` });
  } catch (e) {
    res.status(500).json({ ok: false, step, error: String(e.message || e) });
  }
});

router.post("/api/install/uninstall", async (_req, res) => {
  try {
    if (process.platform === "darwin") {
      const brewPath = await resolveBrewPath();
      if (!brewPath) {
        return res.status(400).json({
          ok: false,
          message: "Homebrew not found; cannot uninstall via this app.",
          terminalLogs: [],
        });
      }
      const out = await uninstallHomebrewClamav(brewPath);
      return res.json({ ...out, terminalLogs: terminalLogsFromUninstallPhases(out.phases) });
    }
    if (process.platform === "linux") {
      const out = await uninstallLinuxClamav();
      return res.json({ ...out, terminalLogs: terminalLogsFromUninstallPhases(out.phases) });
    }
    return res.status(501).json({
      ok: false,
      message:
        "Automated uninstall is not available on Windows from this app. Use Settings → Apps or the ClamAV uninstaller.",
      phases: [],
      terminalLogs: [],
    });
  } catch (e) {
    res.status(500).json({ ok: false, error: String(e.message || e), phases: [], terminalLogs: [] });
  }
});
