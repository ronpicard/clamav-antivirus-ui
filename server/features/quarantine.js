import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { QUARANTINE_DIR } from "../shared/environment.js";
import { createAsyncRouter } from "../shared/async-router.js";

export const router = createAsyncRouter();

router.get("/api/quarantine", async (_req, res) => {
  try {
    await fs.mkdir(QUARANTINE_DIR, { recursive: true });
    const entries = await fs.readdir(QUARANTINE_DIR);
    const items = [];
    for (const name of entries) {
      if (name.startsWith(".")) continue;
      const full = path.join(QUARANTINE_DIR, name);
      try {
        const st = await fs.stat(full);
        items.push({
          name,
          path: full,
          size: st.size,
          quarantinedAt: st.mtimeMs,
        });
      } catch { /* skip */ }
    }
    items.sort((a, b) => b.quarantinedAt - a.quarantinedAt);
    res.json({ dir: QUARANTINE_DIR, items });
  } catch (e) {
    res.status(500).json({ error: String(e.message || e) });
  }
});

router.post("/api/quarantine/delete", async (req, res) => {
  const name = req.body?.name;
  if (!name || typeof name !== "string") {
    return res.status(400).json({ ok: false, error: "name is required" });
  }
  if (name.includes("/") || name.includes("\\") || name === ".." || name === ".") {
    return res.status(400).json({ ok: false, error: "Invalid filename" });
  }
  const full = path.join(QUARANTINE_DIR, name);
  if (!full.startsWith(path.resolve(QUARANTINE_DIR) + path.sep) && full !== path.resolve(QUARANTINE_DIR)) {
    return res.status(400).json({ ok: false, error: "Path escapes quarantine" });
  }
  try {
    await fs.unlink(full);
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ ok: false, error: String(e.message || e) });
  }
});

router.post("/api/quarantine/restore", async (req, res) => {
  const name = req.body?.name;
  const destination = req.body?.destination;
  if (!name || typeof name !== "string") {
    return res.status(400).json({ ok: false, error: "name is required" });
  }
  if (name.includes("/") || name.includes("\\") || name === ".." || name === ".") {
    return res.status(400).json({ ok: false, error: "Invalid filename" });
  }
  const src = path.join(QUARANTINE_DIR, name);
  const home = os.homedir();
  const dest = destination
    ? path.resolve(String(destination))
    : path.join(home, "Desktop", name);
  if (!dest.startsWith(home + path.sep) && dest !== home) {
    return res.status(400).json({ ok: false, error: "Destination must be under your home directory" });
  }
  try {
    await fs.mkdir(path.dirname(dest), { recursive: true });
    await fs.rename(src, dest);
    res.json({ ok: true, restoredTo: dest });
  } catch (e) {
    res.status(500).json({ ok: false, error: String(e.message || e) });
  }
});

router.post("/api/quarantine/delete-all", async (_req, res) => {
  try {
    const entries = await fs.readdir(QUARANTINE_DIR);
    let deleted = 0;
    for (const name of entries) {
      if (name.startsWith(".")) continue;
      try {
        await fs.unlink(path.join(QUARANTINE_DIR, name));
        deleted++;
      } catch { /* skip */ }
    }
    res.json({ ok: true, deleted });
  } catch (e) {
    res.status(500).json({ ok: false, error: String(e.message || e) });
  }
});
