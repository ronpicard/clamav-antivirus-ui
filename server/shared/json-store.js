import fs from "node:fs/promises";
import path from "node:path";
import { readFileSafeSync } from "./files.js";

/**
 * A small JSON file. Updates are serialized, and written to a temporary file
 * first so a crash can't leave half a file behind.
 */
export function createJsonStore(file, normalize) {
  let pending = Promise.resolve();

  const read = () => {
    try {
      return normalize(JSON.parse(readFileSafeSync(file)));
    } catch {
      return normalize(null);
    }
  };

  const update = (change) => {
    const result = pending.then(async () => {
      const next = normalize(change(read()));
      await fs.mkdir(path.dirname(file), { recursive: true });
      const temporary = `${file}.${process.pid}.tmp`;
      await fs.writeFile(temporary, JSON.stringify(next, null, 2), "utf8");
      await fs.rename(temporary, file);
      return next;
    });
    pending = result.catch(() => {});
    return result;
  };

  return { read, update };
}
