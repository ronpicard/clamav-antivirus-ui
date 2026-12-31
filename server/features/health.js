import { runCmd, wasStarted } from "../shared/exec.js";
import {
  clamdscanBin,
  CLAMD_CONF,
  freshclamBin,
  FRESHCLAM_CONF,
  QUARANTINE_DIR,
  SCAN_ROOT,
} from "../shared/environment.js";
import {
  getClamdServiceState,
  parseClamdConnectionFromDisk,
  tryClamdPing,
} from "./clamd-service.js";
import { getFirewallStatus } from "./firewall.js";
import { rtSnapshot } from "./realtime.js";
import { definitionsStatus } from "./definitions.js";
import { getDnsStatus } from "./dns.js";
import { fullSystemScanRoot, standardScanDirs } from "./scan-targets.js";
import { createAsyncRouter } from "../shared/async-router.js";

export const router = createAsyncRouter();

/** Cheap liveness check for the desktop shell; /api/health runs a dozen commands. */
router.get("/api/ready", (_req, res) => {
  res.json({ ok: true });
});

router.get("/api/health", async (_req, res) => {
  const [clamd, fresh, pingResult, firewall, clamdService, clamdConn, dns, definitions] = await Promise.all([
    runCmd(clamdscanBin(), ["--version"]),
    runCmd(freshclamBin(), ["--version"]),
    tryClamdPing(),
    getFirewallStatus(),
    getClamdServiceState(),
    parseClamdConnectionFromDisk(),
    getDnsStatus(),
    definitionsStatus(),
  ]);
  const daemonResponding = pingResult.ok;
  res.json({
    ok: true,
    clamav: {
      clamdscanInstalled: wasStarted(clamd),
      freshclamInstalled: wasStarted(fresh),
      definitionsInstalled: definitions.installed,
      definitionsUpdatedAt: definitions.updatedAt,
      daemonResponding,
      pingMethod: pingResult.method || null,
      pingError: daemonResponding ? null : pingResult.detail || null,
    },
    firewall,
    dns,
    clamdService: {
      ...clamdService,
      socketOk: daemonResponding,
    },
    realtimeMonitor: rtSnapshot(),
    paths: {
      clamdConf: CLAMD_CONF,
      freshclamConf: FRESHCLAM_CONF,
      scanRoot: SCAN_ROOT,
      clamdUnixSocket: clamdConn.unixSocket || null,
      clamdTcp: clamdConn.tcpPort != null ? `${clamdConn.tcpHost}:${clamdConn.tcpPort}` : null,
    },
    scan: {
      quickDirs: standardScanDirs(),
      fullPath: fullSystemScanRoot(),
      customHint:
        "Absolute paths must be inside your home folder.",
    },
    quarantine: {
      dir: QUARANTINE_DIR,
      enabled: true,
    },
  });
});
