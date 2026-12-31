export type RtEvent = {
  file: string | null;
  status: "clean" | "threat" | "error" | "info";
  detail: string | null;
  ts: number;
};

export type RealtimeStatus = {
  running: boolean;
  method: string | null;
  watchedDirs: string[];
  filesScanned: number;
  threatsFound: number;
  startedAt: number | null;
  error: string | null;
};

export type Health = {
  ok: boolean;
  clamav: {
    clamdscanInstalled: boolean;
    freshclamInstalled: boolean;
    /** null when no known signature folder could be read. */
    definitionsInstalled: boolean | null;
    definitionsUpdatedAt: number | null;
    version: string | null;
    signatureVersion: string | null;
    daemonResponding: boolean;
    pingError?: string | null;
  };
  firewall?: { active: boolean | null; source: string; detail: string };
  dns?: {
    supported: boolean;
    ok: boolean;
    method?: string;
    service?: string | null;
    servers: string[];
    automatic?: boolean;
    matchedPreset?: string;
    displayLabel: string;
    detail?: string;
  };
  clamdService?: { running: boolean; unit: string | null; method: string; socketOk: boolean };
  realtimeMonitor?: RealtimeStatus;
  paths: { home: string; clamdConf: string; freshclamConf: string; scanRoot: string };
  scan?: { quickDirs: string[]; fullPath: string };
  quarantine?: { dir: string };
};

export type Command = { title: string; command: string };

export type InstallStatus = {
  platform: string;
  canAutomate: boolean;
  brew: { path: string | null; version: string | null; clamavInstalled: boolean };
  paths: { clamdConf: string; confExists: boolean; listenerConfigured: boolean };
  binaries: { clamdscanOk: boolean; freshclamOk: boolean };
  manualSteps: Command[];
  uninstall: { canAutomated: boolean; manualSteps: Command[] };
};

export type ScheduledJob = {
  id: number;
  line: string;
  schedule: string;
  command: string;
  paused: boolean;
  kind: "update" | "scan" | "other";
  name: string | null;
};

export type LastRun = { at: number; log: string; infected: number };

export type ScheduleList = {
  jobs: ScheduledJob[];
  raw: string;
  lastRuns: { update?: LastRun; scan?: LastRun };
};

export type TerminalLogEntry = {
  label?: string;
  argv?: string[];
  stdout?: string;
  stderr?: string;
  code?: number;
  ok?: boolean;
  via?: string;
};

export type QuarantineItem = {
  name: string;
  path: string;
  size: number;
  quarantinedAt: number;
  threat: string | null;
  originalPath: string | null;
};

export type ScanMode = "quick" | "full" | "custom";

export type ScanLine = {
  file: string | null;
  status: "ok" | "found" | "skip" | "info";
  detail: string | null;
};

export type Threat = { file: string; threat: string; quarantinedAs: string | null };

export type ScanState = {
  status: "queued" | "preparing" | "running" | "completed" | "cancelled" | "error";
  mode?: ScanMode;
  targetLabel?: string;
  startedAt?: number;
  endedAt?: number;
  filesScanned: number;
  totalFiles: number | null;
  progress: number;
  progressExact: boolean;
  etaSeconds?: number | null;
  filesPerSecond?: number | null;
  currentFile: string;
  infectedCount: number;
  quarantinedCount: number;
  skippedCount: number;
  threats: Threat[];
  scanLines: ScanLine[];
  exitCode?: number | null;
  spawnError?: string | null;
};

export type ScanHistoryEntry = {
  id: string;
  startedAt?: number;
  endedAt: number;
  mode: ScanMode;
  targetLabel: string;
  targetPath?: string;
  status: "completed" | "cancelled" | "error";
  filesScanned?: number;
  infectedCount: number;
  quarantinedCount?: number;
  skippedCount?: number;
  threats?: Threat[];
  /** Entries written before 2.3 have these instead of `threats`. */
  findings?: string[];
  logTail?: string;
  spawnError?: string | null;
};

export type AppSettings = { watchedFolders: string[] | null; exclusions: string[] };

export type FolderListing = {
  path: string;
  home: string;
  parent: string | null;
  items: { name: string; path: string; kind: "folder" | "file" }[];
};
