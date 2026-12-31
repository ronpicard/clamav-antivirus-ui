import path from "node:path";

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
