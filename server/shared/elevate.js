import os from "node:os";
import path from "node:path";
import fs from "node:fs/promises";
import fsSync from "node:fs";
import { execQuick, execService } from "./exec.js";
import { ELEVATE_SERVICES } from "./environment.js";

/**
 * macOS: show native admin password dialog, then run bash script body.
 *
 * `osascript do shell script … with administrator privileges` runs /bin/sh as root, inheriting
 * the *parent's* cwd.  If that directory is deleted or TCC-protected, the shell-init getcwd()
 * call fails before any script code runs ("error retrieving current directory").
 *
 * Workaround: write the script to a temp file (world-readable) and tell osascript to execute
 * `/bin/bash /tmp/<file>` so that bash's own getcwd in shell-init doesn't matter (the file path
 * is absolute).  We also prepend `cd /tmp` in the script so brew/freshclam see a traversable cwd.
 */
export async function runDarwinAdminBash(scriptBody, execOpts = {}) {
  const userHome = os.homedir();
  const homeQ = bashSingleQuote(userHome);
  const fullScript = `#!/bin/bash
cd /tmp 2>/dev/null || cd / 2>/dev/null || true
export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:\$PATH"
export HOME=${homeQ}
export TMPDIR="/private/tmp"
cd ${homeQ} 2>/dev/null || cd /private/tmp 2>/dev/null || cd /tmp 2>/dev/null || cd / 2>/dev/null || true
${scriptBody}
`;
  const tmpFile = path.join("/tmp", `.clamav-gui-admin-${process.pid}-${Date.now()}.sh`);
  await fs.writeFile(tmpFile, fullScript, { mode: 0o755 });
  try {
    const shellCmd = `/bin/bash ${bashSingleQuote(tmpFile)}`;
    const appleScript = `do shell script ${JSON.stringify(shellCmd)} with administrator privileges`;
    return await execService("/usr/bin/osascript", ["-e", appleScript], execOpts);
  } finally {
    fs.unlink(tmpFile).catch(() => {});
  }
}

export async function resolvePkexec() {
  if (!ELEVATE_SERVICES) return null;
  if (fsSync.existsSync("/usr/bin/pkexec")) return "/usr/bin/pkexec";
  const w = await execQuick("which", ["pkexec"]);
  const line = (w.stdout || "").trim().split("\n")[0];
  return line || null;
}

/** Windows: run `cmd /c <line>` with UAC; returns child exit code via PowerShell. */
export async function runWindowsElevatedCmdC(line, execOpts = {}) {
  const ps = `$p = Start-Process -FilePath cmd.exe -ArgumentList '/c',${JSON.stringify(line)} -Verb RunAs -PassThru -Wait; if ($null -eq $p -or $null -eq $p.ExitCode) { exit 1 } else { exit $p.ExitCode }`;
  return execService("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", ps], execOpts);
}

export function bashSingleQuote(s) {
  return `'${String(s).replace(/'/g, `'\\''`)}'`;
}

/** Detect errors where retrying with elevation / pkexec / launchctl is appropriate. */
export function isLikelyPermissionFailure(text) {
  const t = String(text || "").toLowerCase();
  return /permission denied|operation not permitted|\beacces\b|\beperm\b|not authorized|interactive authentication required|access denied|must be root|must be run as root|only root|authentication is required|failed to connect to bus|not allowed|could not be started|bootstrap failed|working directory must be readable|may not chdir|can't open|cannot open|couldn't create|could not create|unable to (open|create|write)|denied writing|read-only file system|readonly file system/i.test(
    t,
  );
}

export const BREW_RETRY_AFTER_PERMISSION_MS = 650;
