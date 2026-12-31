import path from "node:path";
import { SCAN_ROOT } from "../shared/environment.js";
import { createJsonStore } from "../shared/json-store.js";

/**
 * What each quarantined file was and where it came from. ClamAV only moves the
 * file, so without this the threat name and original folder would be lost. The
 * desktop shell reads the same file (src-tauri/src/features/api/quarantine.rs).
 */
const store = createJsonStore(path.join(SCAN_ROOT, ".clamav-gui-quarantine.json"), (raw) =>
  raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {},
);

export const quarantineRecords = () => store.read();

/** `entries`: [{ quarantinedAs, threat, file }], where quarantinedAs is the path ClamAV moved it to. */
export async function recordQuarantined(entries, { onlyMissing = false } = {}) {
  if (!entries.length) return;
  await store.update((records) => {
    for (const { quarantinedAs, threat, file, quarantinedAt = Date.now() } of entries) {
      const name = path.basename(quarantinedAs);
      if (onlyMissing && records[name]) continue;
      records[name] = { threat, originalPath: file, quarantinedAt };
    }
    return records;
  });
}

export function forgetQuarantined(names) {
  return store.update((records) => {
    for (const name of names) delete records[name];
    return records;
  });
}
