import { createAsyncRouter } from "../shared/async-router.js";
import {
  ELEVATED_TIMEOUT_MS,
  resolvePkexec,
  runDarwinAdminBash,
  runWindowsElevatedCmdC,
} from "../shared/elevate.js";
import { combineExecOutput, execQuick, execService } from "../shared/exec.js";
import { readFileSafeSync } from "../shared/files.js";

export const router = createAsyncRouter();

export async function getFirewallStatus() {
  const pl = process.platform;
  if (pl === "darwin") {
    const fw = await execQuick("/usr/libexec/ApplicationFirewall/socketfilterfw", [
      "--getglobalstate",
    ]);
    // State 1 is on, 2 is on and blocking all incoming connections.
    const state = fw.ok ? fw.stdout.match(/State = (\d)/) : null;
    if (state) {
      return { active: state[1] !== "0", source: "macOS Application Firewall", detail: fw.stdout.trim() };
    }
    const def = await execQuick("defaults", ["read", "/Library/Preferences/com.apple.alf", "globalstate"]);
    if (def.ok) {
      const n = parseInt(String(def.stdout).trim(), 10);
      if (!Number.isNaN(n)) {
        return {
          active: n >= 1,
          source: "macOS (alf globalstate)",
          detail: `globalstate=${n} (1+=on)`,
        };
      }
    }
    return { active: null, source: "unknown", detail: "Could not read firewall state" };
  }
  if (pl === "linux") {
    const ufw = await execQuick("ufw", ["status"]);
    if (ufw.ok) {
      const on = /Status:\s*active/i.test(ufw.stdout);
      return { active: on, source: "ufw", detail: ufw.stdout.split("\n")[0] || ufw.stdout.trim() };
    }
    // `ufw status` needs root, but its enabled flag is world-readable.
    const ufwEnabled = readFileSafeSync("/etc/ufw/ufw.conf")?.match(/^ENABLED=(\w+)/m);
    if (ufwEnabled) {
      return { active: ufwEnabled[1] === "yes", source: "ufw", detail: ufwEnabled[0] };
    }
    const fw = await execQuick("firewall-cmd", ["--state"]);
    if (fw.ok) {
      const on = fw.stdout.trim() === "running";
      return { active: on, source: "firewalld", detail: fw.stdout.trim() };
    }
    return { active: null, source: "unknown", detail: "ufw / firewalld not detected" };
  }
  if (pl === "win32") {
    const ns = await execQuick("netsh", ["advfirewall", "show", "allprofiles", "state"]);
    if (ns.ok) {
      const on = /\bON\b/i.test(ns.stdout);
      return { active: on, source: "Windows Defender Firewall", detail: ns.stdout.trim().slice(0, 200) };
    }
    return { active: null, source: "unknown", detail: "netsh advfirewall failed" };
  }
  return { active: null, source: "unknown", detail: "Unsupported platform" };
}

/** Runs the platform's firewall command; the caller verifies the outcome. */
async function setFirewall(enable) {
  const timeout = ELEVATED_TIMEOUT_MS;
  if (process.platform === "darwin") {
    return runDarwinAdminBash(
      `/usr/libexec/ApplicationFirewall/socketfilterfw --setglobalstate ${enable ? "on" : "off"}`,
      { timeout },
    );
  }
  if (process.platform === "linux") {
    const pkexec = await resolvePkexec();
    if (!pkexec) return { ok: false, stdout: "", stderr: "pkexec not found" };
    const { source } = await getFirewallStatus();
    // firewalld has no on/off flag: --reload variants leave it running.
    const command =
      source === "ufw"
        ? ["ufw", enable ? "enable" : "disable"]
        : ["systemctl", enable ? "start" : "stop", "firewalld"];
    return execService(pkexec, command, { timeout });
  }
  if (process.platform === "win32") {
    return runWindowsElevatedCmdC(`netsh advfirewall set allprofiles state ${enable ? "on" : "off"}`, {
      timeout,
    });
  }
  return { ok: false, stdout: "", stderr: "Unsupported platform" };
}

router.post("/api/actions/firewall", async (req, res) => {
  const action = req.body?.action;
  if (action !== "on" && action !== "off") {
    return res.status(400).json({ ok: false, error: "action must be on or off" });
  }
  const enable = action === "on";
  const result = await setFirewall(enable);
  const { active } = await getFirewallStatus();
  res.json({
    ok: result.ok && (active === null || active === enable),
    detail: combineExecOutput(result) || (result.ok ? `The firewall is still ${active ? "on" : "off"}.` : ""),
  });
});
