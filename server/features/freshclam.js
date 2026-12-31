import { spawnTracked } from "../shared/child-processes.js";
import { ELEVATE_SERVICES, freshclamBin } from "../shared/environment.js";
import {
  BREW_RETRY_AFTER_PERMISSION_MS,
  bashSingleQuote,
  isLikelyPermissionFailure,
  resolvePkexec,
  runDarwinAdminBash,
  runWindowsElevatedCmdC,
} from "../shared/elevate.js";
import { runCmd } from "../shared/exec.js";
import { logFromRunCmd, terminalLogEntry } from "../shared/terminal-log.js";
import { sseWrite, tailString } from "../shared/sse.js";
import { createAsyncRouter } from "../shared/async-router.js";

export const router = createAsyncRouter();

let freshclamStreamBusy = false;

const FRESHCLAM_TIMEOUT_MS = 600_000;

/**
 * Run freshclam once with elevation (admin dialog / pkexec / UAC). Used after a user-level run fails with
 * permission-style errors — same policy as brew/service actions (never start elevated by default).
 */
async function runElevatedFreshclamOnly() {
  const pl = process.platform;
  if (pl === "darwin") {
    const scriptBody = `
set +e
export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:$PATH"
${bashSingleQuote(freshclamBin())}
code=$?
exit $code
`;
    const r = await runDarwinAdminBash(scriptBody, { timeout: FRESHCLAM_TIMEOUT_MS });
    return {
      ok: r.ok,
      stdout: r.stdout,
      stderr: r.stderr,
      via: "osascript: do shell script … with administrator privileges",
    };
  }
  if (pl === "linux") {
    const pk = await resolvePkexec();
    if (!pk) {
      return {
        ok: false,
        stdout: "",
        stderr: "pkexec not found. Run sudo freshclam in a terminal.",
        via: null,
      };
    }
    const r = await runCmd(pk, [freshclamBin()], { timeout: FRESHCLAM_TIMEOUT_MS });
    return {
      ok: r.code === 0,
      stdout: r.stdout,
      stderr: r.stderr,
      via: "pkexec freshclam",
    };
  }
  if (pl === "win32") {
    const r = await runWindowsElevatedCmdC(`"${freshclamBin()}"`, { timeout: FRESHCLAM_TIMEOUT_MS });
    return {
      ok: r.ok,
      stdout: r.stdout,
      stderr: r.stderr,
      via: "UAC: elevated cmd /c freshclam",
    };
  }
  return { ok: false, stdout: "", stderr: "Elevation not supported on this platform.", via: null };
}

/**
 * User freshclam first; on permission-style failure optionally retry once elevated (macOS / Linux / Windows).
 * @param {(line: string) => void} [onRetryNotice] — e.g. SSE line when retrying
 */
async function runFreshclamWithOptionalElevation(onRetryNotice) {
  const terminalLogs = [];
  const first = await runCmd(freshclamBin(), [], { timeout: FRESHCLAM_TIMEOUT_MS });
  terminalLogs.push(logFromRunCmd("freshclam (your user)", freshclamBin(), [], first));

  if (first.code === 0) {
    return {
      ok: true,
      code: 0,
      stdout: first.stdout,
      stderr: first.stderr,
      usedElevation: false,
      terminalLogs,
    };
  }

  const blob = `${first.stdout}\n${first.stderr}`;
  if (!ELEVATE_SERVICES || !isLikelyPermissionFailure(blob)) {
    return {
      ok: false,
      code: first.code,
      stdout: first.stdout,
      stderr: first.stderr,
      usedElevation: false,
      terminalLogs,
    };
  }

  await new Promise((r) => setTimeout(r, BREW_RETRY_AFTER_PERMISSION_MS));
  onRetryNotice?.(
    "Permission error detected; retrying freshclam with elevated privileges (you may be prompted for a password).",
  );

  const second = await runElevatedFreshclamOnly();
  const extra = second.via ? { via: second.via } : {};
  terminalLogs.push(
    terminalLogEntry({
      label: "freshclam (elevated retry)",
      argv: ["freshclam"],
      stdout: second.stdout,
      stderr: second.stderr,
      code: second.ok ? 0 : 1,
      extra,
    }),
  );

  return {
    ok: second.ok,
    code: second.ok ? 0 : 1,
    stdout: [first.stdout, second.stdout].filter(Boolean).join("\n"),
    stderr: [first.stderr, second.stderr].filter(Boolean).join("\n").trim(),
    usedElevation: true,
    terminalLogs,
  };
}

router.get("/api/actions/freshclam-stream", async (_req, res) => {
  if (freshclamStreamBusy) {
    return res.status(429).json({ error: "Another definition update is already running." });
  }
  freshclamStreamBusy = true;
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  if (typeof res.flushHeaders === "function") res.flushHeaders();
  sseWrite(res, { type: "progress", progress: 5, indeterminate: true });

  let lastPct = 5;
  const bump = () => {
    lastPct = Math.min(90, lastPct + (lastPct < 35 ? 4 : lastPct < 70 ? 2 : 1));
    sseWrite(res, { type: "progress", progress: lastPct, indeterminate: false });
  };
  const bumpTimer = setInterval(bump, 700);

  const sendLine = (text) => {
    const pctMatch = text.match(/(\d{1,3})\s*%/);
    if (pctMatch) {
      const p = Math.min(95, Math.max(lastPct, Number(pctMatch[1])));
      lastPct = p;
      sseWrite(res, { type: "progress", progress: p, indeterminate: false });
    }
    sseWrite(res, { type: "line", text: text.slice(0, 2000) });
  };

  const child = spawnTracked(freshclamBin(), []);
  let stdout = "";
  let stderr = "";
  let lineBuf = "";
  const feedLines = (chunk) => {
    lineBuf += chunk;
    const parts = lineBuf.split(/\r?\n/);
    lineBuf = parts.pop() || "";
    for (const line of parts) {
      if (line.trim()) sendLine(line);
    }
  };

  child.stdout?.on("data", (d) => {
    const s = d.toString();
    stdout += s;
    feedLines(s);
  });
  child.stderr?.on("data", (d) => {
    const s = d.toString();
    stderr += s;
    feedLines(s);
  });

  let clientGone = false;
  const stopBump = () => clearInterval(bumpTimer);
  const releaseBusy = () => {
    freshclamStreamBusy = false;
  };

  res.on("close", () => {
    if (res.writableEnded) return;
    clientGone = true;
    stopBump();
    try {
      child.kill("SIGTERM");
    } catch {
      /* ignore */
    }
    releaseBusy();
  });

  child.on("close", async (code) => {
    stopBump();
    if (lineBuf.trim()) sendLine(lineBuf);

    const fullOut = stdout;
    const fullErr = stderr;
    const userExit = typeof code === "number" ? code : 1;
    let terminalLogs = [
      logFromRunCmd("freshclam (streamed run, your user)", freshclamBin(), [], {
        code: userExit,
        stdout: fullOut,
        stderr: fullErr,
      }),
    ];
    let finalCode = userExit;
    let mergedOut = fullOut;
    let mergedErr = fullErr;
    let finalOk = code === 0;

    if (
      !clientGone &&
      typeof code === "number" &&
      code !== 0 &&
      ELEVATE_SERVICES &&
      isLikelyPermissionFailure(`${fullOut}\n${fullErr}`)
    ) {
      sendLine(
        "Permission error detected; retrying freshclam with elevated privileges (you may be prompted for a password).",
      );
      await new Promise((r) => setTimeout(r, BREW_RETRY_AFTER_PERMISSION_MS));
      const second = await runElevatedFreshclamOnly();
      const extra = second.via ? { via: second.via } : {};
      terminalLogs.push(
        terminalLogEntry({
          label: "freshclam (streamed run, elevated retry)",
          argv: ["freshclam"],
          stdout: second.stdout,
          stderr: second.stderr,
          code: second.ok ? 0 : 1,
          extra,
        }),
      );
      finalOk = second.ok;
      finalCode = second.ok ? 0 : 1;
      mergedOut = [fullOut, second.stdout].filter(Boolean).join("\n");
      mergedErr = [fullErr, second.stderr].filter(Boolean).join("\n");
    }

    releaseBusy();

    if (clientGone || res.writableEnded) {
      return;
    }

    const outS = tailString(mergedOut, 12000);
    const outE = tailString(mergedErr, 12000);
    sseWrite(res, {
      type: "done",
      ok: finalOk,
      code: finalCode,
      stdout: outS,
      stderr: outE,
      terminalLogs,
      usedElevation: terminalLogs.length > 1,
    });
    try {
      res.end();
    } catch {
      /* ignore */
    }
  });

  child.on("error", (e) => {
    stopBump();
    releaseBusy();
    if (!clientGone && !res.writableEnded) {
      sseWrite(res, { type: "done", ok: false, code: -1, error: String(e.message || e) });
      try {
        res.end();
      } catch {
        /* ignore */
      }
    }
  });
});

router.post("/api/actions/freshclam", async (_req, res) => {
  const r = await runFreshclamWithOptionalElevation();
  res.json({
    ok: r.ok,
    code: r.code,
    stdout: r.stdout,
    stderr: r.stderr,
    usedElevation: r.usedElevation,
    terminalLogs: r.terminalLogs,
  });
});
