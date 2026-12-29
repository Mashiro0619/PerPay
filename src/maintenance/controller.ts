import { createHash, timingSafeEqual } from "node:crypto";
import { setImmediate } from "node:timers/promises";
import { assertChangedOnce } from "../database/statement.ts";
import type { AuthenticatedSession } from "../identity/service.ts";
import { webAssetResponse } from "../http/web/asset-response.ts";
import type { AdminFrontend } from "../http/web/admin.ts";
import type { AppDatabase } from "../database/database.ts";
import { MaintenanceError, type MaintenanceJob, type MaintenanceRequest, type MaintenanceResult, type MaintenanceState } from "./model.ts";

export interface MaintenanceObserver {
  session: AuthenticatedSession;
  address: string;
}
interface StoredJob {
  request: MaintenanceRequest;
  job: MaintenanceJob;
}
export const RECEIPT_TTL_MILLISECONDS = 60_000;
const JOBS = "/api/admin/v1/maintenance/jobs";
const json = (data: unknown, status = 200) => Response.json(data, { status, headers: { "cache-control": "no-store" } });

interface MaintenanceHooks {
  preflight?(request: Extract<MaintenanceRequest, { kind: "RESTORE" }>): Promise<void>;
  pause(): Promise<void>;
  resume(): Promise<void>;
  run(request: MaintenanceRequest, progress: (stage: string, message: string) => void): Promise<MaintenanceResult>;
  completed?(job: MaintenanceJob): void;
}

/** Keeps the management page responsive while the business database is closed. */
export class MaintenanceController {
  readonly #hooks: MaintenanceHooks;
  readonly #jobs = new Map<string, StoredJob>();
  #latest: MaintenanceJob | null = null;
  #execution = Promise.resolve();
  #restore: {
    phase: "preflight" | "pausing" | "paused" | "receipt";
    job: MaintenanceJob;
    digest: Buffer;
    address: string;
    username: string;
    idle: number;
    absolute: number;
  } | null = null;

  constructor(hooks: MaintenanceHooks) { this.#hooks = hooks; }
  get paused(): boolean {
    return this.#restore?.phase === "pausing" || this.#restore?.phase === "paused";
  }
  get #active() { return this.#latest?.finished_at === null ? this.#latest : null; }
  state(): MaintenanceState { return { active: this.#active, latest: this.#latest }; }
  get(id: string): MaintenanceJob {
    const stored = this.#jobs.get(id);
    if (!stored) throw new MaintenanceError(404, "maintenance_job_not_found", "没有找到这项维护任务");
    return stored.job;
  }
  start(request: MaintenanceRequest, observer: MaintenanceObserver): MaintenanceJob {
    const previous = this.#jobs.get(request.operation_id);
    if (previous) {
      if (JSON.stringify(previous.request) !== JSON.stringify(request)) {
        throw new MaintenanceError(409, "maintenance_operation_conflict", "这次操作的内容已改变，请重新提交");
      }
      return previous.job;
    }
    if (this.#active || this.paused) throw new MaintenanceError(409, "maintenance_in_progress", "已有维护任务正在执行，请等待完成");
    const job: MaintenanceJob = {
      id: request.operation_id, kind: request.kind, status: "QUEUED", stage: "queued", message: "任务已提交，正在准备执行",
      started_at: Date.now(), finished_at: null, error: null, result: null,
    };
    this.#jobs.set(job.id, { request, job });
    while (this.#jobs.size > 20) this.#jobs.delete(this.#jobs.keys().next().value!);
    this.#latest = job;
    // A new operation always retires the previous observer, including its post-restore receipt.
    this.#restore = request.kind === "RESTORE" ? {
      job, phase: this.#hooks.preflight ? "preflight" : "pausing",
      digest: digest(observer.session.token), address: observer.address, username: observer.session.session.username,
      idle: observer.session.session.idleExpiresAt, absolute: observer.session.session.absoluteExpiresAt,
    } : null;
    this.#execution = setImmediate().then(() => this.#execute(request, job));
    return job;
  }

  settled(): Promise<void> { return this.#execution; }

  prepareDatabase(database: AppDatabase): void {
    if (this.#latest?.kind !== "RESTORE" || !this.#latest.result?.requires_login) return;
    database.write(connection => {
      const now = Date.now();
      const result = connection.prepare(`
        UPDATE admin_identity SET session_generation = session_generation + 1, updated_at = max(updated_at, ?)
        WHERE singleton_key = 1
      `).run(now);
      assertChangedOnce(result.changes, "restored session generation");
      connection.prepare(`
        UPDATE admin_sessions SET revoked_at = max(created_at, ?), revoke_reason = 'backup_restore'
        WHERE revoked_at IS NULL
      `).run(now);
      if (connection.prepare("SELECT 1 FROM admin_sessions WHERE revoked_at IS NULL LIMIT 1").get()) {
        throw new Error("restored session revocation is incomplete");
      }
    });
  }

  #authorizedObserver(request: Request, address: string, secureCookies: boolean, now = Date.now()) {
    const observer = this.#restore;
    if (!observer) return null;
    const prefix = secureCookies ? "__Host-perpay_session=" : "perpay_session=";
    for (const entry of request.headers.get("cookie")?.split(";") ?? []) {
      const cookie = entry.trim();
      if (cookie.startsWith(prefix)) {
        const valid = timingSafeEqual(digest(cookie.slice(prefix.length)), observer.digest);
        return valid && address === observer.address && now < Math.min(observer.idle, observer.absolute) ? observer : null;
      }
    }
    return null;
  }

  /** Intercept requests only while writers/database are paused for exclusive maintenance. */
  pausedResponse(
    request: Request,
    resolveAddress: () => string,
    secureCookies: boolean,
    frontend: AdminFrontend | null,
    cspNonce?: string,
  ): Response | null {
    if (!this.paused) return null;
    const path = new URL(request.url).pathname;
    const fetchRejection = rejectCrossSiteAdminFetch(request, path);
    if (fetchRejection) return fetchRejection;
    const observer = this.#authorizedObserver(request, resolveAddress(), secureCookies);
    if (observer && request.method === "GET") {
      if (path === JOBS) return json({ data: this.state() });
      if (path.startsWith(JOBS + "/")) {
        const stored = this.#jobs.get(path.slice(JOBS.length + 1));
        return stored ? json({ data: stored.job }) : json({ error: { code: "maintenance_job_not_found", message: "没有找到这项维护任务" } }, 404);
      }
      if (path === "/api/admin/v1/session") return json({ data: {
        username: observer.username, csrf_token_required: true,
        idle_expires_at: new Date(observer.idle).toISOString(), absolute_expires_at: new Date(observer.absolute).toISOString(),
      } });
      if (frontend) {
        const asset = frontend.assets.get(path);
        if (asset) return webAssetResponse(request, asset, "no-store");
        if (path === "/admin" || path.startsWith("/admin/")) {
          return new Response(frontend.render(true, undefined, false, cspNonce), {
            headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" },
          });
        }
      }
    }
    const failed = this.#active === null;
    if (request.method === "GET" && (path === "/healthz" || path === "/readyz")) {
      return json({ status: failed ? "maintenance_failed" : "maintenance", operation: "RESTORE" },
        failed || path === "/readyz" ? 503 : 200);
    }
    if (failed) return json({ error: {
      code: "maintenance_unavailable",
      message: "维护后服务未能恢复。请管理员检查日志和安全备份，排除故障后重启 PerPay。",
    } }, 503);
    return json({ error: { code: "maintenance_in_progress", message: "系统正在维护，完成后会自动恢复服务" } }, 503);
  }

  /** Short-lived post-restore receipt (runs after audit & restored admin IP allowlist). */
  receiptResponse(
    request: Request,
    resolveAddress: () => string,
    secureCookies: boolean,
  ): Response | null {
    if (this.#restore?.phase !== "receipt") return null;
    const latest = this.#restore.job;
    const now = Date.now();
    if (latest.finished_at !== null && now > latest.finished_at + RECEIPT_TTL_MILLISECONDS) {
      this.#restore = null;
      return null;
    }
    if (request.method !== "GET") return null;
    const path = new URL(request.url).pathname;
    if (path !== JOBS && path !== JOBS + "/" + latest.id) return null;
    const rejection = rejectCrossSiteAdminFetch(request, path);
    if (rejection) return rejection;
    if (!this.#authorizedObserver(request, resolveAddress(), secureCookies, now)) return null;
    return json({ data: path === JOBS ? this.state() : latest });
  }

  async #execute(request: MaintenanceRequest, job: MaintenanceJob): Promise<void> {
    const restore = this.#restore;
    let acceptingProgress = true;
    let failure: Error | null = null;
    job.status = "RUNNING";
    const progress = (stage: string, message: string) => { job.stage = stage; job.message = message; };
    try {
      if (restore && request.kind === "RESTORE") {
        if (this.#hooks.preflight) {
          progress("preflight", "正在在线核对备份、实例和部署密钥，收款服务仍在运行");
          await this.#hooks.preflight(request);
        }
        restore.phase = "pausing";
        progress("pausing", "正在等待当前请求结束并暂停收款、查账和通知");
        await this.#hooks.pause();
        restore.phase = "paused";
      }
      job.result = await this.#hooks.run(request, (stage, message) => {
        if (acceptingProgress) progress(stage, message);
      });
    } catch (error) {
      failure = error instanceof Error ? error : new Error("维护操作失败");
      if ("result" in failure) job.result = failure.result as MaintenanceResult | null;
    } finally {
      acceptingProgress = false;
    }
    if (restore?.phase === "paused") {
      progress("resuming", "正在重新打开数据库并恢复服务");
      try {
        await this.#hooks.resume();
        if (job.result?.requires_login === true) restore.phase = "receipt";
        else this.#restore = null;
      } catch (error) {
        failure = error instanceof Error ? error : new Error("维护操作失败");
      }
    }
    job.finished_at = Date.now();
    if (restore?.phase === "preflight") this.#restore = null;
    if (failure) {
      job.status = "FAILED";
      job.stage = this.paused ? "recovery_required" : "failed";
      job.message = this.paused ? "维护失败，服务未恢复，需人工处理"
        : restore?.phase === "preflight" ? "恢复预检未通过，收款服务未暂停" : "操作未完成，服务已恢复";
      job.error = failure.message + (this.paused ? "；服务仍处于维护状态，请检查服务日志并重启 PerPay。" : "");
    } else {
      job.status = "SUCCEEDED";
      job.stage = "completed";
      job.message = "操作已完成";
    }
    try { this.#hooks.completed?.(job); }
    catch (error) { console.error(JSON.stringify({ event: "maintenance_completion_audit_failed", message: error instanceof Error ? error.message : "unknown_error" })); }
  }
}

function digest(token: string): Buffer {
  return createHash("sha256").update(token).digest();
}

function rejectCrossSiteAdminFetch(request: Request, path: string): Response | null {
  const fetchSite = request.headers.get("sec-fetch-site");
  if (
    path.startsWith("/api/admin/v1/") &&
    fetchSite !== null &&
    fetchSite !== "same-origin" &&
    fetchSite !== "none"
  ) {
    return Response.json(
      { error: { code: "origin_not_allowed", message: "请求来源不受信任" } },
      { status: 403, headers: { "cache-control": "no-store", vary: "Sec-Fetch-Dest, Sec-Fetch-Mode, Sec-Fetch-Site" } },
    );
  }
  return null;
}
