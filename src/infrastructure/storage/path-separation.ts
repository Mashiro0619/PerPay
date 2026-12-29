import { lstatSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { isFileSystemError } from "./fs.ts";

export function pathsOverlap(leftInput: string, rightInput: string): boolean {
  const left = canonicalizeThroughExistingAncestor(leftInput);
  const right = canonicalizeThroughExistingAncestor(rightInput);
  return isDescendantOrSame(left, right) ||
    isDescendantOrSame(right, left) ||
    sameExistingDirectory(left, right);
}

function sameExistingDirectory(left: string, right: string): boolean {
  try {
    const leftStat = statSync(left, { bigint: true });
    const rightStat = statSync(right, { bigint: true });
    return leftStat.isDirectory() &&
      rightStat.isDirectory() &&
      leftStat.dev === rightStat.dev &&
      leftStat.ino === rightStat.ino;
  } catch (error) {
    if (isFileSystemError(error, "ENOENT")) return false;
    throw new Error("storage directory identity cannot be inspected safely", { cause: error });
  }
}

function canonicalizeThroughExistingAncestor(pathInput: string): string {
  let candidate = resolve(pathInput);
  const missingSegments: string[] = [];
  let rechecked = false;
  for (;;) {
    try {
      return resolve(realpathSync.native(candidate), ...missingSegments);
    } catch (error) {
      if (!isFileSystemError(error, "ENOENT")) {
        throw new Error("storage path cannot be resolved safely", { cause: error });
      }
      let entry;
      try {
        entry = lstatSync(candidate, { throwIfNoEntry: false });
      } catch (cause) {
        throw new Error("storage path cannot be inspected safely", { cause });
      }
      if (entry) {
        // Another process may have created the directory after realpath failed.
        if (!rechecked && entry.isDirectory()) {
          rechecked = true;
          continue;
        }
        throw new Error("storage path contains a dangling symbolic link", { cause: error });
      }
      const parent = dirname(candidate);
      if (parent === candidate) {
        throw new Error("storage path has no resolvable ancestor", { cause: error });
      }
      missingSegments.unshift(basename(candidate));
      candidate = parent;
      rechecked = false;
    }
  }
}

function isDescendantOrSame(parent: string, candidate: string): boolean {
  const path = relative(parent, candidate);
  return path === "" || (
    path !== ".." &&
    !path.startsWith(`..${sep}`) &&
    !isAbsolute(path)
  );
}
