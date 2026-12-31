import fs from "node:fs/promises";
import fsSync from "node:fs";
import path from "node:path";

export async function readFileSafe(p) {
  try {
    const data = await fs.readFile(p, "utf8");
    return { ok: true, content: data };
  } catch (e) {
    return { ok: false, error: String(e.message || e) };
  }
}

export function readFileSafeSync(p) {
  try {
    return fsSync.readFileSync(p, "utf8");
  } catch {
    return null;
  }
}

/**
 * Back up `p`, then overwrite it. Returns the backup path, or null when there
 * was nothing to back up. A failed backup aborts the write.
 */
export async function writeFileSafe(p, content) {
  await fs.mkdir(path.dirname(p), { recursive: true });
  let backup = `${p}.bak.${Date.now()}`;
  try {
    await fs.copyFile(p, backup);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    backup = null;
  }
  await fs.writeFile(p, content, "utf8");
  return { backup };
}
