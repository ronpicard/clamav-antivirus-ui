import path from "node:path";
import fs from "node:fs/promises";
import { CLAMD_CONF, FRESHCLAM_CONF } from "../shared/environment.js";
import { readFileSafe, writeFileSafe } from "../shared/files.js";
import { createAsyncRouter } from "../shared/async-router.js";

export const router = createAsyncRouter();

const defaultsDir = path.join(import.meta.dirname, "..", "defaults");

/**
 * The starter files use Debian paths. Point them at the folders this platform's
 * ClamAV actually uses, otherwise a reset leaves the daemon unable to start.
 */
export function localizeDefaultConf(content, platform, confPath) {
  if (platform === "darwin") {
    const prefix = confPath.replace(/\/etc\/clamav\/[^/]+$/, "");
    return content
      .replace(/\/(?:var\/)?run\/clamav|\/var\/(?:lib|log)\/clamav/g, (dir) =>
        `${prefix}${dir.replace(/^\/run\//, "/var/run/")}`,
      )
      .replaceAll("/clamd.ctl", "/clamd.sock");
  }
  if (platform === "win32") {
    const dir = path.win32.dirname(confPath);
    return content
      .replace(/^(LocalSocket|FixStaleSocket|PidFile|NotifyClamd) .*\n/gm, "")
      .replaceAll("/var/lib/clamav", path.win32.join(dir, "database"))
      .replaceAll("/var/log/clamav/clamd.log", path.win32.join(dir, "clamd.log"));
  }
  return content;
}

async function loadDefaultConf(which) {
  const confPath = which === "freshclam" ? FRESHCLAM_CONF : CLAMD_CONF;
  const content = await fs.readFile(path.join(defaultsDir, `${which}.conf`), "utf8");
  return localizeDefaultConf(content, process.platform, confPath);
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
