import { createHash, timingSafeEqual } from "node:crypto";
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
  #active: MaintenanceJob | null = null;
  #latest: MaintenanceJob | null = null;
  #paused = false;
  #execution: Promise<void> | null = null;
  #observer: { digest: string; address: string; username: string; idle: number; absolute: number } | null = null;

  constructor(hooks: MaintenanceHooks) { this.#hooks = hooks; }
  get paused(): boolean { return this.#paused; }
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
    if (this.#active || this.#paused) throw new MaintenanceError(409, "maintenance_in_progress", "已有维护任务正在执行，请等待完成");
    const job: MaintenanceJob = {
      id: request.operation_id, kind: request.kind, status: "QUEUED", stage: "queued", message: "任务已提交，正在准备执行",
      started_at: Date.now(), finished_at: null, error: null, result: null,
    };
    this.#jobs.set(job.id, { request, job });
    while (this.#jobs.size > 20) this.#jobs.delete(this.#jobs.keys().next().value!);
    this.#active = this.#latest = job;
    const exclusive = request.kind === "RESTORE";
    if (exclusive) {
      // Keep serving traffic while the selected snapshot is checked online.
      this.#paused = !this.#hooks.preflight;
      this.#observer = {
        digest: digest(observer.session.token), address: observer.address, username: observer.session.session.username,
        idle: observer.session.session.idleExpiresAt, absolute: observer.session.session.absoluteExpiresAt,
      };
    }
    this.#execution = new Promise<void>(resolve => setImmediate(resolve)).then(() => this.#execute(request, job, exclusive));
    return job;
  }
  async settled(): Promise<void> { await this.#execution; }
  prepareDatabase(database: AppDatabase): void {
    if (this.#latest?.kind !== "RESTORE" || !this.#latest.result?.requires_login) return;
    database.write(connection => {
      const now = Date.now();
      connection.prepare(
        "UPDATE admin_identity SET session_generation = session_generation + 1, updated_at = CASE WHEN updated_at > ? THEN updated_at ELSE ? END WHERE singleton_key = 1",
      ).run(now, now);
      connection.prepare(
        "UPDATE admin_sessions SET revoked_at = CASE WHEN created_at > ? THEN created_at ELSE ? END, revoke_reason = 'backup_restore' WHERE revoked_at IS NULL",
      ).run(now, now);
    });
  }

  #receiptActive(now = Date.now()): boolean {
    const latest = this.#latest;
    if (this.#paused || !latest || latest.result?.requires_login !== true) return false;
    if (latest.finished_at !== null && now > latest.finished_at + RECEIPT_TTL_MILLISECONDS) {
      this.#observer = null;
      return false;
    }
    return this.#observer !== null;
  }

  #isObserverAuthorized(request: Request, address: string, secureCookies: boolean, now = Date.now()): boolean {
    const observer = this.#observer;
    if (observer === null) return false;
    const cookie = secureCookies ? "__Host-perpay_session" : "perpay_session";
    const token = request.headers.get("cookie")?.split(";").map(value => value.trim()).find(value => value.startsWith(cookie + "="))?.slice(cookie.length + 1);
    if (token === undefined) return false;
    return digestsEqual(digest(token), observer.digest) && address === observer.address && now < Math.min(observer.idle, observer.absolute);
  }

  /** Intercept requests only while writers/database are paused for exclusive maintenance. */
  pausedResponse(
    request: Request,
    resolveAddress: () => string,
    secureCookies: boolean,
    frontend: AdminFrontend | null,
    cspNonce?: string,
  ): Response | null {
    if (!this.#paused) return null;
    const path = new URL(request.url).pathname;
    const fetchRejection = rejectCrossSiteAdminFetch(request, path);
    if (fetchRejection) return fetchRejection;
    const address = resolveAddress();
    const observer = this.#observer;
    const authorized = this.#isObserverAuthorized(request, address, secureCookies);
    const json = (data: unknown, status = 200) => Response.json(data, { status, headers: { "cache-control": "no-store" } });
    if (authorized && observer !== null && request.method === "GET") {
      if (path === "/api/admin/v1/maintenance/jobs") return json({ data: this.state() });
      if (path.startsWith("/api/admin/v1/maintenance/jobs/")) {
        const stored = this.#jobs.get(path.slice("/api/admin/v1/maintenance/jobs/".length));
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
    const now = Date.now();
    if (!this.#receiptActive(now)) return null;
    if (request.method !== "GET") return null;
    const path = new URL(request.url).pathname;
    const latest = this.#latest;
    if (!latest) return null;
    const isList = path === "/api/admin/v1/maintenance/jobs";
    const isLatestJob = path === `/api/admin/v1/maintenance/jobs/${latest.id}`;
    if (!isList && !isLatestJob) return null;
    const fetchRejection = rejectCrossSiteAdminFetch(request, path);
    if (fetchRejection) return fetchRejection;
    if (!this.#isObserverAuthorized(request, resolveAddress(), secureCookies, now)) return null;
    const json = (data: unknown, status = 200) => Response.json(data, { status, headers: { "cache-control": "no-store" } });
    return isList ? json({ data: this.state() }) : json({ data: latest });
  }

  /** Only the initiating session can use this read-only view while writers are stopped. */
  response(
    request: Request,
    address: string,
    secureCookies: boolean,
    frontend: AdminFrontend | null,
    cspNonce?: string,
  ): Response | null {
    return this.pausedResponse(request, () => address, secureCookies, frontend, cspNonce)
      ?? this.receiptResponse(request, () => address, secureCookies);
  }

  async #execute(request: MaintenanceRequest, job: MaintenanceJob, exclusive: boolean): Promise<void> {
    let stopped = false;
    let failure: unknown;
    job.status = "RUNNING";
    const progress = (stage: string, message: string) => { job.stage = stage; job.message = message; };
    try {
      if (request.kind === "RESTORE") {
        if (this.#hooks.preflight) {
          progress("preflight", "正在在线核对备份、实例和部署密钥，收款服务仍在运行");
          await this.#hooks.preflight(request);
        }
        this.#paused = true;
        progress("pausing", "正在等待当前请求结束并暂停收款、查账和通知");
        await this.#hooks.pause();
        stopped = true;
      }
      job.result = await this.#hooks.run(request, progress);
    } catch (error) {
      failure = error;
      if (error instanceof Error && "result" in error) job.result = error.result as MaintenanceResult | null;
    }
    if (exclusive && stopped) {
      progress("resuming", "正在重新打开数据库并恢复服务");
      try { await this.#hooks.resume(); this.#paused = false; }
      catch (error) { failure = error; }
    }
    job.finished_at = Date.now();
    job.status = failure === undefined ? "SUCCEEDED" : "FAILED";
    const preflightFailed = job.stage === "preflight";
    job.stage = failure === undefined ? "completed" : this.#paused ? "recovery_required" : "failed";
    job.message = failure === undefined ? "操作已完成" : this.#paused ? "维护失败，服务未恢复，需人工处理"
      : preflightFailed ? "恢复预检未通过，收款服务未暂停" : "操作未完成，服务已恢复";
    job.error = failure === undefined ? null : (failure instanceof Error ? failure.message : "维护操作失败") +
      (this.#paused ? "；服务仍处于维护状态，请检查服务日志并重启 PerPay。" : "");
    this.#active = null;
    if (job.result?.requires_login !== true && !this.#paused) this.#observer = null;
    try { this.#hooks.completed?.(job); }
    catch (error) { console.error(JSON.stringify({ event: "maintenance_completion_audit_failed", message: error instanceof Error ? error.message : "unknown_error" })); }
  }
}

function digest(token: string): string { return createHash("sha256").update(token).digest("hex"); }

function digestsEqual(leftHex: string, rightHex: string): boolean {
  const left = Buffer.from(leftHex, "hex");
  const right = Buffer.from(rightHex, "hex");
  return left.length === right.length && timingSafeEqual(left, right);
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
