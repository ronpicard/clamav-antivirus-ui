import crypto from "node:crypto";
import fs from "node:fs/promises";
import { constants, createReadStream } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createAsyncRouter } from "../shared/async-router.js";
import { QUARANTINE_DIR } from "../shared/environment.js";
import { isInside } from "../shared/paths.js";
import { forgetQuarantined, quarantineRecords } from "./quarantine-records.js";
import { trustRestoredFile } from "./realtime.js";
import { updateSettings } from "./settings.js";

export const router = createAsyncRouter();

/** Files the OS drops into folders. Other dotfiles are real quarantined items. */
const OS_METADATA_FILES = new Set([".DS_Store", ".localized"]);

function isPlainFileName(name) {
  return typeof name === "string" && name !== "" && name !== "." && name !== ".." && path.basename(name) === name;
}

async function quarantinedNames() {
  const entries = await fs.readdir(QUARANTINE_DIR);
  return entries.filter((name) => !OS_METADATA_FILES.has(name));
}

/**
 * Move `source` to `destination`, appending " (1)", " (2)"… instead of
 * overwriting. COPYFILE_EXCL makes the check atomic and also works across
 * filesystems, where rename() fails with EXDEV.
 */
export async function moveWithoutOverwrite(source, destination) {
  const { dir, name, ext } = path.parse(destination);
  for (let attempt = 0; ; attempt++) {
    const target = attempt === 0 ? destination : path.join(dir, `${name} (${attempt})${ext}`);
    try {
      await fs.copyFile(source, target, constants.COPYFILE_EXCL);
    } catch (error) {
      if (error.code === "EEXIST") continue;
      throw error;
    }
    await fs.unlink(source);
    return target;
  }
}

router.get("/api/quarantine", async (_req, res) => {
  await fs.mkdir(QUARANTINE_DIR, { recursive: true });
  const records = quarantineRecords();
  const items = [];
  for (const name of await quarantinedNames()) {
    const full = path.join(QUARANTINE_DIR, name);
    const stats = await fs.lstat(full).catch(() => null);
    if (!stats) continue;
    const { threat = null, originalPath = null, quarantinedAt = stats.mtimeMs } = records[name] ?? {};
    items.push({ name, path: full, size: stats.size, quarantinedAt, threat, originalPath });
  }
  items.sort((a, b) => b.quarantinedAt - a.quarantinedAt);
  res.json({ dir: QUARANTINE_DIR, items });
});

router.post("/api/quarantine/delete", async (req, res) => {
  const name = req.body?.name;
  if (!isPlainFileName(name)) return res.status(400).json({ ok: false, error: "Invalid filename" });
  await fs.unlink(path.join(QUARANTINE_DIR, name));
  await forgetQuarantined([name]);
  res.json({ ok: true });
});

/** The checksum lets people look the file up without uploading it anywhere. */
router.post("/api/quarantine/inspect", async (req, res) => {
  const name = req.body?.name;
  if (!isPlainFileName(name)) return res.status(400).json({ ok: false, error: "Invalid filename" });
  const hash = crypto.createHash("sha256");
  for await (const chunk of createReadStream(path.join(QUARANTINE_DIR, name))) hash.update(chunk);
  res.json({ ok: true, sha256: hash.digest("hex") });
});

/** Where a restored file goes: back where it was, or the Desktop when that is unknown or outside the home folder. */
function defaultRestorePath(name) {
  const home = os.homedir();
  const original = quarantineRecords()[name]?.originalPath;
  return original && isInside(home, original) ? original : path.join(home, "Desktop", name);
}

router.post("/api/quarantine/restore", async (req, res) => {
  const { name, destination, exclude } = req.body ?? {};
  if (!isPlainFileName(name)) return res.status(400).json({ ok: false, error: "Invalid filename" });
  const home = os.homedir();
  const target = destination ? path.resolve(String(destination)) : defaultRestorePath(name);
  if (target === home || !isInside(home, target)) {
    return res.status(400).json({ ok: false, error: "Destination must be under your home directory" });
  }
  const source = path.join(QUARANTINE_DIR, name);
  await fs.mkdir(path.dirname(target), { recursive: true });
  // Before the move: the watcher can report the new file immediately.
  await trustRestoredFile(source);
  const restoredTo = await moveWithoutOverwrite(source, target);
  await forgetQuarantined([name]);
  if (exclude === true) {
    await updateSettings((settings) => ({ ...settings, exclusions: [...settings.exclusions, restoredTo] }));
  }
  res.json({ ok: true, restoredTo, excluded: exclude === true });
});

router.post("/api/quarantine/delete-all", async (_req, res) => {
  const deleted = [];
  const failed = [];
  for (const name of await quarantinedNames()) {
    try {
      await fs.unlink(path.join(QUARANTINE_DIR, name));
      deleted.push(name);
    } catch {
      failed.push(name);
    }
  }
  await forgetQuarantined(deleted);
  res.json({
    ok: failed.length === 0,
    deleted: deleted.length,
    error: failed.length ? `Deleted ${deleted.length}; could not delete: ${failed.join(", ")}` : undefined,
  });
});
