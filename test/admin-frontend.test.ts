import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createHash } from "node:crypto";
import { brotliDecompressSync, gunzipSync } from "node:zlib";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { describe, it } from "node:test";

import { createApp } from "../src/http/app.ts";
import { loadAdminFrontend } from "../src/http/web/admin.ts";
import { createConfiguredHttpServices } from "./http-fixture.ts";

function faviconPath(html: string): string {
  const path = /<link\b[^>]*\brel="icon"[^>]*\bhref="([^"]+)"/.exec(html)?.[1];
  assert.ok(path, "HTML must link to its favicon before JavaScript runs");
  assert.match(path, /^\/admin\/assets\/favicon-[A-Za-z0-9_-]+\.svg$/);
  return path;
}

describe("administrator frontend delivery", () => {
  it("loads only build assets and emits a non-secret initialization flag", () => {
    const frontend = loadAdminFrontend();
    assert.ok(frontend, "run npm run build:admin before this test");
    assert.match(frontend.render(false), /name="perpay-initialized" content="false"/);
    assert.match(frontend.render(true), /name="perpay-initialized" content="true"/);
    assert.match(frontend.render(false), /name="perpay-setup-token-required" content="false"/);
    assert.match(frontend.render(false, undefined, true), /name="perpay-setup-token-required" content="true"/);
    assert.match(frontend.render(true, undefined, true), /name="perpay-setup-token-required" content="false"/);
    assert.doesNotMatch(frontend.render(true), /__PERPAY_(?:INITIALIZED|SETUP_TOKEN_REQUIRED)__|<script(?![^>]*\bsrc=)/);
    assert.ok(frontend.assets.has(faviconPath(frontend.render(true))));
    assert.equal(frontend.assets.has("/admin/favicon.svg"), false);
    assert.ok(frontend.assets.has("/admin/theme.js"));
    const html = frontend.render(true);
    assert.ok(html.indexOf('src="/admin/theme.js"') < html.indexOf('<script type="module"'));
    assert.ok([...frontend.assets.keys()].some((path) => /^\/admin\/assets\/.+\.js$/.test(path)));
    assert.ok([...frontend.assets.keys()].every((path) => !path.endsWith(".map") && !path.includes("..")));

    // The login shell should not preload Recharts through a shared dependency.
    const charts = [...frontend.assets].filter(([path, asset]) =>
      path.endsWith(".js") && Buffer.from(asset.body).includes("recharts-surface"),
    );
    assert.ok(charts.length > 0, "expected a trend chart in the production build");
    for (const [path] of charts) assert.ok(!html.includes(path), `unexpected chart preload: ${path}`);
  });

  it("serves the source favicon with a content-derived URL, MIME type and ETag", () => {
    const frontend = loadAdminFrontend();
    assert.ok(frontend);
    const path = faviconPath(frontend.render(true));
    const asset = frontend.assets.get(path);
    assert.ok(asset);
    const source = readFileSync(new URL("../web/src/assets/favicon.svg", import.meta.url), "utf8");
    assert.equal(Buffer.from(asset.body).toString("utf8"), source);
    assert.equal(asset.contentType, "image/svg+xml");
    assert.equal(asset.etag, '"' + createHash("sha256").update(asset.body).digest("base64url") + '"');
    assert.doesNotMatch(source, /<script|<style|<foreignObject|<image|<use|\bon\w+=|\bhref=/i);
  });

  it("handles a missing frontend build without breaking the API module", () => {
    assert.equal(loadAdminFrontend(new URL("./missing-admin-build/", import.meta.url)), null);
  });

  it("serves deep links and immutable assets without weakening CSP or exposing files", async () => {
    const directory = mkdtempSync(join(tmpdir(), "perpay-admin-frontend-"));
    const apiSecret = Buffer.alloc(32, 0xa7).toString("base64url");
    const services = await createConfiguredHttpServices({ directory, apiSecret, collectionCodePayload: "https://qr.alipay.com/frontend-test" });
    try {
      const app = createApp({ ...services, startedAt: new Date() });
      for (const [path, target] of [["/admin", "/admin/"], ["/admin?view=orders&name=a%20b", "/admin/?view=orders&name=a%20b"]]) {
        for (const method of ["GET", "HEAD"]) {
          const redirect = await app.request(path!, { method });
          assert.equal(redirect.status, 308);
          assert.equal(redirect.headers.get("location"), target);
          assert.equal(redirect.headers.get("cache-control"), "no-store");
        }
      }
      const seenNonces = new Set<string>();
      for (const path of ["/admin/", "/admin/orders", "/admin/settings/security"]) {
        const response = await app.request(path);
        assert.equal(response.status, 200);
        assert.match(response.headers.get("content-type") ?? "", /text\/html/);
        assert.equal(response.headers.get("cache-control"), "no-store");
        assert.equal(response.headers.get("x-frame-options"), "DENY");
        assert.equal(response.headers.get("reporting-endpoints"), 'csp-endpoint="/api/public/v1/csp-report"');
        const policy = response.headers.get("content-security-policy") ?? "";
        const nonceMatch = /script-src 'nonce-([A-Za-z0-9+/=]+)' 'strict-dynamic' 'report-sample'/.exec(policy);
        assert.ok(nonceMatch, `expected nonce-based strict-dynamic script-src, got: ${policy}`);
        const nonce = nonceMatch[1]!;
        seenNonces.add(nonce);
        assert.match(policy, /style-src-attr 'none'/);
        assert.match(policy, /frame-ancestors 'none'/);
        assert.match(policy, /report-to csp-endpoint/);
        assert.doesNotMatch(policy, /unsafe-inline|unsafe-eval/);
        assert.match(
          response.headers.get("content-security-policy-report-only") ?? "",
          /require-trusted-types-for 'script'/,
        );
        const html = await response.text();
        const scripts = [...html.matchAll(/<script\b([^>]*)>/g)];
        assert.ok(scripts.length >= 2);
        for (const tag of scripts) {
          assert.ok((tag[1] ?? "").includes(`nonce="${nonce}"`), `script missing nonce on ${path}`);
        }
        for (const tag of html.matchAll(/<link\b([^>]*\brel="modulepreload"[^>]*)>/g)) {
          assert.ok((tag[1] ?? "").includes(`nonce="${nonce}"`), `modulepreload missing nonce on ${path}`);
        }
        assert.doesNotMatch(html, new RegExp(apiSecret));
        faviconPath(html);
      }
      assert.equal(seenNonces.size, 3);
      const frontend = loadAdminFrontend();
      assert.ok(frontend);
      const path = [...frontend.assets.keys()].find((asset) => asset.startsWith("/admin/assets/") && asset.endsWith(".js"));
      assert.ok(path);
      const asset = await app.request(path);
      assert.equal(asset.status, 200);
      assert.match(asset.headers.get("cache-control") ?? "", /immutable/);
      assert.match(asset.headers.get("content-type") ?? "", /javascript/);
      assert.equal((await app.request(path, { headers: { "if-none-match": asset.headers.get("etag")! } })).status, 304);
      const iconPath = faviconPath(frontend.render(true));
      const icon = await app.request(iconPath);
      assert.equal(icon.status, 200);
      assert.match(icon.headers.get("content-type") ?? "", /image\/svg\+xml/);
      assert.equal(icon.headers.get("cache-control"), "public, max-age=31536000, immutable");
      const iconEtag = icon.headers.get("etag");
      assert.ok(iconEtag);
      assert.equal(await icon.text(), readFileSync(new URL("../web/src/assets/favicon.svg", import.meta.url), "utf8"));
      const cached = await app.request(iconPath, { headers: { "if-none-match": iconEtag } });
      assert.equal(cached.status, 304);
      assert.equal(cached.headers.get("etag"), iconEtag);
      assert.equal(cached.headers.get("cache-control"), "public, max-age=31536000, immutable");
      assert.equal(await cached.text(), "");
      const theme = await app.request("/admin/theme.js");
      assert.equal(theme.status, 200);
      assert.equal(theme.headers.get("cache-control"), "public, max-age=0, must-revalidate");
      const css = [...frontend.assets.keys()].find((entry) => entry.endsWith(".css"));
      assert.ok(css);
      for (const url of [path, css, "/admin/theme.js"]) {
        const raw = await app.request(url);
        const bytes = Buffer.from(await raw.arrayBuffer());
        const etags = new Set([raw.headers.get("etag")]);
        for (const [accept, coding] of [["gzip, br", "br"], ["br;q=0, gzip", "gzip"]] as const) {
          const headers = { "accept-encoding": accept, "if-none-match": raw.headers.get("etag")! };
          const response = await app.request(url, { headers });
          assert.equal(response.status, 200);
          assert.equal(response.headers.get("vary"), "Accept-Encoding");
          assert.equal(response.headers.get("content-encoding"), coding);
          assert.equal(response.headers.get("cache-control"), raw.headers.get("cache-control"));
          const encoded = Buffer.from(await response.arrayBuffer());
          assert.deepEqual(coding === "br" ? brotliDecompressSync(encoded) : gunzipSync(encoded), bytes);
          const etag = response.headers.get("etag")!;
          etags.add(etag);
          const cached = await app.request(url, { headers: { ...headers, "if-none-match": etag } });
          assert.equal(cached.status, 304);
          assert.equal(cached.headers.get("vary"), "Accept-Encoding");
          assert.equal(cached.headers.get("etag"), etag);
        }
        assert.equal(etags.size, 3);
        assert.equal((await app.request(url, { headers: { "accept-encoding": "*;q=0" } })).status, 406);
      }
      assert.match(theme.headers.get("content-type") ?? "", /javascript/);
      for (const missing of ["/admin/favicon.svg", "/admin/src/assets/favicon.svg", "/admin/assets/missing.js", "/admin/src/main.tsx", "/admin/assets/%2e%2e%2fpackage.json", "/admin/assets/missing.js.map"]) {
        assert.equal((await app.request(missing)).status, 404);
      }
      assert.equal((await app.request("/api/admin/v1/orders")).status, 401);
      const crossSiteRead = await app.request("/api/admin/v1/orders", {
        headers: { "sec-fetch-site": "cross-site", "sec-fetch-mode": "cors", "sec-fetch-dest": "empty" },
      });
      assert.equal(crossSiteRead.status, 403);
      assert.equal(crossSiteRead.headers.get("vary"), "Sec-Fetch-Dest, Sec-Fetch-Mode, Sec-Fetch-Site");
      const sameSiteRead = await app.request("/api/admin/v1/orders", {
        headers: { "sec-fetch-site": "same-site", "sec-fetch-mode": "cors", "sec-fetch-dest": "empty" },
      });
      assert.equal(sameSiteRead.status, 403);
      assert.equal((await app.request("/api/public/v1/csp-report", { method: "POST", body: "[]" })).status, 204);
      const nonced = frontend.render(true, '"/><script>bad()</script>', false, "testNonceValue123456");
      assert.ok(!nonced.includes("<script>bad()</script>"));
      for (const tag of nonced.matchAll(/<script\b([^>]*)>/g)) {
        assert.ok((tag[1] ?? "").includes('nonce="testNonceValue123456"'));
      }
      assert.equal((await app.request("/healthz")).status, 200);
    } finally {
      services.database.close();
      assert.equal(dirname(resolve(directory)), resolve(tmpdir()));
      assert.ok(basename(directory).startsWith("perpay-admin-frontend-"));
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
