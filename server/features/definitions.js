import fs from "node:fs/promises";
import path from "node:path";
import { CLAMD_CONF, FRESHCLAM_CONF } from "../shared/environment.js";
import { readFileSafeSync } from "../shared/files.js";

const SIGNATURE_FILE = /\.(cvd|cld|cud|hdb|hsb|ndb|ldb|yara?)$/i;

function signatureDirs() {
  const configured = [CLAMD_CONF, FRESHCLAM_CONF].flatMap((conf) => {
    const match = readFileSafeSync(conf)?.match(/^\s*DatabaseDirectory\s+(.+)$/im);
    return match ? [match[1].trim()] : [];
  });
  if (configured.length) return configured;
  if (process.platform === "win32") return [path.join(path.dirname(CLAMD_CONF), "database")];
  if (process.platform !== "darwin") return ["/var/lib/clamav"];
  return ["/opt/homebrew/var/lib/clamav", "/usr/local/var/lib/clamav"];
}

/**
 * Whether virus definitions are present. ClamAV installs without any, and every
 * scan then fails. `installed` is null when no known signature folder is readable.
 */
export async function definitionsStatus(dirs = signatureDirs()) {
  let readable = false;
  let updatedAt = null;
  for (const dir of dirs) {
    const names = await fs.readdir(dir).catch(() => null);
    if (!names) continue;
    readable = true;
    for (const name of names.filter((n) => SIGNATURE_FILE.test(n))) {
      const stat = await fs.stat(path.join(dir, name)).catch(() => null);
      if (stat) updatedAt = Math.max(updatedAt ?? 0, stat.mtimeMs);
    }
  }
  return { installed: readable ? updatedAt !== null : null, updatedAt };
}
