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

export async function writeFileSafe(p, content) {
  const dir = path.dirname(p);
  await fs.mkdir(dir, { recursive: true });
  const backup = `${p}.bak.${Date.now()}`;
  try {
    await fs.copyFile(p, backup);
  } catch {
    /* first write */
  }
  await fs.writeFile(p, content, "utf8");
  return { backup };
}
