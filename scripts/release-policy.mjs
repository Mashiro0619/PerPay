import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseReleaseVersion } from "../src/shared/release-version.ts";

export function readReleaseNotes(root, version) {
  if (!parseReleaseVersion(version)) throw new Error("invalid version for release notes");
  const file = resolve(root, "docs/releases", "v" + version + ".md");
  const contents = existsSync(file) ? readFileSync(file, "utf8") : "";
  return { contents, internalOnly: contents.includes("<!-- perpay:internal-only -->") };
}

/** All release downloads stay pinned; stable releases also promote the latest channel. */
export function releasePolicy(version) {
  const parsed = parseReleaseVersion(version);
  if (!parsed) throw new Error("release version must be canonical X.Y.Z or X.Y.Z-prerelease (without +build)");
  const prerelease = parsed.prerelease.length > 0;
  return Object.freeze({
    version,
    prerelease,
    composeImageTag: version,
    promoteLatest: !prerelease,
  });
}
