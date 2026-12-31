import os from "node:os";
import path from "node:path";
import fs from "node:fs/promises";
import fsSync from "node:fs";
import { execQuick, execService } from "./exec.js";
import { ELEVATE_SERVICES } from "./environment.js";

/** Long enough for someone to find and type an administrator password. */
export const ELEVATED_TIMEOUT_MS = 120_000;

/**
 * macOS: show the native admin password dialog, then run `scriptBody` as root.
 *
 * `do shell script` inherits the parent's cwd and fails before running anything
 * when that folder is deleted or TCC-protected, so the script goes to a file
 * that is executed by absolute path and changes directory itself.
 *
 * The file lives in a fresh 0700 directory. A predictable name in /tmp would let
 * another local user create it first and have their own code run as root.
 */
export async function runDarwinAdminBash(scriptBody, execOpts = {}) {
  const homeQ = bashSingleQuote(os.homedir());
  const script = `#!/bin/bash
export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:$PATH"
export HOME=${homeQ}
export TMPDIR="/private/tmp"
cd ${homeQ} 2>/dev/null || cd /private/tmp 2>/dev/null || cd /
${scriptBody}
`;
  const privateDir = await fs.mkdtemp(path.join(os.tmpdir(), "clamav-control-"));
  try {
    const scriptPath = path.join(privateDir, "admin.sh");
    await fs.writeFile(scriptPath, script, { mode: 0o600, flag: "wx" });
    const shellCmd = `/bin/bash ${bashSingleQuote(scriptPath)}`;
    const appleScript = `do shell script ${JSON.stringify(shellCmd)} with administrator privileges`;
    return await execService("/usr/bin/osascript", ["-e", appleScript], execOpts);
  } finally {
    await fs.rm(privateDir, { recursive: true, force: true }).catch(() => {});
  }
}

export async function resolvePkexec() {
  if (!ELEVATE_SERVICES) return null;
  if (fsSync.existsSync("/usr/bin/pkexec")) return "/usr/bin/pkexec";
  const w = await execQuick("which", ["pkexec"]);
  const line = (w.stdout || "").trim().split("\n")[0];
  return line || null;
}

/**
 * PowerShell that runs `cmd /c <line>` elevated and returns its exit code.
 * PowerShell does not treat backslash as an escape character, so the line is
 * passed as a single-quoted literal (where only `'` needs doubling).
 */
export function windowsElevationScript(line) {
  const literal = `'${line.replace(/'/g, "''")}'`;
  return `$p = Start-Process -FilePath cmd.exe -ArgumentList '/c',${literal} -Verb RunAs -PassThru -Wait; if ($null -eq $p -or $null -eq $p.ExitCode) { exit 1 } else { exit $p.ExitCode }`;
}

/** Windows: run `cmd /c <line>` with a UAC prompt. */
export async function runWindowsElevatedCmdC(line, execOpts = {}) {
  // Base64 UTF-16LE avoids a second round of quoting on the command line.
  const encoded = Buffer.from(windowsElevationScript(line), "utf16le").toString("base64");
  return execService(
    "powershell.exe",
    ["-NoProfile", "-ExecutionPolicy", "Bypass", "-EncodedCommand", encoded],
    execOpts,
  );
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
