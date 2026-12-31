function recordProgressSample(session) {
  if (!session.progressSamples) session.progressSamples = [];
  const now = Date.now();
  session.progressSamples.push({ t: now, n: session.filesScanned });
  const cutoff = now - 28000;
  session.progressSamples = session.progressSamples.filter((s) => s.t >= cutoff);
}

function estimateFilesPerSecond(session) {
  const samples = session.progressSamples || [];
  if (samples.length < 2) return null;
  const first = samples[0];
  const last = samples[samples.length - 1];
  const dtSec = (last.t - first.t) / 1000;
  if (dtSec < 0.85) return null;
  const dn = last.n - first.n;
  if (dn <= 0) return null;
  return dn / dtSec;
}

/** @returns {{ progress: number, etaSeconds: number | null, filesPerSecond: number | null, etaConfidence: string }} */
export function computeScanProgressDetails(session) {
  recordProgressSample(session);
  const fpsRaw = estimateFilesPerSecond(session);
  const filesPerSecond = fpsRaw != null ? Math.round(fpsRaw * 10) / 10 : null;

  if (session.status === "completed") {
    return { progress: 100, etaSeconds: 0, filesPerSecond, etaConfidence: "exact" };
  }
  if (session.status === "cancelled" || session.status === "error") {
    return {
      progress: session.lastProgress ?? 0,
      etaSeconds: null,
      filesPerSecond,
      etaConfidence: "unknown",
    };
  }

  if (session.status === "preparing") {
    return { progress: 4, etaSeconds: null, filesPerSecond: null, etaConfidence: "unknown" };
  }

  const total = session.totalFiles;
  const hasTotal = typeof total === "number" && total > 0;
  const remaining = hasTotal ? Math.max(0, total - session.filesScanned) : null;
  const exactTotal = hasTotal && !session.countPartial;
  let progress;
  let etaSeconds = null;
  let etaConfidence = "unknown";

  if (hasTotal) {
    const ratio = session.filesScanned / total;
    if (exactTotal) {
      progress =
        session.status === "running" ? Math.min(99, Math.round(ratio * 100)) : Math.min(100, Math.round(ratio * 100));
      etaConfidence = "exact";
    } else {
      progress = Math.min(88, Math.round(ratio * 100));
      etaConfidence = "estimate";
    }
    if (fpsRaw != null && fpsRaw > 0.02 && remaining != null && remaining > 0) {
      etaSeconds = Math.max(0, Math.round(remaining / fpsRaw));
    }
  } else {
    const n = session.filesScanned;
    progress = Math.min(93, Math.round(6 + (1 - Math.exp(-n / 2600)) * 80));
    etaConfidence = "estimate";
    if (fpsRaw != null && fpsRaw > 0.02 && n >= 10) {
      const adaptiveRemain = Math.max(350, Math.round(n * 0.38));
      etaSeconds = Math.max(0, Math.round(adaptiveRemain / fpsRaw));
    }
  }

  return { progress, etaSeconds, filesPerSecond, etaConfidence };
}
