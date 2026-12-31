import { daysAgo } from "./format.ts";
import type { Health } from "./types.ts";

/** ClamAV publishes new definitions daily; after this many days new threats are likely to be missed. */
export const STALE_DEFINITIONS_DAYS = 7;

export type Problem = {
  id: "install" | "definitions" | "realtime" | "stale" | "firewall";
  title: string;
  text: string;
  /** Whether threats can get through unnoticed, rather than protection being merely reduced. */
  serious: boolean;
};

export const isInstalled = (health: Health | null) =>
  !!health?.clamav.freshclamInstalled && !!health.clamav.clamdscanInstalled;

/**
 * Everything standing between this computer and "protected", most urgent first.
 * The clamd daemon is deliberately absent: scans, real-time protection and
 * schedules all run standalone `clamscan`.
 */
export function protectionProblems(health: Health | null): Problem[] {
  if (!health) return [];
  if (!isInstalled(health)) {
    return [
      {
        id: "install",
        title: "ClamAV isn't installed",
        text: "This app controls the ClamAV antivirus engine. Install it to start scanning.",
        serious: true,
      },
    ];
  }
  const { definitionsInstalled, definitionsUpdatedAt } = health.clamav;
  const problems: Problem[] = [];
  if (definitionsInstalled === false) {
    problems.push({
      id: "definitions",
      title: "No virus definitions",
      text: "ClamAV can't recognize any threats until its definitions are downloaded.",
      serious: true,
    });
  }
  if (!health.realtimeMonitor?.running) {
    problems.push({
      id: "realtime",
      title: "Real-time protection is off",
      text: "New and changed files aren't being checked.",
      serious: false,
    });
  }
  if (definitionsUpdatedAt && daysAgo(definitionsUpdatedAt) > STALE_DEFINITIONS_DAYS) {
    problems.push({
      id: "stale",
      title: "Virus definitions are out of date",
      text: `They were last updated ${daysAgo(definitionsUpdatedAt)} days ago, so newer threats may be missed.`,
      serious: false,
    });
  }
  if (health.firewall?.active === false) {
    problems.push({
      id: "firewall",
      title: "The firewall is off",
      text: "Other devices on your network can try to connect to this computer.",
      serious: false,
    });
  }
  return problems;
}
