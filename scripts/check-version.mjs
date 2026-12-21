import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import { inspectComposeContract } from "./compose-contract.mjs";
import { readReleaseNotes } from "./release-policy.mjs";
import { isReleaseVersion } from "../src/shared/release-version.ts";

// Record each release's schema ceiling with its version so an existing tag
// cannot be reused for a later database structure.
const versionSchemaMaximum = Object.freeze({
  "0.1.0": 19,
  "0.2.0": 19,
  "0.2.1": 19,
  "0.2.2": 23,
  "0.3.0": 29,
  "0.3.0-alpha.1": 26,
  "0.3.1": 31,
  "0.3.2": 33,
  "1.0.0-alpha.1": 35,
  "1.0.0-alpha.2": 36,
  "1.0.0-rc.1": 38,
  "1.0.0-rc.2": 40,
  "1.0.0-rc.3": 40,
  "1.0.0-rc.4": 42,
  "1.0.0-rc.5": 47,
  "1.0.0": 51,
  "1.1.0": 52,
  "1.1.1": 52,
  "1.2.0": 54,
  "1.2.1": 54,
});

export function inspectVersionFiles(root, requestedTag) {
  const packageJson = JSON.parse(readFileSync(resolve(root, "package.json"), "utf8"));
  const packageVersion = packageJson.version;
  const errors = [];

  if (!isReleaseVersion(packageVersion)) {
    errors.push("package.json version must be a canonical release version (X.Y.Z or X.Y.Z-prerelease, without +build)");
  }

  const packageLock = JSON.parse(readFileSync(resolve(root, "package-lock.json"), "utf8"));
  if (packageLock.version !== packageVersion) {
    errors.push(`package-lock.json version=${packageLock.version ?? "<missing>"} does not match package.json=${packageVersion}`);
  }
  if (packageLock.packages?.[""]?.version !== packageVersion) {
    errors.push(
      `package-lock.json root package version=${packageLock.packages?.[""]?.version ?? "<missing>"} ` +
        `does not match package.json=${packageVersion}`,
    );
  }

  try {
    const specification = parse(readFileSync(resolve(root, "openapi.yaml"), "utf8"));
    const apiVersion = specification?.info?.version;
    if (apiVersion !== packageVersion) {
      errors.push(
        `openapi.yaml info.version=${apiVersion ?? "<missing>"} does not match package.json=${packageVersion}`,
      );
    }
  } catch (error) {
    errors.push(`openapi.yaml is invalid: ${error instanceof Error ? error.message : String(error)}`);
  }

  const versionSource = readFileSync(resolve(root, "src/version.ts"), "utf8");
  const sourceVersion = /APP_VERSION\s*=\s*["']([^"']+)["']/u.exec(versionSource)?.[1];
  if (sourceVersion !== packageVersion) {
    errors.push(`src/version.ts APP_VERSION=${sourceVersion ?? "<missing>"} does not match package.json=${packageVersion}`);
  }
  const compatibility = /DATABASE_COMPATIBILITY\s*=\s*Object\.freeze\(\{\s*minimum:\s*(\d+),\s*maximum:\s*(\d+),?\s*\}\)/u.exec(
    versionSource,
  );
  const databaseMinimum = compatibility?.[1];
  const databaseMaximum = compatibility?.[2];
  if (databaseMinimum === undefined || databaseMaximum === undefined) {
    errors.push("src/version.ts DATABASE_COMPATIBILITY is invalid");
  } else if (Object.hasOwn(versionSchemaMaximum, packageVersion) &&
      Number(databaseMaximum) !== versionSchemaMaximum[packageVersion]) {
    errors.push(
      `src/version.ts schema maximum=${databaseMaximum} does not match version ${packageVersion} schema maximum=${versionSchemaMaximum[packageVersion]}; change APP_VERSION before changing a recorded schema ceiling`,
    );
  }

  const compose = readFileSync(resolve(root, "docker-compose.yml"), "utf8");
  let composeImage;
  try {
    composeImage = inspectComposeContract(compose).image;
  } catch (error) {
    errors.push(`docker-compose.yml structure is invalid: ${error instanceof Error ? error.message : String(error)}`);
  }
  const expectedComposeImage = "ghcr.io/mashiro0619/perpay:latest";
  if (composeImage !== expectedComposeImage) {
    errors.push(`docker-compose.yml image=${composeImage ?? "<missing>"} must be ${expectedComposeImage}`);
  }

  const dockerfile = readFileSync(resolve(root, "Dockerfile"), "utf8");
  const buildVersion = /^ARG APP_VERSION=(.+)$/mu.exec(dockerfile)?.[1]?.trim();
  if (buildVersion !== packageVersion) {
    errors.push(`Dockerfile APP_VERSION=${buildVersion ?? "<missing>"} does not match package.json=${packageVersion}`);
  }
  if (!/^FROM \$\{NODE_IMAGE\} AS runtime\s*\r?\nARG APP_VERSION$/mu.test(dockerfile)) {
    errors.push("Dockerfile runtime stage must import APP_VERSION");
  }
  if (!/org\.opencontainers\.image\.version="\$\{APP_VERSION\}"/u.test(dockerfile)) {
    errors.push("Dockerfile OCI version label must use APP_VERSION");
  }

  const clientDemoPackagePath = resolve(root, "examples/node-client/package.json");
  if (existsSync(clientDemoPackagePath)) {
    try {
      const clientDemoPackage = JSON.parse(readFileSync(clientDemoPackagePath, "utf8"));
      if (clientDemoPackage.version !== packageVersion) {
        errors.push(
          `examples/node-client/package.json version=${clientDemoPackage.version ?? "<missing>"} does not match package.json=${packageVersion}`,
        );
      }
    } catch (error) {
      errors.push(`examples/node-client/package.json is invalid: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  if (requestedTag !== undefined) {
    if (requestedTag !== `v${packageVersion}`) {
      errors.push(`release tag=${requestedTag} does not match package.json=${packageVersion}`);
    } else if (isReleaseVersion(packageVersion)) {
      const { contents, internalOnly } = readReleaseNotes(root, packageVersion);
      if (internalOnly) {
        errors.push(`${requestedTag} is an internal-only build and cannot be published`);
      } else if (/^v\d+\.\d+\.\d+$/u.test(requestedTag) && /发布候选稿|正式发布后|本版发布后/u.test(contents)) {
        errors.push(`docs/releases/${requestedTag}.md still contains draft release notes`);
      }
    }
  }

  return { version: packageVersion, errors };
}

if (import.meta.main) {
  const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
  const { version, errors } = inspectVersionFiles(root, process.argv[2]);
  if (errors.length > 0) {
    for (const error of errors) process.stderr.write(`version check: ${error}\n`);
    process.exitCode = 1;
  } else {
    process.stdout.write(`version check: ${version}\n`);
  }
}
