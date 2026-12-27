import type { HttpBindings } from "@hono/node-server";
import type { AppConfig } from "../config.ts";
import type { RunningApplication } from "../application.ts";
import type { MaintenanceKind } from "./model.ts";
import { appendAuditEvent } from "../database/identity-store.ts";
import { MaintenanceController } from "./controller.ts";
import { runMaintenanceWorker } from "./worker-client.ts";
import { preflightRestore } from "../backup/health.ts";

export interface HostedApplication extends Pick<RunningApplication, "database" | "activity" | "backupHealth" | "close"> {
  app: { fetch(request: Request, environment?: Partial<HttpBindings>): Response | Promise<Response> };
}

const MAINTENANCE_CORE_ACTIONS: Record<MaintenanceKind, string> = {
  BACKUP: "backup.run_once",
  DELETE_BACKUP: "backup.delete",
  RESTORE: "backup.restore",
};

/** Replaces the whole application after offline maintenance without closing its HTTP listener. */
export async function createApplicationHost(config: AppConfig, start: (maintenance: MaintenanceController) => Promise<HostedApplication>) {
  let activeRequests = 0;
  let draining: PromiseWithResolvers<void> | undefined;
  let closing = false;
  let shutdown: Promise<void> | undefined;

  function waitForRequests() {
    return activeRequests ? (draining ??= Promise.withResolvers<void>()).promise : undefined;
  }
  let current: HostedApplication;
  const maintenance = new MaintenanceController({
    preflight: async request => {
      await preflightRestore(config.backupDir, request.name, request.expected_sha256,
        current.database.instanceId(), config.masterKey, { rebuildState: true });
    },
    pause: async () => { await waitForRequests(); await current.close(); },
    resume: async () => { current = await start(maintenance); },
    run: (request, progress) => runMaintenanceWorker(request,
      { dataDir: config.dataDir, backupDir: config.backupDir, masterKey: config.masterKey }, progress),
    completed: job => {
      if (maintenance.paused) {
        console.error(JSON.stringify({
          level: "error", event: "maintenance_recovery_required", operation_id: job.id,
          kind: job.kind, stage: job.stage, safety_backup: job.result?.safety_backup_name,
          message: job.error,
        }));
        return;
      }
      if (job.kind === "BACKUP" || job.kind === "DELETE_BACKUP") {
        current.backupHealth?.invalidate?.();
      }
      const outcome = job.status === "SUCCEEDED" ? "SUCCESS" : "FAILURE";
      const details = { kind: job.kind, status: job.status, ...job.result };
      const coreEventIds: string[] = [];
      try {
        const backupName = typeof job.result?.backup_name === "string" ? job.result.backup_name : undefined;
        const appended = current.database.write(connection => appendAuditEvent(connection, {
          occurredAt: Date.now(),
          actorType: "SYSTEM",
          action: MAINTENANCE_CORE_ACTIONS[job.kind],
          outcome,
          subjectType: backupName ? "backup" : "maintenance",
          subjectId: backupName ?? job.id,
          details: { operation_id: job.id, ...details },
          context: { siteId: null, siteName: null },
        }));
        coreEventIds.push(appended.eventId);
      } catch (error) {
        console.error(JSON.stringify({ level: "error", event: "maintenance_audit_write_failed", kind: job.kind, message: error instanceof Error ? error.message : "unknown_error" }));
      }
      current.activity.record({
        action: "maintenance.completed", sourceType: "INTERNAL", actorType: "SYSTEM",
        outcome, subjectType: "maintenance", subjectId: job.id, details, coreEventIds,
      });
    },
  });

  async function stop() {
    closing = true;
    // An admitted request may still submit a job before returning its response.
    await waitForRequests();
    await maintenance.settled();
    await current.close();
  }

  current = await start(maintenance);
  return {
    maintenance,
    beginShutdown(): void {
      closing = true;
    },
    async fetch(request: Request, environment?: Partial<HttpBindings>): Promise<Response> {
      if (maintenance.paused) return current.app.fetch(request, environment);
      if (closing) return Response.json({ error: { code: "service_stopping", message: "服务正在停止" } }, { status: 503 });
      activeRequests++;
      try {
        // Handlers finish their database work before returning. Archive downloads
        // stream an immutable file and do not keep a database connection in use.
        return await current.app.fetch(request, environment);
      } finally {
        if (--activeRequests === 0 && draining) {
          draining.resolve();
          draining = undefined;
        }
      }
    },
    close() {
      return shutdown ??= stop();
    },
  };
}
