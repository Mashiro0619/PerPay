// SPDX-License-Identifier: MIT
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { DemoError, UUID, eventReceipt, validatePage, validateSnapshot, validateSiteId } from './perpay.mjs';

const recoveryWarning = '恢复后未找到原收款确认，请人工核对。';
const reviewWarning = '请手动查单，核实前请勿发货或重复付款。';
const fulfilledDisputeWarning = '已发货后收款被撤销，请核对发货记录和实际到账。';

function requireSaved(ok) {
  if (!ok) throw new DemoError(503, '本地数据未能完整保存，请稍后重试。');
}

class PaymentConflict extends DemoError {
  constructor(fact, message) {
    super(409, message);
    this.fact = fact;
  }
}

function checkSameVersion(previous, snapshot) {
  if (previous?.version === snapshot.version && (
    snapshot.payment_status !== previous.payment_status || snapshot.refund_status !== previous.refund_status ||
    (previous.payment_basis !== undefined && snapshot.payment_basis !== previous.payment_basis) ||
    snapshot.payable_amount_cents !== previous.payable_amount_cents ||
    snapshot.received_amount_cents !== previous.received_amount_cents ||
    (previous.confirmed_by_operation_id !== undefined && snapshot.confirmed_by_operation_id !== previous.confirmed_by_operation_id)
  )) throw new PaymentConflict({ ...snapshot, order_version: snapshot.version }, '同一订单版本出现不一致的状态，请查单核对。');
}

// Checkout expiry increments the order version without replacing the payment.
function samePayment(current, snapshot) {
  return current?.order_id === snapshot.order_id && current.payment_status === snapshot.payment_status &&
    current.requested_amount_cents === snapshot.requested_amount_cents &&
    current.payable_amount_cents === snapshot.payable_amount_cents &&
    current.received_amount_cents === snapshot.received_amount_cents &&
    current.confirmed_by_operation_id === snapshot.confirmed_by_operation_id &&
    (current.version === snapshot.version || Boolean(snapshot.confirmed_by_operation_id));
}

const orderRows = `
  SELECT o.*, r.order_id AS review_id, r.order_version AS review_version,
    r.resume_state, r.known_snapshot_json, j.state AS job_state
  FROM orders o
  LEFT JOIN payment_reviews r USING (merchant_order_no)
  LEFT JOIN fulfillment_jobs j USING (merchant_order_no)`;

function readOrder(row) {
  if (!row) return null;
  const snapshot = row.snapshot_json ? JSON.parse(row.snapshot_json) : null;
  const fulfilledDispute = row.job_state === 'DONE' && snapshot?.payment_status === 'DISPUTED';
  // A recovery hold outlives failed lookups even if they overwrite the last error.
  let warning;
  if (fulfilledDispute) warning = fulfilledDisputeWarning;
  else if (row.review_version !== null) warning = reviewWarning;
  else if (row.job_state === 'HELD' && snapshot?.payment_status === 'CONFIRMED' && snapshot.refund_status === 'NONE') {
    warning = recoveryWarning;
  }
  return {
    ...row,
    snapshot,
    request: JSON.parse(row.request_json),
    fulfilledDispute,
    needsReview: Boolean(warning) || row.job_state === 'VERIFYING',
    last_error: warning ?? row.last_error,
  };
}

export class DemoStore {
  #statements = new Map();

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
      'CREATE TABLE IF NOT EXISTS payment_reviews (merchant_order_no TEXT PRIMARY KEY REFERENCES orders, order_id TEXT NOT NULL, order_version INTEGER NOT NULL, resume_state TEXT, known_snapshot_json TEXT) STRICT;',
      "CREATE INDEX IF NOT EXISTS fulfillment_syncing ON fulfillment_jobs(state) WHERE state='SYNCING';",
      'CREATE TABLE IF NOT EXISTS event_facts (event_id TEXT PRIMARY KEY, facts_json TEXT NOT NULL, event_json TEXT NOT NULL) STRICT;',
      'CREATE TABLE IF NOT EXISTS received_events (event_id TEXT PRIMARY KEY, body_sha256 TEXT NOT NULL, merchant_order_no TEXT NOT NULL, event_type TEXT NOT NULL, order_version INTEGER NOT NULL, disposition TEXT NOT NULL, received_at INTEGER NOT NULL) STRICT;',
    ].join('\n'));
    try {
      this.transaction(() => {
        if (!this.db.prepare('PRAGMA table_info(orders)').all().some(column => column.name === 'checkout_url')) {
          this.db.exec('ALTER TABLE orders ADD COLUMN checkout_url TEXT');
        }
        if (!this.db.prepare('PRAGMA table_info(payment_reviews)').all().some(column => column.name === 'known_snapshot_json')) {
          this.db.exec('ALTER TABLE payment_reviews ADD COLUMN known_snapshot_json TEXT');
        }
        const existing = this.#meta('perpay_origin');
        // Keep the metadata key for older databases. Its value is the stable website identity.
        const website = this.#meta('perpay_client_id');
        const savedProtocol = this.#meta('payment_protocol');
        const historical = this.#statement('SELECT 1 FROM orders LIMIT 1').get();
        const originalProtocol = savedProtocol ?? (existing !== null ? 'native' : protocol);
        if ((existing !== null && existing !== origin) || (website !== null && website !== siteId) ||
            originalProtocol !== protocol || (website === null && historical && siteId !== 'default')) {
          throw new Error(`数据目录已绑定其他实例、网站或协议（原协议 ${originalProtocol}，当前 ${protocol}）。请保留原目录，改用新的 DEMO_DATA_DIR。`);
        }
        if (existing === null) this.#saveMeta('perpay_origin', origin);
        if (website === null) this.#saveMeta('perpay_client_id', siteId);
        if (savedProtocol === null) this.#saveMeta('payment_protocol', protocol);
      });
    } catch (error) { this.db.close(); throw error; }
  }
  // Only fixed SQL from this class is cached. Order, event and cursor values are bound separately.
  #statement(sql) {
    if (!this.#statements.has(sql)) this.#statements.set(sql, this.db.prepare(sql));
    return this.#statements.get(sql);
  }
  // Never acknowledge a receipt or advance the feed past a skipped write.
  #write(sql, ...values) {
    requireSaved(this.#statement(sql).run(...values).changes === 1);
  }
  #meta(name) {
    return this.#statement('SELECT value FROM meta WHERE name=?').get(name)?.value ?? null;
  }
  #saveMeta(name, value) {
    this.#write('INSERT INTO meta VALUES (?, ?) ON CONFLICT(name) DO UPDATE SET value=excluded.value', name, value);
  }
  transaction(action) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      if (this.protocol === 'native') this.db.exec('SAVEPOINT changes');
      const result = action();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      if (this.protocol === 'native' && error instanceof PaymentConflict) {
        // Reject the whole page, including its cursor, but keep the affected
        // task on hold before another worker can claim it.
        this.db.exec('ROLLBACK TO changes');
        this.reviewInsideTransaction(error.fact);
        this.db.exec('COMMIT');
      }
      throw error;
    } finally {
      if (this.db.isTransaction) this.db.exec('ROLLBACK');
    }
  }
  get(no) {
    return readOrder(this.#statement(`${orderRows} WHERE o.merchant_order_no = ?`).get(no));
  }
  prepare(payload) {
    return this.reserve(payload).row;
  }
  reserve(payload) {
    return this.transaction(() => {
      const existing = this.get(payload.merchant_order_no);
      const serialized = JSON.stringify(payload);
      if (existing) {
        if (existing.request_json !== serialized) throw new DemoError(409, '同一业务单号的参数已固定。重试请用原订单；修改金额或商品时新建业务单号。');
        return { row: existing, retry: true };
      }
      this.#write('INSERT INTO orders (merchant_order_no, request_json, created_at, updated_at) VALUES (?, ?, ?, ?)',
        payload.merchant_order_no, serialized, Date.now(), Date.now());
      return { row: this.get(payload.merchant_order_no), retry: false };
    });
  }
  failure(no, message) {
    this.#statement('UPDATE orders SET last_error = ?, updated_at = ? WHERE merchant_order_no = ?').run(message.slice(0, 500), Date.now(), no);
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
      this.#write('UPDATE orders SET order_id = ?, checkout_url = ?, updated_at = ? WHERE merchant_order_no = ?',
        created.order_id, url.href, Date.now(), no);
    });
  }
  // Keep the last understood snapshot intact, even if the unknown event arrived
  // before the first confirmation. Only a fresh order lookup may lift this pause.
  reviewInsideTransaction(fact) {
    const no = fact.merchant_order_no;
    const row = typeof no === 'string' && this.get(no);
    if (!row) return 'ignored_future_event';
    if (this.protocol !== 'native' || fact.site_id !== this.siteId || !UUID.test(fact.order_id) ||
        !Number.isSafeInteger(fact.order_version) || fact.order_version < 1 ||
        (fact.payment_channel !== undefined && fact.payment_channel !== 'alipay') ||
        (fact.currency !== undefined && fact.currency !== 'CNY')) {
      throw new DemoError(422, '无法核对收款来源或订单版本。');
    }
    if ((row.order_id && row.order_id !== fact.order_id) || (row.review_id && row.review_id !== fact.order_id) ||
        (fact.requested_amount_cents !== undefined && fact.requested_amount_cents !== row.request.amount_cents)) {
      throw new DemoError(409, '待核对的收款与本地订单不一致。');
    }
    if (fact.order_version < Math.max(row.snapshot?.version ?? 0, row.review_version ?? 0)) return 'ignored_older_version';
    this.#write(`INSERT INTO payment_reviews(merchant_order_no, order_id, order_version, resume_state) VALUES (?, ?, ?, ?)
      ON CONFLICT(merchant_order_no) DO UPDATE SET order_version=excluded.order_version`,
      no, fact.order_id, fact.order_version, row.job_state);
    if (row.job_state !== null && row.job_state !== 'DONE') this.#setJob(no, row.job_state, 'HELD');
    this.#write('UPDATE orders SET updated_at=? WHERE merchant_order_no=?', Date.now(), no);
    return 'needs_review';
  }
  #setJob(no, from, to) {
    this.#write('UPDATE fulfillment_jobs SET state=?, updated_at=? WHERE merchant_order_no=? AND state=?',
      to, Date.now(), no, from);
  }
  apply(snapshot, source, expectedVersion, expectedReview) {
    return this.transaction(() => this.applyInsideTransaction(snapshot, source, expectedVersion, expectedReview));
  }
  applyInsideTransaction(snapshot, source, expectedVersion, expectedReview) {
    validateSnapshot(snapshot);
    if ((snapshot.payment_protocol ?? 'native') !== this.protocol) throw new DemoError(409, '订单协议与数据目录不一致。');
    if (this.protocol === 'native' && snapshot.site_id !== this.siteId) throw new DemoError(409, '订单网站与本地数据目录不一致。');
    const row = this.get(snapshot.merchant_order_no);
    if (!row) return 'ignored_unknown_order';
    // Only a lookup that began with this review in sight may clear it.
    if (expectedReview !== undefined && row.review_version !== null && row.review_version !== expectedReview) return 'needs_review';
    if ((row.order_id && row.order_id !== snapshot.order_id) || (row.review_id && row.review_id !== snapshot.order_id)) {
      throw new DemoError(409, '订单 ID 与本地业务订单不一致，未更新状态。');
    }
    const previous = row.snapshot;
    if (row.request.amount_cents !== snapshot.requested_amount_cents) {
      const message = '订单原价与本地业务订单不一致，未更新状态。';
      if (this.protocol === 'native' && previous && previous.version === snapshot.version) {
        throw new PaymentConflict({ ...previous, order_version: previous.version }, message);
      }
      throw new DemoError(409, message);
    }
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
    checkSameVersion(previous, snapshot);
    let job = row.job_state;
    if (row.review_version !== null) {
      if (snapshot.version < row.review_version) return 'ignored_older_version';
      const known = row.known_snapshot_json ? JSON.parse(row.known_snapshot_json) : previous;
      checkSameVersion(known, snapshot);
      if (source !== 'api') {
        this.#write('UPDATE payment_reviews SET order_version=?, known_snapshot_json=? WHERE merchant_order_no=?',
          snapshot.version, JSON.stringify(snapshot), snapshot.merchant_order_no);
        return 'needs_review';
      }
      if (snapshot.payment_status === 'UNPAID' && known && known.payment_status !== 'UNPAID') {
        throw new DemoError(409, '查单结果与原收款记录冲突，请人工核对。');
      }
      // Restore only work that this review paused. An older recovery hold or a
      // completed entitlement must survive a successful lookup.
      if (job === 'HELD' && ['PENDING', 'SYNCING'].includes(row.resume_state)) {
        job = row.resume_state;
        this.#write("UPDATE fulfillment_jobs SET state=? WHERE merchant_order_no=? AND state='HELD'", job, snapshot.merchant_order_no);
      }
      this.#write('DELETE FROM payment_reviews WHERE merchant_order_no=?', snapshot.merchant_order_no);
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
          job === 'HELD') {
        reviewError = recoveryWarning;
      }
      const hold = reviewError !== null || snapshot.payment_status === 'DISPUTED' || snapshot.refund_status !== 'NONE';
      const state = hold ? 'HELD' : source === 'sync' || this.pulling() ? 'SYNCING' : 'PENDING';
      if (!previous || previous.payment_status === 'UNPAID') {
        if (job === null) this.#write('INSERT INTO fulfillment_jobs VALUES (?, ?, ?)', snapshot.merchant_order_no, state, Date.now());
      } else if (job !== null && job !== 'DONE' && job !== state) {
        // Only the sync can release a recovery hold. A newer dispute may always pause work.
        const wait = (job === 'SYNCING' && state === 'PENDING') || (job === 'VERIFYING' && source !== 'sync' && !hold);
        if (!wait) this.#setJob(snapshot.merchant_order_no, job, state);
      }
    }
    if (source === 'return') next.return_received_at = Date.now();
    if (source === 'webhook') next.notification_received_at = Date.now();
    this.#write('UPDATE orders SET order_id = ?, snapshot_json = ?, last_error = ?, updated_at = ? WHERE merchant_order_no = ?',
      snapshot.order_id, JSON.stringify(next), reviewError, Date.now(), snapshot.merchant_order_no);
    return previous && snapshot.version === previous.version ? 'same_version' : 'updated';
  }
  receive(verified) {
    if (verified.test) return 'test';
    return this.transaction(() => this.receiveInsideTransaction(verified, 'webhook'));
  }
  cursor() {
    return this.#meta('events_cursor');
  }
  recovery() {
    return this.#meta('events_recovery');
  }
  pulling() {
    return !!this.#statement("SELECT 1 FROM meta WHERE name IN ('events_more', 'events_recovery')").get();
  }
  // A transition may match any number of rows. Check that none were left behind.
  #moveJobs(from, to) {
    this.#statement('UPDATE fulfillment_jobs SET state=?, updated_at=? WHERE state=?').run(to, Date.now(), from);
    requireSaved(!this.#statement('SELECT 1 FROM fulfillment_jobs WHERE state=? LIMIT 1').get(from));
  }
  #moveReviews(from, to) {
    this.#statement('UPDATE payment_reviews SET resume_state=? WHERE resume_state=?').run(to, from);
    requireSaved(!this.#statement('SELECT 1 FROM payment_reviews WHERE resume_state=? LIMIT 1').get(from));
  }
  expireCursor(cursor) {
    this.transaction(() => {
      if (!cursor || this.cursor() !== cursor) return;
      this.#saveMeta('events_previous_cursor', cursor);
      this.#write("DELETE FROM meta WHERE name='events_cursor'");
      this.#saveMeta('events_recovery', 'start');
      // An empty restored feed cannot vouch for a previously confirmed payment.
      for (const state of ['SYNCING', 'PENDING']) {
        this.#moveJobs(state, 'VERIFYING');
        this.#moveReviews(state, 'HELD');
      }
    });
  }
  receivePage({ data, page }, expectedCursor, anchor = null) {
    if (this.protocol !== 'native') throw new DemoError(502, '只有原生订单支持补拉。');
    validatePage(data, page, true);
    if (page.has_more && page.next_cursor === expectedCursor) throw new DemoError(502, '补拉进度未前进，请核对服务端响应。');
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
      // Any remaining page could revoke a confirmation received by another path.
      // Commit the gate, existing jobs and cursor together, including on restart.
      const gated = this.#meta('events_more') !== null;
      if (page.has_more) {
        if (!gated) this.#saveMeta('events_more', '1');
        this.#moveJobs('PENDING', 'SYNCING');
      } else if (gated) {
        this.#write("DELETE FROM meta WHERE name='events_more'");
      }
      // Reconcile the restored history first, then catch up from the separately
      // saved starting point. Never release work between the two snapshots.
      let next = page.next_cursor;
      if (recovery && recovery !== 'catchup') {
        const start = recovery === 'start' ? anchor : recovery;
        if (!page.has_more) next = start;
        this.#saveMeta('events_recovery', page.has_more ? start : 'catchup');
      } else if (!page.has_more) {
        if (recovery) {
          this.#write("DELETE FROM meta WHERE name='events_recovery'");
          this.#moveJobs('VERIFYING', 'HELD');
        }
        this.#moveJobs('SYNCING', 'PENDING');
        this.#moveReviews('SYNCING', 'PENDING');
      }
      // A job can also have an open review. Count the order once, but report every fulfilled dispute.
      const pending = this.#statement(`SELECT
          (SELECT count(*) FROM payment_reviews) + count(*) FILTER (WHERE r.merchant_order_no IS NULL) AS total,
          count(*) FILTER (WHERE j.state='DONE') AS fulfilled
        FROM fulfillment_jobs j JOIN orders USING (merchant_order_no)
        LEFT JOIN payment_reviews r USING (merchant_order_no)
        WHERE j.state IN ('DONE', 'HELD') AND (
          (j.state='DONE' AND json_extract(snapshot_json,'$.payment_status')='DISPUTED')
          OR (j.state='HELD' AND json_extract(snapshot_json,'$.payment_status')='CONFIRMED'
              AND json_extract(snapshot_json,'$.refund_status')='NONE')
        )`).get();
      this.#saveMeta('events_cursor', next);
      return { count: data.length, more: page.has_more || Boolean(this.recovery()), review: pending.total,
        ...(pending.fulfilled ? { fulfilled_disputes: pending.fulfilled } : {}) };
    });
  }
  recordPaymentEvidence(snapshot, source) {
    const no = snapshot.merchant_order_no;
    const row = this.get(no);
    const current = row?.snapshot;
    if (!samePayment(current, snapshot)) return;
    if (source === 'webhook' && !current.notification_received_at) {
      const now = Date.now();
      this.#write('UPDATE orders SET snapshot_json=?, updated_at=? WHERE merchant_order_no=?',
        JSON.stringify({ ...current, source, notification_received_at: now }), now, no);
    }
    if (source === 'sync' && row.job_state === 'VERIFYING' && current.payment_status === 'CONFIRMED' && current.refund_status === 'NONE') {
      this.#setJob(no, 'VERIFYING', 'SYNCING');
    }
  }
  receiveInsideTransaction({ event, snapshot, digest, needsReview }, source) {
    const existing = this.#statement(`SELECT e.merchant_order_no, e.order_version, e.event_type, e.body_sha256,
        f.facts_json, f.event_json
      FROM received_events e LEFT JOIN event_facts f USING (event_id)
      WHERE e.event_id = ?`).get(event.event_id);
    const native = this.protocol === 'native';
    if (native) {
      if (event.site_id !== this.siteId) throw new DemoError(409, '事件网站与本地数据目录不一致。');
      // Compare business facts. A feed response and a webhook need not have identical JSON bytes.
      const facts = JSON.stringify([event.event_type, event.order_id, event.merchant_order_no, event.order_version,
        event.financial_operation_id, event.reverses_operation_id, event.confirmed_by_operation_id,
        event.currency, event.requested_amount_cents, event.payable_amount_cents, event.received_amount_cents,
        event.payment_status, event.refund_status]);
      if (existing) {
        const prior = existing.event_json !== null;
        // Keep the persisted facts array readable by earlier clients. The full
        // receipt already contains the basis, including for pre-upgrade events.
        const saved = prior && JSON.parse(existing.event_json);
        const conflict = prior
          ? existing.facts_json !== facts || saved.payment_basis !== event.payment_basis || saved.payment_channel !== event.payment_channel
          : existing.merchant_order_no !== event.merchant_order_no || existing.order_version !== event.order_version || existing.event_type !== event.event_type;
        if (conflict) {
          const message = '同一事件号的业务信息不一致，请查单核对。';
          if (prior) throw new PaymentConflict(saved, message);
          throw new DemoError(409, message);
        }
        if (snapshot && prior) this.recordPaymentEvidence(snapshot, source);
        return 'duplicate';
      }
      this.#write('INSERT INTO event_facts VALUES (?, ?, ?)', event.event_id, facts, JSON.stringify(event));
    } else if (existing) {
      if (existing.body_sha256 !== digest) throw new DemoError(409, '相同通知编号对应不同内容。');
      // EasyPay reuses a success ID after a dispute. Apply the verified new confirmation.
      const current = this.get(snapshot.merchant_order_no)?.snapshot;
      if (current?.payment_status === 'CONFIRMED' && current.version === existing.order_version && current.notification_received_at) return 'duplicate';
    }
    const disposition = needsReview ? this.reviewInsideTransaction(event) : this.applyInsideTransaction(snapshot, source);
    if (native && snapshot && disposition === 'ignored_older_version') this.recordPaymentEvidence(snapshot, source);
    if (!native && disposition === 'ignored_unknown_order') throw new DemoError(503, '本地尚未记录该业务订单，请稍后重试。');
    const merchantNo = snapshot?.merchant_order_no ?? (typeof event.merchant_order_no === 'string' ? event.merchant_order_no : 'unknown');
    const version = native ? (Number.isSafeInteger(event.order_version) ? event.order_version : 0) : this.get(merchantNo).snapshot.version;
    if (existing) {
      this.#write('UPDATE received_events SET order_version = ?, disposition = ?, received_at = ? WHERE event_id = ?',
        version, version > existing.order_version ? 'reconfirmed' : disposition, Date.now(), event.event_id);
    } else {
      this.#write('INSERT INTO received_events VALUES (?, ?, ?, ?, ?, ?, ?)',
        event.event_id, digest, merchantNo, event.event_type, version, disposition, Date.now());
    }
    return disposition;
  }
  list() {
    // Limit first so older orders do not need review or job lookups.
    return this.#statement(`${orderRows}
      JOIN (SELECT merchant_order_no FROM orders ORDER BY created_at DESC LIMIT 30)
        USING (merchant_order_no)
      ORDER BY o.created_at DESC`).all().map(item => {
      const row = readOrder(item);
      return {
        merchant_order_no: row.merchant_order_no,
        product_name: row.request.product_name,
        amount_cents: row.request.amount_cents,
        note: row.request.note ?? '',
        notifications: Boolean(row.request.notify_url),
        snapshot: row.snapshot,
        needs_review: row.needsReview,
        fulfilled_dispute: row.fulfilledDispute,
        last_error: row.last_error,
        updated_at: row.updated_at,
      };
    });
  }
  events() {
    // Old EasyPay releases also wrote signed browser returns into this table.
    // Only count receipts that the asynchronous route can substantiate.
    return this.#statement(`SELECT event_id, merchant_order_no, event_type, order_version, disposition, received_at
      FROM received_events ${this.protocol === 'native' ? '' : `JOIN orders USING (merchant_order_no)
        WHERE json_extract(snapshot_json, '$.notification_received_at') IS NOT NULL`}
      ORDER BY received_at DESC LIMIT 30`).all();
  }
  close() {
    this.db.close();
    this.#statements.clear();
  }
}
