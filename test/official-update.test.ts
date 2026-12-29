import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { describe, it } from "node:test";

import { compareReleaseVersions, OfficialUpdateChecker, UpdateCheckUnavailable } from "../src/update/checker.ts";
const CURRENT_VERSION = "0.2.2";

const parts = CURRENT_VERSION.split(".");
const nextVersion = [parts[0], parts[1], String(BigInt(parts[2]!) + 1n)].join(".");
const now = Date.UTC(2026, 8, 10);
function release(version = nextVersion, overrides: Record<string, unknown> = {}) {
  return { tag_name: "v" + version, html_url: "https://github.com/Mashiro0619/PerPay/releases/tag/v" + version,
    draft: false, prerelease: false, published_at: "2026-09-09T12:00:00Z", ...overrides };
}

describe("official update checks", () => {
  it("compares canonical numeric versions without lexical or numeric-precision errors", () => {
    assert.equal(compareReleaseVersions("0.2.9", "0.2.10"), -1);
    assert.equal(compareReleaseVersions("2.0.0", "1.99.99"), 1);
    assert.equal(compareReleaseVersions("0.2.0", "0.2.0"), 0);
    assert.equal(compareReleaseVersions("0.2.9007199254740992", "0.2.9007199254740993"), -1);
    for (const invalid of ["v0.2.0", "0.2", "00.2.0", "0.2.0-beta.01", "0.2.0+build", "0.2.0\n", "1".repeat(70) + ".0.0"]) {
      assert.throws(() => compareReleaseVersions(invalid, CURRENT_VERSION));
      assert.throws(() => compareReleaseVersions(CURRENT_VERSION, invalid));
    }
  });

  it("only requests the official HTTPS endpoint without credentials or instance data", async () => {
    let calls = 0;
    const checker = new OfficialUpdateChecker({ currentVersion: CURRENT_VERSION, clock: () => now, fetch: async (url, options) => {
      calls++;
      assert.equal(url, "https://api.github.com/repos/Mashiro0619/PerPay/releases/latest");
      assert.equal(options?.method, "GET");
      assert.equal(options?.body, undefined);
      assert.equal(options?.redirect, "error");
      assert.equal(options?.credentials, "omit");
      assert.ok(options?.signal instanceof AbortSignal);
      assert.deepEqual(options?.headers, { accept: "application/vnd.github+json", "user-agent": "PerPay-update-check", "x-github-api-version": "2022-11-28" });
      return Response.json(release(nextVersion, { body: "<script>untrusted release HTML must not be returned</script>", assets: [{ browser_download_url: "https://evil.invalid" }] }));
    } });
    assert.equal(calls, 0);
    const result = await checker.check("stable");
    assert.deepEqual(result, { status: "update_available", current_version: CURRENT_VERSION, latest_version: nextVersion,
      release_url: "https://github.com/Mashiro0619/PerPay/releases/tag/v" + nextVersion,
      published_at: "2026-09-09T12:00:00.000Z", checked_at: new Date(now).toISOString() });
    assert.equal(calls, 1);
    assert.equal(Object.isFrozen(result), true);
  });

  it("keeps older migration steps out of the 1.2.0 to 1.2.1 breaking change warning", async () => {
    const body = readFileSync(new URL("../docs/releases/v1.2.1.md", import.meta.url), "utf8");
    const checker = new OfficialUpdateChecker({
      currentVersion: "1.2.0",
      fetch: async () => Response.json(release("1.2.1", { body })),
    });
    const result = await checker.check("stable");
    assert.equal(result.status, "update_available");
    assert.equal(result.breaking_changes, undefined);
    assert.match(result.upgrade_notes ?? "", /重复充值/);
    assert.match(result.release_notes ?? "", /1\.1\.x/);
  });

  it("uses only the chosen GitHub release, including same-major breaking changes and migration steps", async () => {
    const stable = release("1.3.0", { body: [
      "# PerPay 1.3.0", "新的统计视图。", "## ⚠️ 破坏性变更", "- 原有字段已移除。",
      "## 升级前必读", "先修改[接入配置](https://untrusted.invalid/)。",
      "```sh", "echo untrusted", "```", "## 镜像与附件", "irrelevant checksum",
    ].join("\r\n") });
    const preview = release("1.4.0-rc.1", { prerelease: true, body: "## Breaking Changes\nPreview only\n## Changes\nNew charts" });
    const checker = new OfficialUpdateChecker({ currentVersion: "1.2.0", fetch: async url =>
      Response.json(String(url).endsWith("/latest") ? stable : [preview, release("9.0.0", { draft: true })]) });
    const selected = await checker.check("stable");
    assert.equal(selected.breaking_changes, "• 原有字段已移除。");
    assert.equal(selected.upgrade_notes, "先修改接入配置。");
    assert.equal(selected.release_notes, "新的统计视图。");
    const rc = await checker.check("prerelease");
    assert.equal(rc.latest_version, "1.4.0-rc.1");
    assert.equal(rc.breaking_changes, "Preview only");
    assert.equal(rc.upgrade_notes, undefined);
    assert.equal(await checker.check("stable"), selected);
  });

  it("does not invent migration requirements and keeps late warnings even if the summary is truncated", async () => {
    const checked = (body: string | null) => new OfficialUpdateChecker({
      currentVersion: "1.2.0", fetch: async () => Response.json(release("2.0.0", { body })),
    }).check("stable");
    assert.equal((await checked(null)).breaking_changes, undefined);
    assert.equal((await checked("## 破坏性变更\n无\n## 其他\n已修复")).breaking_changes, undefined);
    const marked = await checked("## 破坏性更新（旧配置）\n去掉旧字段。\n## 其他\n- **升级须知**：先备份。");
    assert.equal(marked.breaking_changes, "（旧配置）\n去掉旧字段。");
    assert.equal(marked.upgrade_notes, "先备份。");
    assert.equal((await checked("<!-- ## Breaking changes -->\n\n```\n## 破坏性变更\n```")).breaking_changes, undefined);
    const late = await checked("说明".repeat(2300) + "\n- **破坏性更新**：请重新生成配置");
    assert.equal(late.breaking_changes, "请重新生成配置");
    assert.equal(late.release_notes?.length, 4000);

    const exact = "文".repeat(3998) + "🌙";
    assert.equal((await checked(exact)).release_notes, exact);
    const multi = await checked(exact + "\r\n后续\r\n## 升级步骤\r\n" + "a\n".repeat(1200) + "## 破坏性变更\n- 核对旧字段");
    assert.equal(multi.release_notes, "文".repeat(3998) + "…");
    assert.equal(multi.upgrade_notes, "a\n".repeat(999) + "a…");
    assert.equal(multi.breaking_changes, "• 核对旧字段");
  });

  it("distinguishes the current stable release from a newer local build", async () => {
    for (const [version, status] of [[CURRENT_VERSION, "up_to_date"], ["0.0.0", "ahead"]]) {
      const checker = new OfficialUpdateChecker({ currentVersion: CURRENT_VERSION, fetch: async () => Response.json(release(version)) });
      assert.equal((await checker.check("stable")).status, status);
    }
  });

  it("coalesces concurrent checks and reuses the true check time for five minutes", async () => {
    let clock = now;
    let calls = 0;
    let resolve!: (response: Response) => void;
    const checker = new OfficialUpdateChecker({ currentVersion: CURRENT_VERSION, clock: () => clock, fetch: async () => {
      calls++;
      if (calls === 1) return new Promise<Response>(done => { resolve = done; });
      return Response.json(release());
    } });
    const first = checker.check("stable"), second = checker.check("stable");
    assert.equal(calls, 1);
    resolve(Response.json(release()));
    const result = await first;
    assert.equal(await second, result);
    clock += 299_999;
    assert.equal(await checker.check("stable"), result);
    assert.equal(calls, 1);
    clock += 1;
    assert.equal((await checker.check("stable")).checked_at, new Date(clock).toISOString());
    assert.equal(calls, 2);
  });

  for (const current of ["0.2.2", "0.3.0-rc.1"] as const) {
    it("coalesces the default with prerelease checks while stable runs independently for " + current, async () => {
      const releases = "https://api.github.com/repos/Mashiro0619/PerPay/releases";
      const responses: Array<(response: Response) => void> = [];
      const calls: string[] = [];
      const checker = new OfficialUpdateChecker({ currentVersion: current, clock: () => now, fetch: async url => {
        calls.push(String(url));
        if (url === releases + "/latest") return new Promise<Response>(resolve => responses.push(resolve));
        assert.equal(url, releases + "?per_page=100&page=1");
        return Response.json([release("0.4.0-rc.1", { prerelease: true })]);
      } });
      const automatic = checker.check();
      const implicit = checker.check();
      const same = checker.check("prerelease");
      const other = checker.check("stable");
      assert.equal(responses.length, 2, "different channels must not share the in-flight result");
      responses[0]!(Response.json(release("0.3.0")));
      responses[1]!(Response.json(release("0.3.0")));
      const selected = await automatic;
      assert.equal(await implicit, selected);
      assert.equal(await same, selected);
      assert.equal(selected.latest_version, "0.4.0-rc.1");
      const independent = await other;
      assert.equal(independent.latest_version, "0.3.0");
      assert.equal(calls.filter(url => url.endsWith("/latest")).length, 2);
      assert.equal(calls.filter(url => url.includes("?per_page=")).length, 1);
      assert.equal(await checker.check(), selected);
      assert.equal(await checker.check("prerelease"), selected);
    });
  }

  it("isolates channel success expiry and failure cooldowns", async () => {
    let clock = now, calls = 0, failList = true;
    const checker = new OfficialUpdateChecker({ currentVersion: CURRENT_VERSION, clock: () => clock, fetch: async url => {
      calls++;
      if (String(url).endsWith("/latest")) return Response.json(release());
      if (failList) throw new Error("private prerelease failure");
      return Response.json([release("0.3.0-rc.1", { prerelease: true })]);
    } });
    const stable = await checker.check("stable");
    await assert.rejects(checker.check("prerelease"), UpdateCheckUnavailable);
    assert.equal(calls, 3);
    clock += 30_000;
    assert.equal(await checker.check("stable"), stable);
    await assert.rejects(checker.check("prerelease"), error => error instanceof UpdateCheckUnavailable && error.retryAfterSeconds === 30);
    await assert.rejects(checker.check(), error => error instanceof UpdateCheckUnavailable && error.retryAfterSeconds === 30);
    assert.equal(calls, 3);
    clock += 30_000; failList = false;
    const preview = await checker.check("prerelease");
    assert.equal(preview.latest_version, "0.3.0-rc.1");
    assert.equal(preview.checked_at, new Date(clock).toISOString());
    assert.equal(await checker.check("stable"), stable);
    assert.equal(calls, 5);
    clock = now + 300_000;
    assert.notEqual(await checker.check("stable"), stable);
    assert.equal(await checker.check("prerelease"), preview);
    assert.equal(calls, 6);
    clock += 60_000;
    assert.notEqual(await checker.check("prerelease"), preview);
    assert.equal(calls, 8);
  });

  it("keeps cached prereleases available after a separate stable check fails", async () => {
    let fail = false, calls = 0;
    const checker = new OfficialUpdateChecker({ currentVersion: CURRENT_VERSION, clock: () => now, fetch: async url => {
      calls++;
      if (fail) throw new Error("stable source unavailable");
      return Response.json(String(url).endsWith("/latest") ? release() : [release("0.3.0-rc.1", { prerelease: true })]);
    } });
    const preview = await checker.check("prerelease");
    fail = true;
    await assert.rejects(checker.check("stable"), UpdateCheckUnavailable);
    assert.equal(await checker.check("prerelease"), preview);
    assert.equal(await checker.check(), preview);
    assert.equal(calls, 3);
  });

  it("keeps a prerelease request coalesced while the stable channel fails", async () => {
    let calls = 0, failStable = false;
    let started!: () => void, finish!: (response: Response) => void;
    const listStarted = new Promise<void>(resolve => { started = resolve; });
    const checker = new OfficialUpdateChecker({ currentVersion: CURRENT_VERSION, clock: () => now, fetch: async url => {
      calls++;
      if (String(url).endsWith("/latest")) {
        if (failStable) throw new Error("stable request failed");
        return Response.json(release());
      }
      started();
      return new Promise<Response>(resolve => { finish = resolve; });
    } });
    const first = checker.check("prerelease");
    await listStarted;
    failStable = true;
    await assert.rejects(checker.check("stable"), UpdateCheckUnavailable);
    const second = checker.check("prerelease");
    assert.equal(calls, 3, "one channel finishing must not clear the other pending request");
    finish(Response.json([release("0.3.0-rc.1", { prerelease: true })]));
    assert.equal(await first, await second);
    assert.equal(calls, 3);
  });

  it("rejects the removed auto channel before reading the network or cached results", async () => {
    let calls = 0;
    const checker = new OfficialUpdateChecker({ currentVersion: CURRENT_VERSION, fetch: async url => {
      calls++;
      return Response.json(String(url).endsWith("/latest") ? release() : []);
    } });
    await assert.rejects(checker.check("auto" as never), RangeError);
    assert.equal(calls, 0);
    await checker.check();
    assert.equal(calls, 2);
    await assert.rejects(checker.check("auto" as never), RangeError);
    assert.equal(calls, 2);
  });

  it("replaces expired success with a bounded failure cooldown and can recover", async () => {
    let clock = now, calls = 0, fail = false;
    const checker = new OfficialUpdateChecker({ currentVersion: CURRENT_VERSION, clock: () => clock, fetch: async () => {
      calls++;
      if (fail) throw new Error("sensitive upstream diagnostics");
      return Response.json(release(CURRENT_VERSION));
    } });
    assert.equal((await checker.check("stable")).status, "up_to_date");
    clock += 300_000; fail = true;
    await assert.rejects(checker.check("stable"), error => error instanceof UpdateCheckUnavailable && !error.message.includes("sensitive"));
    clock += 30_000;
    await assert.rejects(checker.check("stable"), error => error instanceof UpdateCheckUnavailable && error.retryAfterSeconds === 30);
    assert.equal(calls, 2);
    clock += 30_000; fail = false;
    assert.equal((await checker.check("stable")).checked_at, new Date(clock).toISOString());
    assert.equal(calls, 3);
    clock -= 1_000;
    await checker.check("stable");
    assert.equal(calls, 4, "clock rollback must not extend the cached result indefinitely");
  });

  for (const [name, response] of [
    ["missing release", () => new Response("not found", { status: 404 })],
    ["rate limit", () => new Response("rate limited", { status: 403 })],
    ["too many requests", () => new Response("limited", { status: 429 })],
    ["server failure", () => new Response("failed", { status: 503 })],
    ["redirect", () => new Response(null, { status: 302, headers: { location: "https://evil.invalid/" } })],
    ["HTML", () => new Response("<html>Login</html>", { headers: { "content-type": "text/html" } })],
    ["invalid JSON", () => new Response("{", { headers: { "content-type": "application/json" } })],
    ["draft", () => Response.json(release(nextVersion, { draft: true }))],
    ["prerelease", () => Response.json(release(nextVersion, { prerelease: true }))],
    ["noncanonical tag", () => Response.json(release(nextVersion + "-beta.1"))],
    ["missing metadata", () => Response.json({ tag_name: "v" + nextVersion })],
    ["null", () => Response.json(null)],
    ["other repository", () => Response.json(release(nextVersion, { html_url: "https://github.com/another/project/releases/tag/v" + nextVersion }))],
    ["unsafe URL", () => Response.json(release(nextVersion, { html_url: "javascript:alert(1)" }))],
    ["invalid timestamp", () => Response.json(release(nextVersion, { published_at: "invalid" }))],
    ["oversized declared response", () => new Response("{}", { headers: { "content-type": "application/json", "content-length": "262145" } })],
  ] as const) {
    it("rejects " + name + " without claiming the instance is up to date", async () => {
      const checker = new OfficialUpdateChecker({ currentVersion: CURRENT_VERSION, fetch: async () => response() });
      await assert.rejects(checker.check("stable"), UpdateCheckUnavailable);
    });
  }

  it("bounds chunked response size and closes the response stream", async () => {
    let cancelled = false;
    const checker = new OfficialUpdateChecker({ currentVersion: CURRENT_VERSION, fetch: async () => new Response(new ReadableStream({
      start(controller) { controller.enqueue(new Uint8Array(262145)); },
      cancel() { cancelled = true; },
    }), { headers: { "content-type": "application/json" } }) });
    await assert.rejects(checker.check("stable"), UpdateCheckUnavailable);
    assert.equal(cancelled, true);
  });

  it("cancels a pending release body read when the deadline expires after headers", async t => {
    const deadline = new AbortController();
    t.mock.method(AbortSignal, "timeout", () => deadline.signal);
    let cancelled = false;
    const checker = new OfficialUpdateChecker({
      currentVersion: CURRENT_VERSION,
      fetch: async () => new Response(new ReadableStream({
        pull(controller) {
          deadline.abort();
          if (!cancelled) controller.close();
        },
        cancel() { cancelled = true; },
      }, { highWaterMark: 0 }), { headers: { "content-type": "application/json" } }),
    });
    await assert.rejects(checker.check("stable"), error =>
      error instanceof UpdateCheckUnavailable && error.reason === "timeout");
    assert.equal(cancelled, true);
  });

  it("aborts slow checks without returning an old green result", async () => {
    let signal: AbortSignal | null | undefined;
    const checker = new OfficialUpdateChecker({ currentVersion: CURRENT_VERSION, timeoutMilliseconds: 5, fetch: async (_url, options) => {
      signal = options?.signal;
      await delay(15);
      signal?.throwIfAborted();
      return Response.json(release());
    } });
    await assert.rejects(checker.check("stable"), UpdateCheckUnavailable);
    assert.equal(signal?.aborted, true);
  });
});
