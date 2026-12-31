import { promisify } from "node:util";
import { execFile, spawn } from "node:child_process";
import { SAFE_CWD } from "./environment.js";

export const execFileAsync = promisify(execFile);

export function runCmd(cmd, args, opts = {}) {
  const { env: envExtra, timeout, cwd, ...spawnOpts } = opts;
  return new Promise((resolve) => {
    let settled = false;
    const child = spawn(cmd, args, {
      ...spawnOpts,
      cwd: cwd || SAFE_CWD,
      env: { ...process.env, ...envExtra },
      timeout: timeout ?? undefined,
    });
    let stdout = "";
    let stderr = "";
    // setEncoding keeps multi-byte characters intact across chunk boundaries.
    child.stdout?.setEncoding("utf8").on("data", (text) => {
      stdout += text;
    });
    child.stderr?.setEncoding("utf8").on("data", (text) => {
      stderr += text;
    });
    child.on("error", (e) => {
      if (!settled) {
        settled = true;
        resolve({ code: -1, stdout, stderr: stderr || String(e.message || e) });
      }
    });
    child.on("close", (code) => {
      if (!settled) {
        settled = true;
        resolve({ code, stdout, stderr });
      }
    });
  });
}

/**
 * Whether the tool behind a runCmd result exists. Its exit code does not tell:
 * clamdscan fails even `--version` while clamd.conf is missing.
 */
export const wasStarted = (result) => result.code !== -1;

export async function execQuick(cmd, args) {
  try {
    const { stdout, stderr } = await execFileAsync(cmd, args, {
      maxBuffer: 512 * 1024,
      timeout: 8000,
      cwd: SAFE_CWD,
    });
    return { ok: true, stdout: String(stdout || ""), stderr: String(stderr || "") };
  } catch (e) {
    return { ok: false, stdout: String(e.stdout || ""), stderr: String(e.stderr || e.message || e) };
  }
}

export const SERVICE_CMD_TIMEOUT_MS = 120_000;

export function combineExecOutput(r) {
  const a = String(r.stdout || "").trim();
  const b = String(r.stderr || "").trim();
  if (a && b) return `${b}\n${a}`;
  return b || a || "";
}

export async function execService(cmd, args, opts = {}) {
  const timeoutMs = typeof opts.timeout === "number" ? opts.timeout : SERVICE_CMD_TIMEOUT_MS;
  try {
    const { stdout, stderr } = await execFileAsync(cmd, args, {
      maxBuffer: 4 * 1024 * 1024,
      timeout: timeoutMs,
      cwd: SAFE_CWD,
    });
    return { ok: true, stdout: String(stdout || ""), stderr: String(stderr || "") };
  } catch (e) {
    return {
      ok: false,
      stdout: String(e.stdout || ""),
      stderr: String(e.stderr || e.message || e),
    };
  }
}
