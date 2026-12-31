export function parseScanOutputLine(line) {
  const t = line.trim();
  if (!t) return null;
  if (/^-+\s*SCAN SUMMARY/i.test(t)) return null;
  if (/^(Known viruses|Engine version|Scanned (dir|file)|Infected files|Data (scan|read)|Time):/i.test(t)) return null;
  if (/^LibClamAV/i.test(t)) return null;
  const scanningMatch = t.match(/^Scanning\s+(.+)$/);
  if (scanningMatch) return { kind: "scanning", filePath: scanningMatch[1].trim() };
  const m = t.match(/^(.+?):\s+(.+)$/);
  if (!m) return null;
  const filePath = m[1].trim();
  const rest = m[2].trim();
  if (/^OK$/i.test(rest) || /^Empty file/i.test(rest)) return { kind: "ok", filePath };
  if (/FOUND$/i.test(rest)) return { kind: "found", filePath, detail: rest };
  if (/Access denied|ERROR|Excluded|Can't access|Permission denied|lstat\(\) failed/i.test(rest))
    return { kind: "skip", filePath, detail: rest };
  return null;
}
