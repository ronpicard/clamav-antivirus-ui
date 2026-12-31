import path from "node:path";
import fsSync from "node:fs";
import os from "node:os";
import { fileURLToPath } from "node:url";

export const __dirname = path.dirname(fileURLToPath(import.meta.url));

function hostDefaultConfPaths() {
  const pl = process.platform;
  if (pl === "darwin") {
    const armDir = "/opt/homebrew/etc/clamav";
    const intelDir = "/usr/local/etc/clamav";
    if (fsSync.existsSync(path.join(armDir, "clamd.conf"))) {
      return { clamd: path.join(armDir, "clamd.conf"), freshclam: path.join(armDir, "freshclam.conf") };
    }
    if (fsSync.existsSync(path.join(intelDir, "clamd.conf"))) {
      return { clamd: path.join(intelDir, "clamd.conf"), freshclam: path.join(intelDir, "freshclam.conf") };
    }
    return { clamd: path.join(armDir, "clamd.conf"), freshclam: path.join(armDir, "freshclam.conf") };
  }
  if (pl === "win32") {
    const pf = process.env.ProgramFiles || "C:\\Program Files";
    return {
      clamd: path.join(pf, "ClamAV", "clamd.conf"),
      freshclam: path.join(pf, "ClamAV", "freshclam.conf"),
    };
  }
  return {
    clamd: "/etc/clamav/clamd.conf",
    freshclam: "/etc/clamav/freshclam.conf",
  };
}

const hostPaths = hostDefaultConfPaths();

function defaultScanRoot() {
  return path.join(os.homedir(), "Documents", "ClamAV-Scan");
}

export const PORT = Number(process.env.PORT) || 3000;

export const BIND_HOST = process.env.BIND_HOST || "127.0.0.1";

export const CLAMD_CONF = process.env.CLAMD_CONF || hostPaths.clamd;

export const FRESHCLAM_CONF = process.env.FRESHCLAM_CONF || hostPaths.freshclam;

export const SCAN_ROOT = process.env.SCAN_ROOT || defaultScanRoot();

export const QUARANTINE_DIR = process.env.QUARANTINE_DIR || path.join(os.homedir(), "Documents", "ClamAV-Quarantine");

export const ELEVATE_SERVICES = process.env.CLAMAV_GUI_NO_ELEVATE !== "1";

export const clientDist =
  process.env.CLIENT_DIST || path.join(__dirname, "..", "..", "client", "dist");

export const SAFE_CWD = (() => {
  const home = os.homedir();
  if (home && fsSync.existsSync(home)) return home;
  if (fsSync.existsSync("/tmp")) return "/tmp";
  return "/";
})();

const EXTRA_PATH_DIRS = [
  "/opt/homebrew/bin",
  "/opt/homebrew/sbin",
  "/usr/local/bin",
  "/usr/local/sbin",
  "/usr/bin",
  "/usr/sbin",
  ...(process.platform === "win32"
    ? [
        path.join(process.env.ProgramFiles || "C:\\Program Files", "ClamAV"),
        path.join(process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)", "ClamAV"),
      ]
    : []),
];

(() => {
  const current = process.env.PATH || "";
  const sep = process.platform === "win32" ? ";" : ":";
  const parts = current.split(sep);
  const missing = EXTRA_PATH_DIRS.filter(
    (d) => !parts.includes(d) && fsSync.existsSync(d),
  );
  if (missing.length) {
    process.env.PATH = [...missing, ...parts].join(sep);
  }
})();

function resolveBinary(name) {
  const dirs = (process.env.PATH || "").split(process.platform === "win32" ? ";" : ":");
  // No .cmd/.bat: Node 20.12+ refuses to spawn them without shell:true
  // (CVE-2024-27980), and ClamAV ships .exe binaries anyway.
  const exts = process.platform === "win32" ? ["", ".exe"] : [""];
  for (const dir of dirs) {
    for (const ext of exts) {
      const full = path.join(dir, name + ext);
      try {
        if (fsSync.existsSync(full) && fsSync.statSync(full).isFile()) return full;
      } catch { /* skip */ }
    }
  }
  return name;
}

export const CLAMDSCAN_BIN = resolveBinary("clamdscan");

export const CLAMSCAN_BIN = resolveBinary("clamscan");

export const FRESHCLAM_BIN = resolveBinary("freshclam");

// clamdscan file handoff: --fdpass (Unix fd-passing) does not exist on the
// Windows build; stream file contents over the clamd socket there instead.
export const CLAMDSCAN_PASS_FLAG = process.platform === "win32" ? "--stream" : "--fdpass";
