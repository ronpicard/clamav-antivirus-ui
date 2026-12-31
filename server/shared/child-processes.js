import { spawn } from "node:child_process";
import { SAFE_CWD } from "./environment.js";

const running = new Set();

/** Spawn a long-running tool that must not outlive the helper. */
export function spawnTracked(command, args, options = {}) {
  const child = spawn(command, args, { cwd: SAFE_CWD, env: process.env, ...options });
  running.add(child);
  const forget = () => running.delete(child);
  child.once("error", forget);
  child.once("exit", forget);
  return child;
}

function killTrackedChildren() {
  for (const child of running) child.kill("SIGTERM");
}

/**
 * The desktop shell holds the other end of our stdin. It closes when the shell
 * quits, crashes or is force-killed, so scans never keep running unattended.
 */
export function exitWithParent() {
  if (process.env.CLAMAV_GUI_EXIT_WITH_PARENT !== "1") return;
  const shutDown = () => {
    killTrackedChildren();
    process.exit(0);
  };
  process.stdin.on("end", shutDown);
  process.stdin.on("close", shutDown);
  process.stdin.on("error", shutDown);
  process.stdin.resume();
}
