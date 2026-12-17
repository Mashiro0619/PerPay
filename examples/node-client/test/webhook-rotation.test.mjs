// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { createHash, createHmac, randomUUID } from 'node:crypto';
import { describe, it } from 'node:test';
import { DemoError, verifyWebhook } from '../perpay.mjs';

const oldKey = 'pp_wh_' + Buffer.alloc(32, 1).toString('base64url');
const newKey = 'pp_wh_' + Buffer.alloc(32, 2).toString('base64url');
const now = 2_000_000_000_000;
const site = 'shop-test';
function signed({ keys = [oldKey], timestamp = now / 1000, extra = {} } = {}) {
  const eventId = randomUUID(), deliveryId = randomUUID();
  const event = { schema: 'perpay:event:v2', event_type: 'WEBHOOK_TEST', event_id: eventId, site_id: site, occurred_at_ms: now, ...extra };
  const bytes = Buffer.from(JSON.stringify(event));
  const hash = createHash('sha256').update(bytes).digest('hex');
  const material = ['perpay:webhook:v2', site, timestamp, deliveryId, eventId, 1, hash].join('\n');
  const signature = keys.map(key => 'v2=' + createHmac('sha256', key).update(material).digest('hex')).join(', ');
  const headers = new Headers({ 'x-perpay-webhook-site-id': site, 'x-perpay-webhook-timestamp': String(timestamp),
    'x-perpay-webhook-delivery-id': deliveryId, 'x-perpay-webhook-event-id': eventId,
    'x-perpay-webhook-attempt': '1', 'x-perpay-webhook-signature': signature });
  return { headers, bytes, event };
}
const statusIs = status => error => error instanceof DemoError && error.status === status;
const verify = (input, key = oldKey) => verifyWebhook(input.headers, input.bytes, key, site, now);
describe('Webhook v2 rotation', () => {
  it('accepts either active signature during grace and stops accepting the old one afterwards', () => {
    for (const keys of [[newKey, oldKey], [oldKey, newKey]]) {
      const request = signed({ keys });
      for (const key of keys) {
        const receipt = verify(request, key);
        assert.equal(receipt.test, true);
        assert.deepEqual(receipt.event, request.event);
      }
    }
    assert.throws(() => verify(signed(), newKey), statusIs(401));
    assert.throws(() => verify(signed({ keys: [newKey] })), statusIs(401));
  });
  it('rejects altered raw bytes and contradictory diagnostic events', () => {
    const request = signed();
    assert.throws(() => verify({ ...request, bytes: Buffer.concat([request.bytes, Buffer.from(' ')]) }), statusIs(401));
    for (const extra of [{ order_id: randomUUID() }, { site_id: 'other' }, { payment_status: 'CONFIRMED' }]) {
      assert.throws(() => verify(signed({ extra })), statusIs(422));
    }
  });
  it('accepts the five-minute boundary in seconds and rejects either side beyond it', () => {
    for (const sign of [-1, 1]) {
      assert.equal(verify(signed({ timestamp: now / 1000 + sign * 300 })).test, true);
      assert.throws(() => verify(signed({ timestamp: now / 1000 + sign * 301 })), statusIs(503));
    }
  });
  it('rejects malformed and ambiguous headers', () => {
    for (const [name, value] of [
      ['site-id', 'another'], ['timestamp', '0'], ['timestamp', '02000000000'], ['timestamp', String(now)],
      ['delivery-id', 'invalid-id'], ['event-id', 'invalid-id'], ['attempt', '0'],
      ['signature', 'v2=broken'], ['signature', 'v1=' + '1'.repeat(64)],
    ]) {
      const request = signed();
      request.headers.set('x-perpay-webhook-' + name, value);
      assert.throws(() => verify(request), statusIs(401), name);
    }
    const many = signed({ keys: [newKey, oldKey, oldKey] });
    assert.throws(() => verify(many), statusIs(401));
  });
});
