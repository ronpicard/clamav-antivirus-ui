const TERMINAL_LOG_MAX_CHARS = 56_000;

function truncateTerminalText(s) {
  const t = String(s ?? "");
  if (t.length <= TERMINAL_LOG_MAX_CHARS) return t;
  return `${t.slice(0, TERMINAL_LOG_MAX_CHARS)}\n… [truncated, total ${t.length} characters]`;
}

export function terminalLogEntry({ label, argv, stdout, stderr, code, extra }) {
  const c = typeof code === "number" ? code : 1;
  return {
    label: label || "",
    argv: Array.isArray(argv) ? argv : argv ? [String(argv)] : [],
    stdout: truncateTerminalText(stdout),
    stderr: truncateTerminalText(stderr),
    code: c,
    ok: c === 0,
    ...(extra && typeof extra === "object" ? extra : {}),
  };
}

export function logFromRunCmd(label, cmd, args, r, extra) {
  return terminalLogEntry({
    label,
    argv: [cmd, ...(Array.isArray(args) ? args : [])],
    stdout: r.stdout,
    stderr: r.stderr,
    code: r.code,
    extra,
  });
}

export function logFromExecService(label, cmd, args, r, extra) {
  return terminalLogEntry({
    label,
    argv: [cmd, ...(Array.isArray(args) ? args : [])],
    stdout: r.stdout,
    stderr: r.stderr,
    code: r.ok ? 0 : 1,
    extra,
  });
}
