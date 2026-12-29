import assert from "node:assert/strict";
import fs, { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { describe, it } from "node:test";

import { loadConfig } from "../src/config.ts";

const MASTER_KEY = "0123456789abcdef".repeat(4);

describe("deployment configuration", () => {
  it("loads the minimal deployment configuration with port 6190 defaults", () => {
    const config = loadConfig({ PERPAY_MASTER_KEY: MASTER_KEY });

    assert.equal(config.host, "127.0.0.1");
    assert.equal(config.port, 6190);
    assert.equal(config.publicOrigin, "http://localhost:6190");
    assert.equal(config.secureCookies, false);
    assert.equal(config.setupTokenEnabled, true);
    assert.deepEqual(config.trustedProxy.cidrs, []);
    assert.deepEqual(config.masterKey, Buffer.from(MASTER_KEY, "hex"));
    assert.equal(config.masterKey.byteLength, 32);
    assert.match(config.databasePath, /perpay\.sqlite3$/u);
    assert.deepEqual(Object.keys(config).sort(), [
      "backupDir",
      "dataDir",
      "databasePath",
      "host",
      "masterKey",
      "port",
      "publicOrigin",
      "secureCookies",
      "setupTokenEnabled",
      "trustedProxy",
    ]);
  });

  it("accepts explicit initialization-token settings", () => {
    for (const value of ["true", "false"] as const) {
      assert.equal(loadConfig({ PERPAY_MASTER_KEY: MASTER_KEY, PERPAY_SETUP_TOKEN_ENABLED: value }).setupTokenEnabled, value === "true");
    }
    for (const value of ["", "yes", "no", "1", "0", "TRUE", "flase"]) {
      assert.throws(() => loadConfig({ PERPAY_MASTER_KEY: MASTER_KEY, PERPAY_SETUP_TOKEN_ENABLED: value }), /PERPAY_SETUP_TOKEN_ENABLED/);
    }
  });

  it("requires a canonical 32-byte hexadecimal master key", () => {
    assert.throws(() => loadConfig({}), /PERPAY_MASTER_KEY/u);
    for (const value of [
      "0".repeat(62),
      "0".repeat(66),
      "g".repeat(64),
      "CHANGE_ME_TO_64_HEX_CHARACTERS",
    ]) {
      assert.throws(
        () => loadConfig({ PERPAY_MASTER_KEY: value }),
        /PERPAY_MASTER_KEY/u,
      );
    }

    const uppercase = MASTER_KEY.toUpperCase();
    assert.deepEqual(
      loadConfig({ PERPAY_MASTER_KEY: uppercase }).masterKey,
      Buffer.from(uppercase, "hex"),
    );
  });

  it("generates and reuses a master key in the configured secrets directory", () => {
    const root = mkdtempSync(resolve(tmpdir(), "perpay-config-secrets-"));
    try {
      const environment = {
        PERPAY_DATA_DIR: resolve(root, "data"),
        PERPAY_BACKUP_DIR: resolve(root, "backups"),
        PERPAY_SECRETS_DIR: resolve(root, "secrets"),
      };
      const first = loadConfig(environment);
      const path = resolve(root, "secrets", "master-key");
      assert.equal(existsSync(path), true);
      assert.equal(readFileSync(path, "utf8").trim().length, 64);
      const second = loadConfig(environment);
      assert.deepEqual(second.masterKey, first.masterKey);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  for (const competingKey of ["ab".repeat(32), "invalid-key"]) {
    it("never overwrites a concurrently published master key: " + competingKey.slice(0, 7), () => {
      const root = mkdtempSync(resolve(tmpdir(), "perpay-config-key-race-"));
      const target = resolve(root, "secrets", "master-key");
      const originalLink = fs.linkSync;
      const originalRename = fs.renameSync;
      const publishCompetitor = (destination: fs.PathLike) => {
        if (resolve(String(destination)) === target) {
          writeFileSync(target, competingKey + "\n", { flag: "wx", mode: 0o600 });
        }
      };
      fs.linkSync = (source, destination) => { publishCompetitor(destination); originalLink(source, destination); };
      fs.renameSync = (source, destination) => { publishCompetitor(destination); originalRename(source, destination); };
      syncBuiltinESMExports();
      try {
        const environment = {
          PERPAY_DATA_DIR: resolve(root, "data"), PERPAY_BACKUP_DIR: resolve(root, "backups"),
          PERPAY_SECRETS_DIR: resolve(root, "secrets"),
        };
        if (competingKey === "invalid-key") {
          assert.throws(() => loadConfig(environment), /64 hexadecimal/);
        } else {
          assert.equal(loadConfig(environment).masterKey.toString("hex"), competingKey);
        }
        assert.equal(readFileSync(target, "utf8"), competingKey + "\n");
        assert.deepEqual(readdirSync(resolve(root, "secrets")), ["master-key"]);
      } finally {
        fs.linkSync = originalLink;
        fs.renameSync = originalRename;
        syncBuiltinESMExports();
        assert.equal(resolve(root, ".."), resolve(tmpdir()));
        rmSync(root, { recursive: true, force: true });
      }
    });
  }

  it("rechecks a startup link in progress but refuses a persistent hard link", (t) => {
    const root = mkdtempSync(resolve(tmpdir(), "perpay-config-publishing-"));
    const directory = resolve(root, "keys");
    const env = {
      PERPAY_DATA_DIR: resolve(root, "data"), PERPAY_BACKUP_DIR: resolve(root, "backups"),
      PERPAY_SECRETS_DIR: directory,
    };
    const key = resolve(directory, "master-key");
    const staged = resolve(directory, "pending");
    try {
      const first = loadConfig(env);
      fs.linkSync(key, staged);
      assert.throws(() => loadConfig(env), /private ordinary file/);
      const inspect = fs.lstatSync;
      const pending = t.mock.method(fs, "lstatSync", (path: fs.PathLike, options?: fs.StatOptions) => {
        const stat = inspect(path, options);
        if (path === key && stat?.nlink === 2) fs.unlinkSync(staged);
        return stat;
      });
      syncBuiltinESMExports();
      try {
        assert.deepEqual(loadConfig(env).masterKey, first.masterKey);
      } finally {
        pending.mock.restore();
        syncBuiltinESMExports();
      }
    } finally {
      assert.equal(resolve(root, ".."), resolve(tmpdir()));
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("removes an incomplete master key on a failed write without publishing it", () => {
    const root = mkdtempSync(resolve(tmpdir(), "perpay-config-short-write-"));
    const directory = resolve(root, "secrets");
    const write = fs.writeFileSync;
    fs.writeFileSync = (file, _data, options) => {
      write(file, "partial", options);
      throw Object.assign(new Error("injected write failure"), { code: "ENOSPC" });
    };
    syncBuiltinESMExports();
    try {
      assert.throws(() => loadConfig({
        PERPAY_DATA_DIR: resolve(root, "data"), PERPAY_BACKUP_DIR: resolve(root, "backups"),
        PERPAY_SECRETS_DIR: directory,
      }), /injected write failure/);
      assert.deepEqual(readdirSync(directory), []);
    } finally {
      fs.writeFileSync = write;
      syncBuiltinESMExports();
      assert.equal(resolve(root, ".."), resolve(tmpdir()));
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("fails closed and removes its temporary key on publication errors", () => {
    const root = mkdtempSync(resolve(tmpdir(), "perpay-config-key-error-"));
    const originalLink = fs.linkSync;
    fs.linkSync = () => { throw Object.assign(new Error("injected publication failure"), { code: "EACCES" }); };
    syncBuiltinESMExports();
    try {
      assert.throws(() => loadConfig({
        PERPAY_DATA_DIR: resolve(root, "data"), PERPAY_BACKUP_DIR: resolve(root, "backups"),
        PERPAY_SECRETS_DIR: resolve(root, "secrets"),
      }), /injected publication failure/);
      assert.deepEqual(readdirSync(resolve(root, "secrets")), []);
    } finally {
      fs.linkSync = originalLink;
      syncBuiltinESMExports();
      assert.equal(resolve(root, ".."), resolve(tmpdir()));
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("accepts only an IP address or localhost as the listener host", () => {
    assert.throws(
      () => loadConfig({ PERPAY_MASTER_KEY: MASTER_KEY, PERPAY_HOST: "pay.example.test" }),
      /PERPAY_HOST/u,
    );
    assert.equal(
      loadConfig({ PERPAY_MASTER_KEY: MASTER_KEY, PERPAY_HOST: "127.0.0.1" }).host,
      "127.0.0.1",
    );
  });

  it("resolves a directory created by another process during the storage checks", (t) => {
    const root = mkdtempSync(resolve(tmpdir(), "perpay-config-path-race-"));
    const directory = resolve(root, "keys");
    const inspect = fs.lstatSync;
    const arrival = t.mock.method(fs, "lstatSync", (path: fs.PathLike, options?: fs.StatOptions) => {
      if (path === directory && !existsSync(directory)) fs.mkdirSync(directory);
      return inspect(path, options);
    });
    syncBuiltinESMExports();
    try {
      const env = { PERPAY_DATA_DIR: resolve(root, "data"), PERPAY_SECRETS_DIR: directory, PERPAY_MASTER_KEY: MASTER_KEY };
      assert.throws(() => loadConfig({ ...env, PERPAY_BACKUP_DIR: resolve(directory, "nested") }), /must be separate/);
      assert.equal(existsSync(directory), true);
      assert.equal(loadConfig({ ...env, PERPAY_BACKUP_DIR: resolve(root, "backups") }).port, 6190);
    } finally {
      arrival.mock.restore();
      syncBuiltinESMExports();
      assert.equal(resolve(root, ".."), resolve(tmpdir()));
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("keeps data and backup storage separate", () => {
    const config = loadConfig({
      PERPAY_MASTER_KEY: MASTER_KEY,
      PERPAY_DATA_DIR: "./runtime-data",
      PERPAY_BACKUP_DIR: "./runtime-backups",
    });
    assert.equal(config.dataDir, resolve("./runtime-data"));
    assert.equal(config.backupDir, resolve("./runtime-backups"));
    assert.equal(config.databasePath, resolve("./runtime-data/perpay.sqlite3"));

    assert.throws(
      () => loadConfig({
        PERPAY_MASTER_KEY: MASTER_KEY,
        PERPAY_DATA_DIR: "./runtime-data",
        PERPAY_BACKUP_DIR: "./runtime-data/backups",
      }),
      /must be separate/u,
    );
  });

  it("allows plain HTTP only for loopback public origins", () => {
    for (const origin of [
      "http://localhost:6190",
      "http://127.0.0.2:6190",
      "http://[::1]:6190",
    ]) {
      assert.equal(
        loadConfig({ PERPAY_MASTER_KEY: MASTER_KEY, PERPAY_PUBLIC_URL: origin }).publicOrigin,
        origin,
      );
    }
    assert.throws(
      () => loadConfig({
        PERPAY_MASTER_KEY: MASTER_KEY,
        PERPAY_PUBLIC_URL: "http://192.0.2.10:6190",
      }),
      /plain HTTP/u,
    );
  });

  it("requires an explicit trusted proxy for HTTPS", () => {
    assert.throws(
      () => loadConfig({
        PERPAY_MASTER_KEY: MASTER_KEY,
        PERPAY_PUBLIC_URL: "https://pay.example.test",
      }),
      /trusted proxy/u,
    );

    const config = loadConfig({
      PERPAY_MASTER_KEY: MASTER_KEY,
      PERPAY_PUBLIC_URL: "https://pay.example.test:8443",
      PERPAY_TRUSTED_PROXY_CIDRS: "127.0.0.1,10.0.0.0/8",
    });
    assert.equal(config.publicOrigin, "https://pay.example.test:8443");
    assert.equal(config.secureCookies, true);
    assert.deepEqual(config.trustedProxy.cidrs, ["127.0.0.1", "10.0.0.0/8"]);
  });

  it("rejects public URLs with credentials, paths, queries, or fragments", () => {
    for (const value of [
      "ftp://localhost:6190",
      "http://user:password@localhost:6190",
      "http://localhost:6190/path",
      "http://localhost:6190/?query=1",
      "http://localhost:6190/#fragment",
    ]) {
      assert.throws(
        () => loadConfig({ PERPAY_MASTER_KEY: MASTER_KEY, PERPAY_PUBLIC_URL: value }),
        /PERPAY_PUBLIC_URL/u,
      );
    }
  });

  it("validates the configured port", () => {
    const config = loadConfig({
      PERPAY_MASTER_KEY: MASTER_KEY,
      PERPAY_PORT: "26190",
    });
    assert.equal(config.port, 26190);

    assert.throws(
      () => loadConfig({ PERPAY_MASTER_KEY: MASTER_KEY, PERPAY_PORT: "0" }),
      /PERPAY_PORT/u,
    );
  });
});
