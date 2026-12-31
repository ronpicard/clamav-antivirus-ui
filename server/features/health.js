import { runCmd } from "../shared/exec.js";
import {
  CLAMDSCAN_BIN,
  CLAMD_CONF,
  FRESHCLAM_BIN,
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
import { getRealtimeProtectionState, rtSnapshot } from "./realtime.js";
import { getDnsStatus } from "./dns.js";
import { fullSystemScanRoot, standardScanDirs } from "./scan-targets.js";
import { createAsyncRouter } from "../shared/async-router.js";

export const router = createAsyncRouter();

router.get("/api/health", async (_req, res) => {
  const clamd = await runCmd(CLAMDSCAN_BIN, ["--version"]).catch((e) => ({
    code: 1,
    stdout: "",
    stderr: String(e),
  }));
  const fresh = await runCmd(FRESHCLAM_BIN, ["--version"]).catch((e) => ({
    code: 1,
    stdout: "",
    stderr: String(e),
  }));
  const freshOnPath = !(fresh.stderr || "").includes("ENOENT");
  const [pingResult, firewall, clamdService, realtime, clamdConn, dns] = await Promise.all([
    tryClamdPing(),
    getFirewallStatus(),
    getClamdServiceState(),
    getRealtimeProtectionState(),
    parseClamdConnectionFromDisk(),
    getDnsStatus(),
  ]);
  const daemonResponding = pingResult.ok;
  res.json({
    ok: true,
    clamav: {
      clamdscanInstalled: clamd.code === 0 || clamd.stdout.includes("ClamAV"),
      freshclamInstalled: freshOnPath || fresh.code === 0 || String(fresh.stdout + fresh.stderr).includes("ClamAV"),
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
    realtimeProtection: realtime,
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
