const SUMMARY_LINE =
  /^(-+\s*SCAN SUMMARY|(Known viruses|Engine version|Scanned (dir|file)\w*|Infected files|Total errors|Data (scanned|read)|Time|Start Date|End Date):)/i;
const SKIP_REASON = /Access denied|ERROR|Can't access|Permission denied|lstat\(\) failed/i;

/**
 * Classify one line of `clamscan -v` output.
 *
 * File names may themselves contain ": ", so verdicts are matched from the end
 * of the line (greedy path) rather than at the first colon.
 */
export function parseScanOutputLine(line) {
  const text = line.trim();
  if (!text || SUMMARY_LINE.test(text) || /^(LibClamAV|traverse_\w+:)/i.test(text)) return null;

  const scanning = text.match(/^Scanning\s+(.+)$/);
  if (scanning) return { kind: "scanning", filePath: scanning[1] };

  // With --move, this is all clamscan prints for a file it may not read.
  const unreadable = text.match(/^WARNING: Can't open file (.+) for safe quarantine action: (.+)$/);
  if (unreadable) return { kind: "skip", filePath: unreadable[1], detail: unreadable[2] };

  // Diagnostics about the scanner itself, not a verdict on another file.
  if (/^(ERROR|WARNING):/.test(text)) return null;

  const moved = text.match(/^(.+): moved to '(.+)'$/);
  if (moved) return { kind: "moved", filePath: moved[1], detail: moved[2] };

  const clean = text.match(/^(.+): (?:OK|Empty file)$/);
  if (clean) return { kind: "ok", filePath: clean[1] };

  const found = text.match(/^(.+): (.+ FOUND)$/);
  if (found) return { kind: "found", filePath: found[1], detail: found[2] };

  const skipped = text.match(/^(.+?):\s+(.+)$/);
  if (skipped && SKIP_REASON.test(skipped[2])) {
    return { kind: "skip", filePath: skipped[1], detail: skipped[2] };
  }
  return null;
}
