import path from "node:path";
import os from "node:os";
import fsSync from "node:fs";
import fs from "node:fs/promises";
import { SCAN_ROOT } from "../shared/environment.js";

function resolveScanTarget(userPath) {
  const normalized = path.normalize(userPath || "").replace(/^(\.\.(\/|\\|$))+/, "");
  const full = path.resolve(SCAN_ROOT, normalized);
  const root = path.resolve(SCAN_ROOT);
  if (!full.startsWith(root + path.sep) && full !== root) {
    return null;
  }
  return full;
}

export function fullSystemScanRoot() {
  if (process.platform === "win32") {
    const drive = process.env.SystemDrive || "C:";
    return path.normalize(`${drive}\\`);
  }
  return "/";
}

/** Absolute paths must stay under home or the app scan folder. Relative paths use SCAN_ROOT jail. */
function resolveCustomScanTarget(userPath) {
  const p = String(userPath ?? ".").trim();
  if (!p) return null;
  if (path.isAbsolute(p)) {
    const resolved = path.resolve(p);
    const home = path.resolve(os.homedir());
    const scan = path.resolve(SCAN_ROOT);
    const underHome = resolved === home || resolved.startsWith(home + path.sep);
    const underScan = resolved === scan || resolved.startsWith(scan + path.sep);
    if (underHome || underScan) return resolved;
    return null;
  }
  return resolveScanTarget(p);
}

export function standardScanDirs() {
  const home = os.homedir();
  const candidates = [
    path.join(home, "Downloads"),
    path.join(home, "Documents"),
    path.join(home, "Desktop"),
    path.join(home, "Applications"),
    SCAN_ROOT,
  ];
  if (process.platform === "win32") {
    const userProfile = process.env.USERPROFILE || home;
    candidates.push(path.join(userProfile, "AppData", "Local", "Temp"));
  } else {
    candidates.push("/tmp");
  }
  const existing = [];
  for (const d of candidates) {
    try {
      if (fsSync.existsSync(d) && fsSync.statSync(d).isDirectory()) {
        if (!existing.includes(d)) existing.push(d);
      }
    } catch { /* skip */ }
  }
  return existing.length > 0 ? existing : [home];
}

export function resolveScanRequest(body) {
  const mode = body?.mode || "custom";
  if (mode === "quick") {
    const dirs = standardScanDirs();
    return { target: dirs.join("\n"), targets: dirs, mode: "quick" };
  }
  if (mode === "full") {
    const t = fullSystemScanRoot();
    return { target: t, targets: [t], mode: "full" };
  }
  const target = resolveCustomScanTarget(body?.path);
  return target ? { target, targets: [target], mode: "custom" } : { target: null, targets: [], mode: "custom" };
}

export function scanTargetLabel(mode, target) {
  if (mode === "quick") return "Standard scan (Downloads, Documents, Desktop, …)";
  if (mode === "full") return "Full system";
  const rel = path.relative(path.resolve(SCAN_ROOT), target);
  if (rel && !rel.startsWith("..")) return rel || ".";
  return target;
}

async function countFilesRecursive(root, { maxFiles, deadline }) {
  let count = 0;
  let st;
  try {
    st = await fs.stat(root);
  } catch {
    return { count: 1, partial: false };
  }
  if (!st.isDirectory()) return { count: 1, partial: false };
  let partial = false;
  const stack = [root];
  while (stack.length) {
    if (Date.now() > deadline || count >= maxFiles) {
      partial = true;
      break;
    }
    const dir = stack.pop();
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ent of entries) {
      if (Date.now() > deadline) {
        return { count: Math.max(1, count), partial: true };
      }
      const p = path.join(dir, ent.name);
      if (ent.isDirectory()) stack.push(p);
      else if (ent.isFile()) {
        count++;
        if (count >= maxFiles) return { count, partial: true };
      }
    }
  }
  return { count: Math.max(1, count), partial };
}

export async function countScanTargets(targetPath) {
  const st = await fs.stat(targetPath).catch(() => null);
  if (!st) return { total: 1, partial: false };
  if (!st.isDirectory()) return { total: 1, partial: false };
  const { count, partial } = await countFilesRecursive(targetPath, {
    maxFiles: 500_000,
    deadline: Date.now() + 12_000,
  });
  return { total: Math.max(1, count), partial };
}
