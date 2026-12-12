import type { HttpBindings } from "@hono/node-server";
import type { AppConfig } from "../config.ts";
import type { ActivityRecorder } from "../audit/activity.ts";
import type { AppDatabase } from "../database/database.ts";
import { appendAuditEvent } from "../database/identity-store.ts";
import { MaintenanceController } from "./controller.ts";
import { runMaintenanceWorker } from "./worker-client.ts";
import { preflightRestore } from "../backup/health.ts";

export interface HostedApplication {
  app: { fetch(request: Request, environment?: Partial<HttpBindings>): Response | Promise<Response> };
  close(): Promise<void>;
  database?: AppDatabase;
  activity?: ActivityRecorder;
  backupHealth?: { readonly invalidate?: () => void };
}

const MAINTENANCE_CORE_ACTIONS: Readonly<Record<string, string>> = {
  BACKUP: "backup.run_once",
  DELETE_BACKUP: "backup.delete",
  RESTORE: "backup.restore",
};

/** Replaces the whole application after offline maintenance without closing its HTTP listener. */
export async function createApplicationHost(config: AppConfig, start: (maintenance: MaintenanceController) => Promise<HostedApplication>) {
  let activeRequests = 0;
  let drained: (() => void) | null = null;
  let closing = false;
  const waitForRequests = () => activeRequests === 0 ? Promise.resolve() : new Promise<void>(resolve => { drained = resolve; });
  const release = () => {
    activeRequests--;
    if (activeRequests === 0) { drained?.(); drained = null; }
  };
  let current: HostedApplication;
  const maintenance = new MaintenanceController({
    preflight: async (request) => {
      if (!current.database) throw new Error("无法核对当前实例，已取消恢复。");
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
      const coreAction = MAINTENANCE_CORE_ACTIONS[job.kind];
      const coreEventIds: string[] = [];
      if (coreAction && current.database) {
        try {
          const backupName = typeof job.result?.backup_name === "string" ? job.result.backup_name : undefined;
          const appended = current.database.write(connection => appendAuditEvent(connection, {
            occurredAt: Date.now(),
            actorType: "SYSTEM",
            action: coreAction,
            outcome,
            subjectType: backupName ? "backup" : "maintenance",
            subjectId: backupName ?? job.id,
            details: { operation_id: job.id, kind: job.kind, status: job.status, ...job.result },
            context: { siteId: null, siteName: null },
          }));
          coreEventIds.push(appended.eventId);
        } catch (error) {
          console.error(JSON.stringify({ level: "error", event: "maintenance_audit_write_failed", kind: job.kind, message: error instanceof Error ? error.message : "unknown_error" }));
        }
      }
      current.activity?.record({ action: "maintenance.completed", sourceType: "INTERNAL", actorType: "SYSTEM",
        outcome, subjectType: "maintenance", subjectId: job.id,
        details: { kind: job.kind, status: job.status, ...job.result }, coreEventIds });
    },
  });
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
      } finally { release(); }
    },
    async close(): Promise<void> {
      closing = true;
      await maintenance.settled();
      await waitForRequests();
      await current.close();
    },
  };
}
