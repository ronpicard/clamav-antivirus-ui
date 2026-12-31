import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createAsyncRouter } from "../shared/async-router.js";
import { isInside } from "../shared/paths.js";

export const router = createAsyncRouter();

/** List one folder for the folder picker. Only the home folder can be browsed. */
router.get("/api/browse", async (req, res) => {
  const home = os.homedir();
  const folder = path.resolve(home, typeof req.query.path === "string" ? req.query.path : ".");
  if (!isInside(home, folder)) return res.status(400).json({ error: "Only your home folder can be browsed" });
  let entries;
  try {
    entries = await fs.readdir(folder, { withFileTypes: true });
  } catch (error) {
    const reason = error.code === "ENOENT" ? "That folder no longer exists" : "That folder can't be opened";
    return res.status(error.code === "ENOENT" ? 404 : 403).json({ error: reason });
  }
  const items = entries
    .filter((entry) => !entry.name.startsWith(".") && (entry.isDirectory() || entry.isFile()))
    .map((entry) => ({
      name: entry.name,
      path: path.join(folder, entry.name),
      kind: entry.isDirectory() ? "folder" : "file",
    }))
    .sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === "folder" ? -1 : 1));
  res.json({ path: folder, home, parent: folder === home ? null : path.dirname(folder), items });
});
