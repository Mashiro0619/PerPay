import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { parse } from "yaml";
import { inspectVersionFiles } from "../scripts/check-version.mjs";
import { readReleaseMetadata } from "../scripts/release-metadata.mjs";
import { renderReleaseCompose } from "../scripts/render-release-compose.mjs";
import { releasePolicy } from "../scripts/release-policy.mjs";
import { inspectComposeContract } from "../scripts/compose-contract.mjs";
import { queryGhcrVersionTag } from "../scripts/registry-manifest-status.mjs";

const compose = readFileSync(new URL("../docker-compose.yml", import.meta.url), "utf8");
const dockerfile = readFileSync(new URL("../Dockerfile", import.meta.url), "utf8");

function withVersionFiles(version, run, schemaMaximum = 26) {
  const tempRoot = realpathSync(tmpdir());
  const root = mkdtempSync(join(tempRoot, "perpay-release-policy-"));
  try {
    mkdirSync(join(root, "src"));
    writeFileSync(join(root, "package.json"), JSON.stringify({ version }));
    writeFileSync(join(root, "openapi.yaml"), JSON.stringify({ info: { version } }));
    writeFileSync(join(root, "package-lock.json"), JSON.stringify({ version, packages: { "": { version } } }));
    writeFileSync(join(root, "src/version.ts"), 'export const APP_VERSION = ' + JSON.stringify(version) + ';\nexport const DATABASE_COMPATIBILITY = Object.freeze({ minimum: ' + Math.min(24, schemaMaximum) + ', maximum: ' + schemaMaximum + ' });\n');
    writeFileSync(join(root, "Dockerfile"), dockerfile.replace(/^ARG APP_VERSION=.+$/m, () => "ARG APP_VERSION=" + version));
    writeFileSync(join(root, "docker-compose.yml"), compose);
    return run(root);
  } finally {
    const target = realpathSync(root);
    assert.equal(resolve(target), resolve(root));
    assert.equal(dirname(target), tempRoot);
    assert.ok(basename(target).startsWith("perpay-release-policy-"));
    rmSync(target, { recursive: true, force: true });
  }
}

for (const version of ["0.3.0-alpha.1", "0.3.0-beta.2", "0.3.0-rc.10", "0.3.0"]) {
  test("validates matching package, image and tag versions for " + version, () => {
    const schemaMaximum = version === "0.3.0" ? 29 : 26;
    withVersionFiles(version, root => {
      assert.deepEqual(inspectVersionFiles(root, "v" + version), { version, errors: [] });
      assert.notEqual(inspectVersionFiles(root, "v9.0.0").errors.length, 0);
      const pre = version.includes("-");
      assert.deepEqual(readReleaseMetadata(root), {
        version, prerelease: String(pre), compose_image_tag: version, database_minimum: "24", database_maximum: String(schemaMaximum),
      });
      const rendered = renderReleaseCompose(compose, version);
      const expectedTag = version;
      assert.equal(inspectComposeContract(rendered).image, "ghcr.io/mashiro0619/perpay:" + expectedTag);
      assert.deepEqual(Object.values(parse(rendered).services).map(service => service.image),
        Array(3).fill("ghcr.io/mashiro0619/perpay:" + expectedTag));
      assert.equal(releasePolicy(version).promoteLatest, !pre);
      assert.match(rendered, /固定镜像版本/u);
    }, schemaMaximum);
  });
}

for (const version of ["0.3.0-rc.01", "0.3.0-rc.", "0.3.0+build", "0.3.0-rc.1+build", "0.3.0;echo", "v0.3.0"]) {
  test("rejects noncanonical or non-publishable version " + version, () => {
    withVersionFiles(version, root => {
      assert.ok(inspectVersionFiles(root).errors.some(error => error.includes("canonical release version")));
      assert.throws(() => readReleaseMetadata(root));
      assert.throws(() => renderReleaseCompose(compose, version));
    });
  });
}

test("prerelease support does not relax cross-file version consistency", () => {
  for (const file of ["package-lock.json", "src/version.ts", "Dockerfile", "openapi.yaml"]) {
    withVersionFiles("0.3.0-rc.1", root => {
      const target = join(root, file);
      writeFileSync(target, readFileSync(target, "utf8").replaceAll("0.3.0-rc.1", "0.3.0-rc.2"));
      assert.ok(inspectVersionFiles(root, "v0.3.0-rc.1").errors.some(error => error.includes("does not match")));
    });
  }
});

test("version checks fail closed for missing, malformed, or incomplete OpenAPI metadata", () => {
  withVersionFiles("0.3.0", root => {
    const specification = join(root, "openapi.yaml");
    rmSync(specification);
    assert.ok(inspectVersionFiles(root).errors.some(error => error.includes("openapi.yaml is invalid")));
    for (const content of ["info: [", '{"info": {}}', '{"info": {"version": 3}}']) {
      writeFileSync(specification, content);
      assert.ok(inspectVersionFiles(root).errors.some(error => error.includes("openapi.yaml")));
    }
  });
});

test("registry requests accept prerelease tags without relaxing repository and reference safety", async () => {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push(String(url));
    assert.equal(options.method, "HEAD");
    assert.equal(options.redirect, "error");
    return new Response(null, { status: 200 });
  };
  assert.equal(await queryGhcrVersionTag("ghcr.io/mashiro0619/perpay", "0.3.0-rc.1", fetchImpl), "exists");
  assert.equal(calls[0], "https://ghcr.io/v2/mashiro0619/perpay/manifests/0.3.0-rc.1");
  for (const version of ["0.3.0-rc.01", "0.3.0-rc/1", "0.3.0-rc%2f1", "0.3.0+build"]) {
    await assert.rejects(queryGhcrVersionTag("ghcr.io/mashiro0619/perpay", version, fetchImpl));
  }
  assert.equal(calls.length, 1);
});

const recordedSchemaMaximum = [
  ["0.1.0", 19],
  ["0.2.0", 19],
  ["0.2.1", 19],
  ["0.2.2", 23],
  ["0.3.0", 29],
  ["0.3.0-alpha.1", 26],
  ["0.3.1", 31],
  ["0.3.2", 33],
  ["1.0.0-alpha.1", 35],
  ["1.0.0-alpha.2", 36],
  ["1.0.0-rc.1", 38],
  ["1.0.0-rc.2", 40],
  ["1.0.0-rc.3", 40],
  ["1.0.0-rc.4", 42],
  ["1.0.0-rc.5", 47],
  ["1.0.0", 51],
  ["1.1.0", 52],
  ["1.1.1", 52],
  ["1.2.0", 54],
  ["1.2.1", 54],
];

for (const [version, schemaMaximum] of recordedSchemaMaximum) {
  test("freezes the schema ceiling recorded for " + version, () => {
    withVersionFiles(version, root => {
      assert.deepEqual(inspectVersionFiles(root).errors, []);
      const source = join(root, "src/version.ts");
      const unchanged = readFileSync(source, "utf8");
      for (const changed of [schemaMaximum - 1, schemaMaximum + 1]) {
        writeFileSync(source, unchanged.replace("maximum: " + schemaMaximum, "maximum: " + changed));
        assert.ok(inspectVersionFiles(root, "v" + version).errors.some(error => error.includes("schema maximum=")),
          "changing the schema without changing " + version + " must fail");
      }
    }, schemaMaximum);
  });
}

test("internal builds pass development checks but cannot enter the tagged release workflow", () => {
  const version = "2.0.0-alpha.1";
  withVersionFiles(version, root => {
    mkdirSync(join(root, "docs/releases"), { recursive: true });
    writeFileSync(join(root, "docs/releases/v" + version + ".md"), "<!-- perpay:internal-only -->");
    assert.deepEqual(inspectVersionFiles(root).errors, []);
    assert.match(inspectVersionFiles(root, "v" + version).errors.join(), /internal-only/);
  }, 55);
});

test("blocks draft release notes only for a stable tag", () => {
  for (const version of ["1.2.0", "1.2.0-rc.1"]) {
    withVersionFiles(version, root => {
      mkdirSync(join(root, "docs/releases"), { recursive: true });
      const notes = join(root, "docs/releases/v" + version + ".md");
      writeFileSync(notes, "**发布候选稿**。");
      assert.deepEqual(inspectVersionFiles(root).errors, []);
      const inspect = () => inspectVersionFiles(root, "v" + version).errors;
      assert.equal(inspect().some(error => error.includes("draft release notes")), version === "1.2.0");
      writeFileSync(notes, "安装与更新");
      assert.deepEqual(inspect(), []);
    }, 54);
  }
});

test("permits a new schema ceiling with a new source version", () => {
  withVersionFiles("1.0.0-alpha.3", root => {
    assert.deepEqual(inspectVersionFiles(root).errors, []);
  }, 37);
});

test("rejects later account migrations under an already released version", () => {
  withVersionFiles("1.0.0-alpha.2", root => {
    assert.ok(inspectVersionFiles(root).errors.some(error => error.includes("schema maximum=")));
    assert.ok(inspectVersionFiles(root, "v1.0.0-alpha.2").errors.some(error => error.includes("schema maximum=")));
  }, 38);
});
