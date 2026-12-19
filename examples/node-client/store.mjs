// SPDX-License-Identifier: MIT
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { DemoError, eventReceipt, validateSnapshot, validateSiteId } from './perpay.mjs';

const recoveryWarning = '恢复后未找到原收款确认，请人工核对。';

// Checkout expiry increments the order version without replacing the payment.
function samePayment(current, snapshot) {
  return current?.order_id === snapshot.order_id && current.payment_status === snapshot.payment_status &&
    current.requested_amount_cents === snapshot.requested_amount_cents &&
    current.payable_amount_cents === snapshot.payable_amount_cents &&
    current.received_amount_cents === snapshot.received_amount_cents &&
    current.confirmed_by_operation_id === snapshot.confirmed_by_operation_id &&
    (current.version === snapshot.version || Boolean(snapshot.confirmed_by_operation_id));
}

export class DemoStore {
  constructor(filename, origin, siteId, protocol = 'native') {
    if (!['native', 'epay_v1', 'epay_v2'].includes(protocol)) throw new Error('支付协议无效。');
    if (protocol === 'native') siteId = validateSiteId(siteId);
    else if (!/^[1-9]\d{0,19}$/.test(siteId)) throw new Error('易支付 PID 无效。');
    this.protocol = protocol;
    this.siteId = siteId;
    this.origin = origin;
    if (filename !== ':memory:') mkdirSync(dirname(filename), { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(filename);
    this.db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000;');
    this.db.exec([
      'CREATE TABLE IF NOT EXISTS meta (name TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;',
      'CREATE TABLE IF NOT EXISTS orders (merchant_order_no TEXT PRIMARY KEY, request_json TEXT NOT NULL, order_id TEXT UNIQUE, checkout_url TEXT, snapshot_json TEXT, last_error TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL) STRICT;',
      'CREATE TABLE IF NOT EXISTS fulfillment_jobs (merchant_order_no TEXT PRIMARY KEY, state TEXT NOT NULL, updated_at INTEGER NOT NULL) STRICT;',
      "CREATE INDEX IF NOT EXISTS fulfillment_syncing ON fulfillment_jobs(state) WHERE state='SYNCING';",
      'CREATE TABLE IF NOT EXISTS event_facts (event_id TEXT PRIMARY KEY, facts_json TEXT NOT NULL, event_json TEXT NOT NULL) STRICT;',
      'CREATE TABLE IF NOT EXISTS received_events (event_id TEXT PRIMARY KEY, body_sha256 TEXT NOT NULL, merchant_order_no TEXT NOT NULL, event_type TEXT NOT NULL, order_version INTEGER NOT NULL, disposition TEXT NOT NULL, received_at INTEGER NOT NULL) STRICT;',
    ].join('\n'));
    try {
      this.transaction(() => {
        if (!this.db.prepare('PRAGMA table_info(orders)').all().some(column => column.name === 'checkout_url')) {
          this.db.exec('ALTER TABLE orders ADD COLUMN checkout_url TEXT');
        }
        const existing = this.db.prepare('SELECT value FROM meta WHERE name = ?').get('perpay_origin');
        // Keep the metadata key for older databases. Its value is the stable website identity.
        const website = this.db.prepare('SELECT value FROM meta WHERE name = ?').get('perpay_client_id');
        const savedProtocol = this.db.prepare('SELECT value FROM meta WHERE name = ?').get('payment_protocol');
        const historical = this.db.prepare('SELECT 1 FROM orders LIMIT 1').get();
        const originalProtocol = savedProtocol?.value ?? (existing ? 'native' : protocol);
        if ((existing && existing.value !== origin) || (website && website.value !== siteId) ||
            originalProtocol !== protocol || (!website && historical && siteId !== 'default')) {
          throw new Error(`数据目录已绑定其他实例、网站或协议（原协议 ${originalProtocol}，当前 ${protocol}）。请保留原目录，改用新的 DEMO_DATA_DIR。`);
        }
        this.db.prepare('INSERT OR IGNORE INTO meta VALUES (?, ?)').run('perpay_origin', origin);
        this.db.prepare('INSERT OR IGNORE INTO meta VALUES (?, ?)').run('perpay_client_id', siteId);
        this.db.prepare('INSERT OR IGNORE INTO meta VALUES (?, ?)').run('payment_protocol', protocol);
      });
    } catch (error) { this.db.close(); throw error; }
  }
  transaction(action) {
    this.db.exec('BEGIN IMMEDIATE');
    try { const result = action(); this.db.exec('COMMIT'); return result; }
    catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  get(no) {
    const row = this.db.prepare('SELECT * FROM orders WHERE merchant_order_no = ?').get(no);
    return row ? { ...row, request: JSON.parse(row.request_json), snapshot: row.snapshot_json ? JSON.parse(row.snapshot_json) : null } : null;
  }
  prepare(payload) {
    return this.transaction(() => {
      const existing = this.get(payload.merchant_order_no);
      const serialized = JSON.stringify(payload);
      if (existing && existing.request_json !== serialized) throw new DemoError(409, '同一业务单号的参数已固定。重试请用原订单；修改金额或商品时新建业务单号。');
      if (!existing) this.db.prepare('INSERT INTO orders (merchant_order_no, request_json, created_at, updated_at) VALUES (?, ?, ?, ?)').run(payload.merchant_order_no, serialized, Date.now(), Date.now());
      return this.get(payload.merchant_order_no);
    });
  }
  failure(no, message) {
    this.db.prepare('UPDATE orders SET last_error = ?, updated_at = ? WHERE merchant_order_no = ?').run(message.slice(0, 500), Date.now(), no);
  }
  saveCheckout(no, created) {
    const url = new URL(created.checkout_url);
    if (this.protocol === 'native' || !/^[1-9]\d{0,63}$/.test(created.order_id) ||
        url.origin !== this.origin || url.username || url.password || url.search || url.hash ||
        !/^\/checkout\/pct1_[A-Za-z0-9_-]{43}$/.test(url.pathname)) throw new DemoError(502, '创建响应的订单或收银台地址无效。');
    this.transaction(() => {
      const row = this.get(no);
      if (!row) throw new DemoError(404, '本地没有这个业务订单。');
      if (row.order_id && row.order_id !== created.order_id) throw new DemoError(409, '创建响应的订单 ID 与本地业务订单不一致。');
      this.db.prepare('UPDATE orders SET order_id = ?, checkout_url = ?, updated_at = ? WHERE merchant_order_no = ?')
        .run(created.order_id, url.href, Date.now(), no);
    });
  }
  apply(snapshot, source, expectedVersion) { return this.transaction(() => this.applyInsideTransaction(snapshot, source, expectedVersion)); }
  applyInsideTransaction(snapshot, source, expectedVersion) {
    validateSnapshot(snapshot);
    if ((snapshot.payment_protocol ?? 'native') !== this.protocol) throw new DemoError(409, '订单协议与数据目录不一致。');
    if (this.protocol === 'native' && snapshot.site_id !== this.siteId) throw new DemoError(409, '订单网站与本地数据目录不一致。');
    const row = this.get(snapshot.merchant_order_no);
    if (!row) return 'ignored_unknown_order';
    if (row.request.amount_cents !== snapshot.requested_amount_cents || (row.order_id && row.order_id !== snapshot.order_id)) throw new DemoError(409, '订单 ID 或金额与本地业务订单不一致，未更新状态。');
    const previous = row.snapshot;
    if (this.protocol !== 'native') {
      // A notification may have committed while this lookup was in flight.
      if (expectedVersion !== undefined && (previous?.version ?? 0) !== expectedVersion) return 'ignored_older_version';
      if (['CLOSED', 'EXPIRED'].includes(previous?.checkout_status)) {
        snapshot = { ...snapshot, checkout_status: previous.checkout_status, checkout_url: null, expires_at: previous.expires_at };
      }
      // Compatibility responses have no remote order version. Version this local projection.
      const payment = ['CONFIRMED', 'DISPUTED'].includes(previous?.payment_status) && snapshot.payment_status === 'UNPAID'
        ? 'DISPUTED' : snapshot.payment_status;
      const changed = previous && previous.payment_status !== payment;
      snapshot = { ...snapshot, payment_status: payment, version: previous ? previous.version + Number(changed) : 1 };
    }
    if (previous && snapshot.version < previous.version) return 'ignored_older_version';
    if (previous && snapshot.version === previous.version && (
      snapshot.payment_status !== previous.payment_status || snapshot.refund_status !== previous.refund_status ||
      snapshot.payable_amount_cents !== previous.payable_amount_cents ||
      snapshot.received_amount_cents !== previous.received_amount_cents ||
      (previous.confirmed_by_operation_id !== undefined && snapshot.confirmed_by_operation_id !== previous.confirmed_by_operation_id)
    )) {
      throw new DemoError(409, '同一订单版本出现不一致的状态，未更新本地记录。');
    }
    const next = { ...previous, ...snapshot, source };
    let reviewError = null;
    if (this.protocol === 'native' && !samePayment(previous, snapshot)) delete next.notification_received_at;
    if (this.protocol === 'native' && snapshot.payment_status !== 'UNPAID') {
      next.checkout_url = null;
      // An earlier payment may already have been fulfilled outside this store.
      // A later lookup may refresh its evidence, but must not create a new task.
      // Recovery can leave a confirmed order on hold. The same confirmation
      // arriving again (even at a newer checkout version) cannot lift that hold.
      if (previous?.payment_status === 'CONFIRMED' && previous.refund_status === 'NONE' &&
          snapshot.payment_status === 'CONFIRMED' && snapshot.refund_status === 'NONE' &&
          (!previous.confirmed_by_operation_id || previous.confirmed_by_operation_id === snapshot.confirmed_by_operation_id) &&
          this.db.prepare("SELECT 1 FROM fulfillment_jobs WHERE merchant_order_no=? AND state='HELD'").get(snapshot.merchant_order_no)) {
        reviewError = recoveryWarning;
      }
      const hold = reviewError !== null || snapshot.payment_status === 'DISPUTED' || snapshot.refund_status !== 'NONE';
      const syncing = source === 'sync' || this.recovery();
      const state = hold ? 'HELD' : syncing ? 'SYNCING' : 'PENDING';
      if (!previous || previous.payment_status === 'UNPAID') {
        this.db.prepare('INSERT INTO fulfillment_jobs VALUES (?, ?, ?) ON CONFLICT DO NOTHING')
          .run(snapshot.merchant_order_no, state, Date.now());
      } else {
        // A delayed lookup must not release a confirmation before the last
        // page of this pull. A newer dispute can still put the task on hold.
        this.db.prepare(`UPDATE fulfillment_jobs SET state=?, updated_at=?
          WHERE merchant_order_no=? AND state NOT IN ('DONE', ?)
            AND NOT (state='SYNCING' AND ?='PENDING')
            AND NOT (state='VERIFYING' AND ?)`)
          .run(state, Date.now(), snapshot.merchant_order_no, state, state, Number(source !== 'sync' && !hold));
      }
    }
    if (source === 'return') next.return_received_at = Date.now();
    if (source === 'webhook') next.notification_received_at = Date.now();
    this.db.prepare('UPDATE orders SET order_id = ?, snapshot_json = ?, last_error = ?, updated_at = ? WHERE merchant_order_no = ?').run(snapshot.order_id, JSON.stringify(next), reviewError, Date.now(), snapshot.merchant_order_no);
    return previous && snapshot.version === previous.version ? 'same_version' : 'updated';
  }
  receive(verified) {
    if (verified.test) return 'test';
    return this.transaction(() => this.receiveInsideTransaction(verified, 'webhook'));
  }
  cursor() {
    return this.db.prepare("SELECT value FROM meta WHERE name='events_cursor'").get()?.value ?? null;
  }
  recovery() {
    return this.db.prepare("SELECT value FROM meta WHERE name='events_recovery'").get()?.value ?? null;
  }
  expireCursor(cursor) {
    this.transaction(() => {
      if (!cursor || this.cursor() !== cursor) return;
      this.db.prepare("INSERT OR REPLACE INTO meta VALUES ('events_previous_cursor', ?)").run(cursor);
      this.db.exec("DELETE FROM meta WHERE name='events_cursor'; INSERT OR REPLACE INTO meta VALUES ('events_recovery','start')");
      // An empty restored feed cannot vouch for a previously confirmed payment.
      this.db.prepare("UPDATE fulfillment_jobs SET state='VERIFYING', updated_at=? WHERE state IN ('SYNCING','PENDING')").run(Date.now());
    });
  }
  receivePage({ data, page }, expectedCursor, anchor = null) {
    if (this.protocol !== 'native' || !Array.isArray(data) || !page?.next_cursor || typeof page.has_more !== 'boolean') {
      throw new DemoError(502, '补拉结果不完整。');
    }
    return this.transaction(() => {
      if (this.cursor() !== expectedCursor) throw new DemoError(409, '另一轮补拉已完成，请重试。');
      const recovery = this.recovery();
      if (recovery === 'start' && !anchor) throw new DemoError(502, '缺少恢复同步的起点。');
      for (const event of data) {
        const receipt = eventReceipt(event, this.siteId);
        if (receipt.test) throw new DemoError(502, '补拉结果含测试通知。');
        const digest = createHash('sha256').update(JSON.stringify(event)).digest('hex');
        this.receiveInsideTransaction({ ...receipt, digest }, 'sync');
      }
      // Reconcile the restored history first, then catch up from the separately
      // saved starting point. Never release work between the two snapshots.
      let next = page.next_cursor;
      let review = 0;
      if (recovery && recovery !== 'catchup') {
        const start = recovery === 'start' ? anchor : recovery;
        if (!page.has_more) next = start;
        this.db.prepare("UPDATE meta SET value=? WHERE name='events_recovery'").run(page.has_more ? start : 'catchup');
      } else if (!page.has_more) {
        if (recovery) {
          this.db.exec("DELETE FROM meta WHERE name='events_recovery'");
          review = this.db.prepare(`UPDATE orders SET last_error=? WHERE merchant_order_no IN
            (SELECT merchant_order_no FROM fulfillment_jobs WHERE state='VERIFYING')`).run(recoveryWarning).changes;
          this.db.prepare("UPDATE fulfillment_jobs SET state='HELD',updated_at=? WHERE state='VERIFYING'").run(Date.now());
        }
        this.db.prepare("UPDATE fulfillment_jobs SET state='PENDING',updated_at=? WHERE state='SYNCING'").run(Date.now());
      }
      this.db.prepare("INSERT OR REPLACE INTO meta VALUES ('events_cursor', ?)").run(next);
      return { count: data.length, more: page.has_more || Boolean(this.recovery()), review };
    });
  }
  recordPaymentEvidence(snapshot, source) {
    const no = snapshot.merchant_order_no;
    const current = this.get(no)?.snapshot;
    if (!samePayment(current, snapshot)) return;
    if (source === 'webhook' && !current.notification_received_at) {
      const now = Date.now();
      this.db.prepare('UPDATE orders SET snapshot_json=?, updated_at=? WHERE merchant_order_no=?')
        .run(JSON.stringify({ ...current, source, notification_received_at: now }), now, no);
    }
    if (source === 'sync' && current.payment_status === 'CONFIRMED' && current.refund_status === 'NONE') {
      this.db.prepare("UPDATE fulfillment_jobs SET state='SYNCING',updated_at=? WHERE merchant_order_no=? AND state='VERIFYING'")
        .run(Date.now(), no);
    }
  }
  receiveInsideTransaction({ event, snapshot, digest, ignoredFutureEvent }, source) {
    const existing = this.db.prepare('SELECT * FROM received_events WHERE event_id = ?').get(event.event_id);
    const native = this.protocol === 'native';
    if (native) {
      if (event.site_id !== this.siteId) throw new DemoError(409, '事件网站与本地数据目录不一致。');
      // Compare business facts. A feed response and a webhook need not have identical JSON bytes.
      const facts = JSON.stringify([event.event_type, event.order_id, event.merchant_order_no, event.order_version,
        event.financial_operation_id, event.reverses_operation_id, event.confirmed_by_operation_id,
        event.currency, event.requested_amount_cents, event.payable_amount_cents, event.received_amount_cents,
        event.payment_status, event.refund_status]);
      if (existing) {
        const prior = this.db.prepare('SELECT facts_json FROM event_facts WHERE event_id=?').get(event.event_id);
        if (prior ? prior.facts_json !== facts : existing.merchant_order_no !== event.merchant_order_no ||
            existing.order_version !== event.order_version || existing.event_type !== event.event_type) {
          throw new DemoError(409, '同一事件号的业务信息不一致，请查单核对。');
        }
        if (snapshot && prior) this.recordPaymentEvidence(snapshot, source);
        return 'duplicate';
      }
      this.db.prepare('INSERT INTO event_facts VALUES (?, ?, ?)').run(event.event_id, facts, JSON.stringify(event));
    } else if (existing) {
      if (existing.body_sha256 !== digest) throw new DemoError(409, '相同通知编号对应不同内容。');
      // EasyPay reuses a success ID after a dispute. Apply the verified new confirmation.
      const current = this.get(snapshot.merchant_order_no)?.snapshot;
      if (current?.payment_status === 'CONFIRMED' && current.version === existing.order_version && current.notification_received_at) return 'duplicate';
    }
    const disposition = ignoredFutureEvent || !snapshot ? 'ignored_future_event' : this.applyInsideTransaction(snapshot, source);
    if (native && disposition === 'ignored_older_version') this.recordPaymentEvidence(snapshot, source);
    if (!native && disposition === 'ignored_unknown_order') throw new DemoError(503, '本地尚未记录该业务订单，请稍后重试。');
    const merchantNo = snapshot?.merchant_order_no ?? (typeof event.merchant_order_no === 'string' ? event.merchant_order_no : 'unknown');
    const version = native ? (Number.isSafeInteger(event.order_version) ? event.order_version : 0) : this.get(merchantNo).snapshot.version;
    if (existing) {
      this.db.prepare('UPDATE received_events SET order_version = ?, disposition = ?, received_at = ? WHERE event_id = ?')
        .run(version, version > existing.order_version ? 'reconfirmed' : disposition, Date.now(), event.event_id);
    } else {
      this.db.prepare('INSERT INTO received_events VALUES (?, ?, ?, ?, ?, ?, ?)').run(event.event_id, digest, merchantNo, event.event_type, version, disposition, Date.now());
    }
    return disposition;
  }
  list() {
    return this.db.prepare('SELECT merchant_order_no FROM orders ORDER BY created_at DESC LIMIT 30').all().map(({ merchant_order_no }) => {
      const row = this.get(merchant_order_no);
      return { merchant_order_no, product_name: row.request.product_name, amount_cents: row.request.amount_cents, note: row.request.note ?? '', notifications: Boolean(row.request.notify_url), snapshot: row.snapshot, last_error: row.last_error, updated_at: row.updated_at };
    });
  }
  events() {
    // Old EasyPay releases also wrote signed browser returns into this table.
    // Only count receipts that the asynchronous route can substantiate.
    return this.db.prepare(`SELECT event_id, merchant_order_no, event_type, order_version, disposition, received_at
      FROM received_events ${this.protocol === 'native' ? '' : `JOIN orders USING (merchant_order_no)
        WHERE json_extract(snapshot_json, '$.notification_received_at') IS NOT NULL`}
      ORDER BY received_at DESC LIMIT 30`).all();
  }
  close() { this.db.close(); }
}
