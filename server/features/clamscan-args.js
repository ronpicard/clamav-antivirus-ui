import fsSync from "node:fs";
import { CLAMD_CONF } from "../shared/environment.js";
import { readFileSafeSync } from "../shared/files.js";

/** `--database` for clamscan when clamd.conf names a signature folder that exists. */
export function databaseArgs() {
  const match = readFileSafeSync(CLAMD_CONF)?.match(/^\s*DatabaseDirectory\s+(.+)$/im);
  const dir = match?.[1].trim();
  return dir && fsSync.existsSync(dir) ? ["--database", dir] : [];
}
