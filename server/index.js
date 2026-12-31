import fs from "node:fs/promises";
import path from "node:path";
import express from "express";

import { router as browseRouter } from "./features/browse.js";
import { router as clamdServiceRouter } from "./features/clamd-service.js";
import { router as configRouter } from "./features/config.js";
import { router as cronRouter } from "./features/cron.js";
import { router as dnsRouter } from "./features/dns.js";
import { router as firewallRouter } from "./features/firewall.js";
import { router as freshclamRouter } from "./features/freshclam.js";
import { router as healthRouter } from "./features/health.js";
import { router as installRouter } from "./features/install.js";
import { router as quarantineRouter } from "./features/quarantine.js";
import { router as realtimeRouter } from "./features/realtime.js";
import { router as scanRouter } from "./features/scan.js";
import { router as settingsRouter } from "./features/settings.js";
import { BIND_HOST, PORT, QUARANTINE_DIR, SCAN_ROOT, clientDist } from "./shared/environment.js";
import { exitWithParent } from "./shared/child-processes.js";
import { requireLocalOrigin } from "./shared/local-origin-guard.js";

const NO_STORE = "no-cache, no-store, must-revalidate";

const app = express();
app.use(requireLocalOrigin);
app.use(express.json({ limit: "2mb" }));

app.use(
  healthRouter,
  installRouter,
  configRouter,
  freshclamRouter,
  clamdServiceRouter,
  firewallRouter,
  dnsRouter,
  scanRouter,
  quarantineRouter,
  cronRouter,
  realtimeRouter,
  settingsRouter,
  browseRouter,
);

app.use("/api", (_req, res) => {
  res.status(404).json({ error: "Unknown API route" });
});

app.use(
  express.static(clientDist, {
    etag: false,
    setHeaders(res, filePath) {
      if (filePath.endsWith(".html")) res.setHeader("Cache-Control", NO_STORE);
    },
  }),
);
app.get("*", (_req, res) => {
  res.setHeader("Cache-Control", NO_STORE);
  res.sendFile(path.join(clientDist, "index.html"));
});

app.use((err, _req, res, next) => {
  if (res.headersSent) return next(err);
  const status = err.status ?? 500;
  if (status >= 500) console.error(err);
  res.status(status).json({ ok: false, error: String(err.message || err) });
});

async function main() {
  exitWithParent();
  await fs.mkdir(SCAN_ROOT, { recursive: true });
  await fs.mkdir(QUARANTINE_DIR, { recursive: true });
  app.listen(PORT, BIND_HOST, () => {
    console.log(`ClamAV Control helper listening on ${BIND_HOST}:${PORT}`);
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
