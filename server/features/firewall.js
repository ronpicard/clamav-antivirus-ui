import { execQuick, runCmd } from "../shared/exec.js";
import { resolvePkexec, runDarwinAdminBash, runWindowsElevatedCmdC } from "../shared/elevate.js";
import { createAsyncRouter } from "../shared/async-router.js";

export const router = createAsyncRouter();

export async function getFirewallStatus() {
  const pl = process.platform;
  if (pl === "darwin") {
    const fw = await execQuick("/usr/libexec/ApplicationFirewall/socketfilterfw", [
      "--getglobalstate",
    ]);
    if (fw.ok && /Firewall is enabled/i.test(fw.stdout)) {
      return { active: true, source: "macOS Application Firewall", detail: fw.stdout.trim() };
    }
    if (fw.ok && /Firewall is disabled/i.test(fw.stdout)) {
      return { active: false, source: "macOS Application Firewall", detail: fw.stdout.trim() };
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

router.post("/api/actions/firewall", async (req, res) => {
  const action = req.body?.action;
  if (!["on", "off"].includes(action)) {
    return res.status(400).json({ ok: false, error: "action must be on or off" });
  }
  const pl = process.platform;
  try {
    if (pl === "darwin") {
      const flag = action === "on" ? "--setglobalstate" : "--setglobalstate";
      const val = action === "on" ? "on" : "off";
      const r = await runDarwinAdminBash(
        `/usr/libexec/ApplicationFirewall/socketfilterfw ${flag} ${val}`,
        { timeout: 15_000 },
      );
      const combined = `${r.stdout}\n${r.stderr}`.trim();
      const ok = r.ok || /enabled|disabled/i.test(combined);
      return res.json({ ok, detail: combined });
    }
    if (pl === "linux") {
      const pk = await resolvePkexec();
      if (!pk) return res.json({ ok: false, detail: "pkexec not found" });
      const ufwR = await runCmd(pk, ["ufw", action === "on" ? "enable" : "disable"], { timeout: 15_000 });
      if (ufwR.code === 0) return res.json({ ok: true, detail: (ufwR.stdout + ufwR.stderr).trim() });
      const fwR = await runCmd(pk, ["firewall-cmd", action === "on" ? "--reload" : "--complete-reload"], { timeout: 15_000 });
      return res.json({ ok: fwR.code === 0, detail: (fwR.stdout + fwR.stderr).trim() });
    }
    if (pl === "win32") {
      const val = action === "on" ? "on" : "off";
      const r = await runWindowsElevatedCmdC(`netsh advfirewall set allprofiles state ${val}`, { timeout: 15_000 });
      return res.json({ ok: r.ok, detail: (r.stdout + r.stderr).trim() });
    }
    res.json({ ok: false, detail: "Unsupported platform" });
  } catch (e) {
    res.status(500).json({ ok: false, detail: String(e.message || e) });
  }
});
