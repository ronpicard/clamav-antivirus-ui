import fsSync from "node:fs";
import os from "node:os";
import path from "node:path";
import { createAsyncRouter } from "../shared/async-router.js";
import { SCAN_ROOT } from "../shared/environment.js";
import { createJsonStore } from "../shared/json-store.js";
import { isInside, realPath } from "../shared/paths.js";

export const router = createAsyncRouter();

const isPath = (value) => typeof value === "string" && path.isAbsolute(value) && !/[\r\n\0]/.test(value);
const pathList = (value) => (Array.isArray(value) ? [...new Set(value.filter(isPath).map((p) => path.resolve(p)))] : []);

/** `watchedFolders: null` means "the default folders". */
function normalize(raw) {
  return {
    watchedFolders: Array.isArray(raw?.watchedFolders) ? pathList(raw.watchedFolders) : null,
    exclusions: pathList(raw?.exclusions),
  };
}

const store = createJsonStore(path.join(SCAN_ROOT, ".clamav-gui-settings.json"), normalize);
const listeners = [];
let current = store.read();

export const getSettings = () => current;
export const onSettingsChange = (listener) => listeners.push(listener);

export async function updateSettings(change) {
  const previous = current;
  current = await store.update(change);
  for (const listener of listeners) listener(current, previous);
  return current;
}

export const isExcluded = (candidate) => current.exclusions.some((excluded) => isInside(realPath(excluded), candidate));

/** Returns an error message, or null when the change can be stored. */
export function validateSettings({ watchedFolders, exclusions }) {
  if (watchedFolders !== undefined && watchedFolders !== null) {
    const valid =
      Array.isArray(watchedFolders) &&
      watchedFolders.length > 0 &&
      watchedFolders.every((p) => isPath(p) && fsSync.statSync(p, { throwIfNoEntry: false })?.isDirectory());
    if (!valid) return "Watched folders must be existing folders, and there must be at least one";
  }
  if (exclusions !== undefined) {
    if (!Array.isArray(exclusions) || !exclusions.every(isPath)) return "Exclusions must be absolute paths";
    // Skipping one of these would quietly switch protection off.
    if (exclusions.some((p) => isInside(p, os.homedir()))) return "Your whole home folder can't be excluded";
  }
  return null;
}

router.get("/api/settings", (_req, res) => {
  res.json(current);
});

router.put("/api/settings", async (req, res) => {
  const { watchedFolders, exclusions } = req.body ?? {};
  const error = validateSettings({ watchedFolders, exclusions });
  if (error) return res.status(400).json({ error });
  res.json(
    await updateSettings((settings) => ({
      watchedFolders: watchedFolders === undefined ? settings.watchedFolders : watchedFolders,
      exclusions: exclusions ?? settings.exclusions,
    })),
  );
});
