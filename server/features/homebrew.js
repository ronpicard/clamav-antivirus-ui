import fsSync from "node:fs";
import path from "node:path";
import os from "node:os";
import { combineExecOutput, execFileAsync, runCmd } from "../shared/exec.js";
import { SAFE_CWD } from "../shared/environment.js";
import {
  BREW_RETRY_AFTER_PERMISSION_MS,
  bashSingleQuote,
  isLikelyPermissionFailure,
  runDarwinAdminBash,
} from "../shared/elevate.js";
import { logFromRunCmd, terminalLogEntry } from "../shared/terminal-log.js";

export function brewExecutableSync() {
  const candidates = ["/opt/homebrew/bin/brew", "/usr/local/bin/brew"];
  for (const p of candidates) {
    try {
      if (fsSync.existsSync(p) && fsSync.statSync(p).isFile()) return p;
    } catch {
      /* ignore */
    }
  }
  return null;
}

export async function resolveBrewPath() {
  const direct = brewExecutableSync();
  if (direct) return direct;
  try {
    const { stdout } = await execFileAsync("which", ["brew"], { encoding: "utf8", cwd: SAFE_CWD });
    const p = stdout.trim().split("\n")[0];
    if (p && fsSync.existsSync(p)) return p;
  } catch {
    /* ignore */
  }
  return null;
}

export async function homebrewPrefixFromBrew(brewPath) {
  if (!brewPath) return null;
  try {
    const { stdout } = await execFileAsync(brewPath, ["--prefix"], { encoding: "utf8", cwd: SAFE_CWD });
    const p = stdout.trim().split(/\n/)[0];
    return p || null;
  } catch {
    return null;
  }
}

export function resolveHomebrewBin() {
  const candidates = ["/opt/homebrew/bin/brew", "/usr/local/bin/brew"];
  for (const p of candidates) {
    if (fsSync.existsSync(p)) return p;
  }
  return "brew";
}

/** Detect brew service errors that need a launchctl-based admin retry (not just permission issues). */
function isBrewServiceNeedsElevation(text) {
  const t = String(text || "");
  if (isLikelyPermissionFailure(t)) return true;
  if (/is started as.*root/i.test(t)) return true;
  if (/Formula.*is not installed/i.test(t)) return true;
  return false;
}

/**
 * Locate a Homebrew-generated plist for ClamAV.
 * brew services generates these in predictable locations.
 */
function findBrewClamavPlist(prefix) {
  const candidates = [
    path.join(prefix || "/opt/homebrew", "opt", "clamav", "homebrew.mxcl.clamav.plist"),
    path.join(os.homedir(), "Library", "LaunchAgents", "homebrew.mxcl.clamav.plist"),
    "/Library/LaunchDaemons/homebrew.mxcl.clamav.plist",
  ];
  for (const p of candidates) {
    if (fsSync.existsSync(p)) return p;
  }
  return null;
}

/**
 * macOS: after user `brew services start` fails for ClamAV (it almost always does because
 * clamd needs root), we use launchctl via the admin password dialog to load the service as a
 * system LaunchDaemon.  This is NOT `sudo brew` — it only touches launchctl.
 * If there is no plist at all, fall back to running brew services start once through the
 * admin shell (some Homebrew versions only generate it on start).
 */
async function darwinElevatedServiceStart(brewPath, svcName) {
  const prefix = await homebrewPrefixFromBrew(brewPath) ||
    brewPath?.replace(/\/bin\/brew$/, "") || "/opt/homebrew";
  const srcPlist = findBrewClamavPlist(prefix);
  const destPlist = "/Library/LaunchDaemons/homebrew.mxcl.clamav.plist";

  if (srcPlist) {
    const scriptBody = `
set +e
export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:$PATH"
DEST=${bashSingleQuote(destPlist)}
SRC=${bashSingleQuote(srcPlist)}
if [ "$SRC" != "$DEST" ]; then
  cp "$SRC" "$DEST" 2>/dev/null
fi
chown root:wheel "$DEST" 2>/dev/null
chmod 644 "$DEST" 2>/dev/null
/bin/launchctl bootout system "$DEST" 2>/dev/null
/bin/launchctl bootstrap system "$DEST"
code=$?
if [ $code -ne 0 ]; then
  /bin/launchctl load -w "$DEST" 2>/dev/null
  code=$?
fi
echo "clamav-gui: Loaded ClamAV system LaunchDaemon via administrator password dialog." >&2
exit $code
`;
    return runDarwinAdminBash(scriptBody);
  }

  const scriptBody = `
set +e
export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:$PATH"
BREW=${bashSingleQuote(brewPath)}
"$BREW" services start ${bashSingleQuote(svcName)}
code=$?
echo "clamav-gui: Ran brew services start as root (no user-plist found to load directly)." >&2
exit $code
`;
  return runDarwinAdminBash(scriptBody);
}

/**
 * macOS: stop a ClamAV LaunchDaemon via admin shell (launchctl bootout / unload)
 * and remove the root-owned plist + user LaunchAgents plist so brew's service
 * registry returns to a clean state where user-level `brew services start` can work.
 */
async function darwinElevatedServiceStop() {
  const destPlist = "/Library/LaunchDaemons/homebrew.mxcl.clamav.plist";
  const userPlist = path.join(os.homedir(), "Library", "LaunchAgents", "homebrew.mxcl.clamav.plist");
  const scriptBody = `
set +e
export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:$PATH"
/bin/launchctl bootout system ${bashSingleQuote(destPlist)} 2>/dev/null
/bin/launchctl unload -w ${bashSingleQuote(destPlist)} 2>/dev/null
rm -f ${bashSingleQuote(destPlist)} 2>/dev/null
rm -f ${bashSingleQuote(userPlist)} 2>/dev/null
/usr/bin/killall clamd 2>/dev/null
echo "clamav-gui: Stopped ClamAV system LaunchDaemon and cleaned up root-owned plists." >&2
exit 0
`;
  return runDarwinAdminBash(scriptBody);
}

/**
 * macOS: never start with sudo brew. Run `brew <args>` as the current user first.
 * For brew service start/stop commands, if the user attempt fails with a permission-like error
 * we use launchctl (NOT sudo brew) via the admin dialog to load/unload the daemon plist.
 * For non-service brew commands (install, uninstall, etc.) the admin retry re-runs brew
 * through the admin shell (equivalent to sudo for that one command).
 */
export async function runBrewDarwinFirstThenElevate(brewPath, args, opts = {}) {
  const terminalLogs = [];
  const first = await runCmd(brewPath, args, opts);
  terminalLogs.push(logFromRunCmd("brew (login user)", brewPath, args, first));
  if (first.code === 0) {
    return { ...first, brewUsedAdminRetry: false, terminalLogs };
  }
  const blob = `${first.stdout}\n${first.stderr}`;
  const isServiceCmd = args[0] === "services";
  const isServiceStart = isServiceCmd && (args[1] === "start" || args[1] === "restart");
  const isServiceStop = isServiceCmd && args[1] === "stop";
  const shouldRetry = isServiceCmd
    ? isBrewServiceNeedsElevation(blob)
    : isLikelyPermissionFailure(blob);
  if (process.platform !== "darwin" || !shouldRetry) {
    return { ...first, brewUsedAdminRetry: false, terminalLogs };
  }

  await new Promise((r) => setTimeout(r, BREW_RETRY_AFTER_PERMISSION_MS));

  let second;
  let retryLabel;
  if (isServiceStart) {
    second = await darwinElevatedServiceStart(brewPath, args[2] || "clamav");
    retryLabel = "launchctl load (admin password — system LaunchDaemon)";
  } else if (isServiceStop) {
    second = await darwinElevatedServiceStop();
    retryLabel = "launchctl unload (admin password — system LaunchDaemon)";
  } else {
    const argsQ = args.map(bashSingleQuote).join(" ");
    const scriptBody = `
set +e
export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:$PATH"
BREW=${bashSingleQuote(brewPath)}
"$BREW" ${argsQ}
code=$?
echo "clamav-gui: Retried this brew command after a permission error using the administrator password dialog." >&2
exit $code
`;
    second = await runDarwinAdminBash(scriptBody);
    retryLabel = "brew (administrator password retry)";
  }

  terminalLogs.push(
    terminalLogEntry({
      label: retryLabel,
      argv: isServiceStart || isServiceStop
        ? ["launchctl", isServiceStart ? "bootstrap" : "bootout", "system", "homebrew.mxcl.clamav.plist"]
        : [brewPath, ...args],
      stdout: second.stdout,
      stderr: second.stderr,
      code: second.ok ? 0 : 1,
      extra: { via: "osascript: do shell script … with administrator privileges" },
    }),
  );
  const mergedStderr = [first.stderr, second.stderr, second.ok ? "" : combineExecOutput(second)]
    .filter(Boolean)
    .join("\n");
  return {
    code: second.ok ? 0 : 1,
    stdout: [first.stdout, second.stdout].filter(Boolean).join("\n"),
    stderr: mergedStderr.trim(),
    brewUsedAdminRetry: true,
    terminalLogs,
  };
}
