import path from "node:path";
import fs from "node:fs/promises";
import { CLAMD_CONF, FRESHCLAM_CONF } from "../shared/environment.js";
import { readFileSafe, writeFileSafe } from "../shared/files.js";
import { createAsyncRouter } from "../shared/async-router.js";

export const router = createAsyncRouter();

const defaultsDir = path.join(import.meta.dirname, "..", "defaults");

async function loadDefaultConf(which) {
  const name = which === "freshclam" ? "freshclam.conf" : "clamd.conf";
  const p = path.join(defaultsDir, name);
  return await fs.readFile(p, "utf8");
}

router.get("/api/config/:which", async (req, res) => {
  const which = req.params.which;
  const file = which === "freshclam" ? FRESHCLAM_CONF : CLAMD_CONF;
  if (which !== "clamd" && which !== "freshclam") {
    return res.status(400).json({ error: "Invalid config name" });
  }
  const r = await readFileSafe(file);
  if (!r.ok) return res.status(404).json({ error: r.error });
  res.json({ path: file, content: r.content });
});

router.put("/api/config/:which", async (req, res) => {
  const which = req.params.which;
  const file = which === "freshclam" ? FRESHCLAM_CONF : CLAMD_CONF;
  if (which !== "clamd" && which !== "freshclam") {
    return res.status(400).json({ error: "Invalid config name" });
  }
  const { content } = req.body || {};
  if (typeof content !== "string") {
    return res.status(400).json({ error: "Body must include string content" });
  }
  try {
    const { backup } = await writeFileSafe(file, content);
    res.json({ ok: true, path: file, backup });
  } catch (e) {
    res.status(500).json({ error: String(e.message || e) });
  }
});

router.post("/api/config/reset", async (req, res) => {
  const which = req.body?.which;
  const scope = which === "clamd" || which === "freshclam" ? which : "both";
  try {
    const out = {};
    if (scope === "both" || scope === "clamd") {
      const content = await loadDefaultConf("clamd");
      const { backup } = await writeFileSafe(CLAMD_CONF, content);
      out.clamd = { path: CLAMD_CONF, backup };
    }
    if (scope === "both" || scope === "freshclam") {
      const content = await loadDefaultConf("freshclam");
      const { backup } = await writeFileSafe(FRESHCLAM_CONF, content);
      out.freshclam = { path: FRESHCLAM_CONF, backup };
    }
    res.json({ ok: true, ...out });
  } catch (e) {
    res.status(500).json({ error: String(e.message || e) });
  }
});
