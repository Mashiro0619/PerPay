import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { DATABASE_COMPATIBILITY } from "../src/version.ts";

const source = readFileSync(new URL("../scripts/validation/run-linux-validation.mjs", import.meta.url), "utf8");

async function runPhase(phase, maximum) {
  // Execute the runner's actual orchestration without starting its Docker CLI.
  // The fake fixture rejects a schema flag that does not match its image, just
  // as upgrade-fixture does before reading the isolated database.
  const start = source.indexOf("async function upgrade() {");
  const end = source.indexOf("async function recovery(", start);
  assert.ok(start >= 0 && end > start, "upgrade and storage phases must remain inspectable");
  const schemaDeclaration = source.match(/^const candidateSchema = .+;$/m)?.[0] ?? "";
  const calls = [];
  const report = { images: { baseline: { id: "baseline" }, candidate: { id: "candidate" } } };
  const context = {
    DATABASE_COMPATIBILITY: { ...DATABASE_COMPATIBILITY, maximum },
    report,
    group: async name => ({ name, data: name + "-data", backups: name + "-backups", state: name + "-state", secrets: name + "-secrets" }),
    fixture: async (image, volumes, label, ...args) => {
      if (args[0] === "verify") assert.equal(args.find(value => value.startsWith("--schema=")),
        `--schema=${image === "baseline" ? 52 : maximum}`, "verification image schema mismatch");
      calls.push({ kind: "fixture", image, label, args });
      return { ok: true };
    },
    backup: async (image, volumes, label) => {
      calls.push({ kind: "backup", image, label });
      return { label, schema: image === "baseline" ? 52 : maximum };
    },
    restore: async (image, volumes, label, saved) => { calls.push({ kind: "restore", image, label, schema: saved.schema }); },
    application: async (image, volumes, label, checkpoint) => { calls.push({ kind: "application", image, label, checkpoint }); },
  };
  runInNewContext(`${schemaDeclaration}\n${source.slice(start, end)}\nglobalThis.runPhase = ${phase};`, context);
  await context.runPhase();
  return { calls, report };
}

test("upgrade verifies the declared candidate schema before and after restore while keeping the exact v1.1.0 baseline", async () => {
  for (const maximum of [DATABASE_COMPATIBILITY.maximum, DATABASE_COMPATIBILITY.maximum + 1]) {
    const { calls, report } = await runPhase("upgrade", maximum);
    const verifies = calls.filter(call => call.kind === "fixture" && call.args[0] === "verify");
    assert.deepEqual(verifies.map(call => [call.image, call.args.find(value => value.startsWith("--schema="))]),
      [["baseline", "--schema=52"], ["candidate", `--schema=${maximum}`], ["candidate", `--schema=${maximum}`], ["baseline", "--schema=52"]]);
    assert.deepEqual(calls.filter(call => call.kind === "restore").map(call => call.schema), [maximum, 52]);
    assert.equal(report.backups.beforeUpgrade.schema, 52);
    assert.equal(report.backups.afterUpgrade.schema, maximum);
    assert.ok(calls.some(call => call.kind === "application" && call.image === "baseline" && call.checkpoint === "base"));
    assert.ok(calls.some(call => call.label === `verify-restored${maximum}`));
  }
});

test("storage validates and restores the declared candidate schema without changing the historical data seed", async () => {
  for (const maximum of [DATABASE_COMPATIBILITY.maximum, DATABASE_COMPATIBILITY.maximum + 1]) {
    const { calls, report } = await runPhase("storage", maximum);
    assert.deepEqual(calls[0], { kind: "fixture", image: "baseline", label: "v1-1-storage-seed", args: ["seed", "--storage-history"] });
    const verifies = calls.filter(call => call.kind === "fixture" && call.args[0] === "verify");
    assert.deepEqual(verifies.map(call => call.args.find(value => value.startsWith("--schema="))), [`--schema=${maximum}`, `--schema=${maximum}`]);
    assert.ok(verifies.every(call => call.image === "candidate" && call.args.includes("--checkpoint=base")));
    assert.equal(calls.find(call => call.kind === "restore").schema, maximum);
    assert.equal(report.backups.storage.schema, maximum);
    assert.ok(calls.some(call => call.label === `storage-restored${maximum}`));
  }
});

test("Linux validation records only the requested digest bound to the inspected image ID", async () => {
  const start = source.indexOf("async function image(");
  const end = source.indexOf("const labels =", start);
  assert.ok(start >= 0 && end > start);
  const repository = "ghcr.io/mashiro0619/perpay";
  const digest = "sha256:" + "a".repeat(64), id = "sha256:" + "b".repeat(64);
  const reference = repository + "@" + digest;
  const other = repository + "@sha256:" + "c".repeat(64);
  const context = { assert, report: { engine: { architecture: "arm64" } } };
  runInNewContext(source.slice(start, end), context);
  const inspect = (name, repoDigests) => {
    context.docker = async args => {
      assert.deepEqual([...args], ["image", "inspect", name]);
      return { stdout: JSON.stringify([{ Id: id, RepoDigests: repoDigests, Os: "linux", Architecture: "arm64",
        Config: { Labels: { "org.opencontainers.image.version": "1.2.0", "org.opencontainers.image.revision": "d".repeat(40) } } }]) };
    };
    return context.image(name, "1.2.0");
  };
  const pinned = await inspect(reference, [other, reference]);
  assert.equal(pinned.reference, reference);
  assert.equal(pinned.manifestDigest, digest);
  assert.equal(pinned.id, id);
  await assert.rejects(inspect(reference, [other]), /digest/);
  await assert.rejects(inspect(reference, undefined), /digest/);
  await assert.rejects(inspect(repository + "@sha256:abc", [repository + "@sha256:abc"]), /digest/);
  for (const aliases of [undefined, [reference]]) {
    const local = await inspect("perpay-validation:candidate", aliases);
    assert.equal(local.reference, "perpay-validation:candidate");
    assert.equal(local.manifestDigest, null);
    assert.equal(local.id, id);
  }
});
