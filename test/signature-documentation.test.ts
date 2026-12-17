// SPDX-License-Identifier: MIT
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { it } from "node:test";
import { signApiRequest, verifyApiRequestSignature } from "../src/security/api-signature.ts";
import { verifyWebhookSignature, webhookSignature } from "../src/notifications/model.ts";

const { site, vectors } = JSON.parse(readFileSync(
  new URL("../docs/development/native-v2/signature-vectors.json", import.meta.url), "utf8",
));

it("validates the signed API and webhook examples against the production implementation", () => {
  assert.equal(vectors.length, 17);
  for (const sample of vectors) {
    const h = sample.headers;
    const body = Buffer.from(sample.body);
    if (sample.kind === "api") {
      const input = { body, target: sample.target, secret: site.api, method: sample.method, clientId: site.client_id,
        keyId: site.key_id, timestamp: h["x-perpay-timestamp"], nonce: h["x-perpay-nonce"] };
      const auth = signApiRequest(input);
      assert.equal(auth.signature, h["x-perpay-signature"], sample.label);
      verifyApiRequestSignature({ ...input, authentication: auth, now: new Date(Number(auth.timestamp) * 1000) });
    } else {
      const input = { body, siteId: site.site_id, deliveryId: h["x-perpay-webhook-delivery-id"],
        eventId: h["x-perpay-webhook-event-id"], attemptNumber: Number(h["x-perpay-webhook-attempt"]),
        timestamp: Number(h["x-perpay-webhook-timestamp"]) };
      const signature = h["x-perpay-webhook-signature"] as string;
      assert.equal(webhookSignature({ ...input, secret: site.wh }), signature.split(",")[0], sample.label);
      assert.ok(verifyWebhookSignature({ ...input, secrets: [site.wh], signature }, input.timestamp));
      assert.equal(verifyWebhookSignature({ ...input, secrets: [site.previous], signature }, input.timestamp), signature.includes(","));
      assert.ok(!verifyWebhookSignature({ ...input, secrets: [site.wh], signature }, input.timestamp + 301));
      assert.ok(!verifyWebhookSignature({ ...input, secrets: [site.wh], signature, body: Buffer.concat([body, Buffer.from(" ")]) }, input.timestamp));
    }
  }
});
