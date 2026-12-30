import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { dirname } from "node:path";
import { test } from "node:test";
import { HTTP_TEST_ADMIN_PASSWORD } from "./http-fixture.ts";
import { createSitePaymentFixture } from "./site-payment-fixture.ts";

test("parallel HTTP fixtures isolate leases, logins, clocks and writes from the seed", async (t) => {
  async function open() {
    const fixture = await createSitePaymentFixture();
    t.after(() => {
      fixture.close();
      assert.equal(existsSync(dirname(fixture.config.dataDir)), false);
    });
    return fixture;
  }
  const [first, second] = await Promise.all([open(), open()]);
  const lease = (fixture: typeof first) => fixture.database.read((connection) =>
    connection.prepare("SELECT owner_token FROM app_lease WHERE lease_key = 1").get()?.owner_token,
  );
  assert.notEqual(first.config.databasePath, second.config.databasePath);
  assert.equal(first.database.instanceId(), second.database.instanceId());
  assert.ok(lease(first) && lease(second));
  assert.notEqual(lease(first), lease(second));

  const now = second.now();
  first.setNow(now + 60_000);
  const session = await first.identity.login(HTTP_TEST_ADMIN_PASSWORD);
  const site = first.createSite("isolated");
  assert.ok(first.identity.authenticate(session.sessionToken));
  assert.ok(first.sites.get(site.clientId));
  assert.equal(second.now(), now);

  for (const other of [second, await open()]) {
    assert.equal(other.identity.authenticate(session.sessionToken), undefined);
    assert.equal(other.sites.get(site.clientId), null);
  }
});
