import { z } from "zod";

const operation = { operation_id: z.uuid() };
const backup = { name: z.string().min(1).max(255), expected_sha256: z.string().regex(/^[0-9a-f]{64}$/u) };

export const maintenanceRequestSchema = z.discriminatedUnion("kind", [
  z.object({ ...operation, kind: z.literal("BACKUP") }).strict(),
  z.object({ ...operation, ...backup, kind: z.literal("RESTORE") }).strict(),
  z.object({ ...operation, ...backup, kind: z.literal("DELETE_BACKUP") }).strict(),
]);

export type MaintenanceRequest = z.infer<typeof maintenanceRequestSchema>;
export type MaintenanceKind = MaintenanceRequest["kind"];
export interface MaintenanceResult {
  backup_name?: string;
  safety_backup_name?: string;
  requires_login?: boolean;
}
export interface MaintenanceJob {
  id: string;
  kind: MaintenanceKind;
  status: "QUEUED" | "RUNNING" | "SUCCEEDED" | "FAILED";
  stage: string;
  message: string;
  started_at: number;
  finished_at: number | null;
  error: string | null;
  result: MaintenanceResult | null;
}
export interface MaintenanceState {
  active: MaintenanceJob | null;
  latest: MaintenanceJob | null;
}
export class MaintenanceError extends Error {
  readonly status: 404 | 409 | 503;
  readonly code: "maintenance_job_not_found" | "maintenance_operation_conflict" | "maintenance_in_progress" | "maintenance_unavailable";
  constructor(status: MaintenanceError["status"], code: MaintenanceError["code"],
    message: string) {
    super(message);
    this.name = "MaintenanceError";
    this.status = status;
    this.code = code;
  }
}
