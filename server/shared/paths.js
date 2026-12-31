import fsSync from "node:fs";
import path from "node:path";

/**
 * The path without symbolic links, or unchanged when it doesn't exist. Folders
 * must be compared this way: on macOS /tmp is a link to /private/tmp, and a
 * quarantine folder that goes unrecognized is scanned and re-quarantined forever.
 */
export function realPath(p) {
  try {
    return fsSync.realpathSync(p);
  } catch {
    return p;
  }
}

/** True when `candidate` is `parent` itself or anything below it. */
export function isInside(parent, candidate) {
  const relative = path.relative(path.resolve(parent), path.resolve(candidate));
  return (
    relative === "" ||
    (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
  );
}

/** Drop duplicates and folders already covered by another folder in the list. */
export function withoutNestedPaths(paths) {
  const unique = [...new Set(paths)];
  return unique.filter((p) => !unique.some((other) => other !== p && isInside(other, p)));
}
