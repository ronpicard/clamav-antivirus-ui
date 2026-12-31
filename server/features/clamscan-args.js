import fsSync from "node:fs";
import { CLAMD_CONF } from "../shared/environment.js";
import { readFileSafeSync } from "../shared/files.js";
import { realPath } from "../shared/paths.js";
import { excludedScanDirs } from "./scan-targets.js";
import { getSettings } from "./settings.js";

/** `--database` for clamscan when clamd.conf names a signature folder that exists. */
export function databaseArgs() {
  const match = readFileSafeSync(CLAMD_CONF)?.match(/^\s*DatabaseDirectory\s+(.+)$/im);
  const dir = match?.[1].trim();
  return dir && fsSync.existsSync(dir) ? ["--database", dir] : [];
}

const regexEscape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** clamscan takes POSIX regexes, matched against each path: --exclude for files, --exclude-dir for folders. */
export function exclusionArgs(exclusions = getSettings().exclusions.map(realPath)) {
  return [
    ...[...excludedScanDirs(), ...exclusions].map((dir) => `--exclude-dir=^${regexEscape(dir)}(/|$)`),
    ...exclusions.map((file) => `--exclude=^${regexEscape(file)}$`),
  ];
}
