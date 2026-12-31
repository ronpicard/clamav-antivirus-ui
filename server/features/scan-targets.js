import path from "node:path";
import os from "node:os";
import fsSync from "node:fs";
import fs from "node:fs/promises";
import { QUARANTINE_DIR, SCAN_ROOT } from "../shared/environment.js";
import { isInside, realPath, withoutNestedPaths } from "../shared/paths.js";
import { isExcluded } from "./settings.js";

/**
 * Folders no scan should descend into. Quarantine would be re-detected on every
 * scan; the rest are virtual file systems, plus the macOS mount point through
 * which the whole data volume is reachable a second time.
 */
export function excludedScanDirs(platform = process.platform) {
  const dirs = [realPath(QUARANTINE_DIR)];
  if (platform === "darwin") dirs.push("/dev", "/System/Volumes");
  else if (platform !== "win32") dirs.push("/proc", "/sys", "/dev");
  return dirs;
}

export function fullSystemScanRoot() {
  if (process.platform === "win32") {
    const drive = process.env.SystemDrive || "C:";
    return path.normalize(`${drive}\\`);
  }
  return "/";
}

/** Custom targets must stay under the home or scan folder; relative ones start at the latter. */
export function resolveCustomScanTarget(userPath) {
  const requested = String(userPath ?? ".").trim();
  if (!requested) return null;
  const resolved = path.resolve(SCAN_ROOT, requested);
  return isInside(os.homedir(), resolved) || isInside(SCAN_ROOT, resolved) ? realPath(resolved) : null;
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
        existing.push(realPath(d));
      }
    } catch { /* skip */ }
  }
  return existing.length > 0 ? withoutNestedPaths(existing) : [home];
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
  const requested = Array.isArray(body?.paths) ? body.paths : [body?.path];
  const resolved = requested.map(resolveCustomScanTarget);
  if (!resolved.length || resolved.includes(null)) return { target: null, targets: [], mode: "custom" };
  const targets = withoutNestedPaths(resolved);
  return { target: targets.join("\n"), targets, mode: "custom" };
}

export function scanTargetLabel(mode, target) {
  if (mode === "quick") return "Quick scan";
  if (mode === "full") return "Full scan";
  const targets = target.split("\n");
  return targets.length > 1 ? `${targets.length} locations` : path.basename(target) || target;
}

const COUNT_MAX_FILES = 500_000;
const COUNT_TIME_LIMIT_MS = 12_000;

/**
 * Count the files under `targets` for the progress bar. `partial` means a limit
 * was hit, so the real total is higher.
 */
export async function countScanTargets(targets, isCancelled = () => false) {
  const excluded = new Set(excludedScanDirs());
  const deadline = Date.now() + COUNT_TIME_LIMIT_MS;
  const pending = [];
  let count = 0;
  for (const target of targets) {
    const stat = await fs.stat(target).catch(() => null);
    if (stat?.isDirectory()) pending.push(target);
    else count++;
  }
  while (pending.length) {
    if (isCancelled() || Date.now() > deadline || count >= COUNT_MAX_FILES) {
      return { total: count, partial: true };
    }
    const dir = pending.pop();
    if (excluded.has(dir) || isExcluded(dir)) continue;
    const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (entry.isDirectory()) pending.push(path.join(dir, entry.name));
      else if (entry.isFile()) count++;
    }
  }
  return { total: count, partial: false };
}
