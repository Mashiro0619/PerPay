import { ApiError, getSessionRequestGeneration, result, type BackupFile } from "@/api/client";
import { client } from "@/api/generated/client.gen";

export type MaintenanceKind = "BACKUP" | "RESTORE" | "DELETE_BACKUP" | "ARCHIVE";
export type MaintenanceJob = {
  id: string;
  kind: MaintenanceKind;
  status: "QUEUED" | "RUNNING" | "SUCCEEDED" | "FAILED";
  stage: string;
  message: string;
  started_at: number;
  finished_at: number | null;
  error: string | null;
  result: { archive_id?: string; backup_name?: string; safety_backup_name?: string; requires_login?: boolean } | null;
};
export type MaintenanceState = { active: MaintenanceJob | null; latest: MaintenanceJob | null };
export type MaintenanceRequest = { operation_id: string } & (
  { kind: "BACKUP" } |
  { kind: "ARCHIVE"; before: string } |
  { kind: "RESTORE" | "DELETE_BACKUP"; name: string; expected_sha256: string }
);
export type ManagedBackupFile = BackupFile & { sha256: string | null; safety_backup?: boolean };
export const maintenanceKey = ["maintenance"] as const;

export function maintenanceJobRequiresLogin(job: MaintenanceJob | null | undefined): boolean {
  return (job?.status === "SUCCEEDED" || job?.status === "FAILED") && job.result?.requires_login === true;
}

export async function getMaintenanceState(signal: AbortSignal): Promise<MaintenanceState> {
  const response = await result(client.get<{ 200: { data: MaintenanceState } }>({ url: "/api/admin/v1/maintenance/jobs", signal }));
  return response.data;
}

export async function getMaintenanceJob(id: string, signal: AbortSignal): Promise<MaintenanceJob> {
  const response = await result(client.get<{ 200: { data: MaintenanceJob } }>({ url: "/api/admin/v1/maintenance/jobs/{id}", path: { id }, signal }));
  return response.data;
}

export async function startMaintenance(request: MaintenanceRequest, signal: AbortSignal): Promise<MaintenanceJob> {
  const response = await result(client.post<{ 202: { data: MaintenanceJob } }>({
    url: "/api/admin/v1/maintenance/jobs", body: request, headers: { "Content-Type": "application/json" }, signal,
  }));
  return response.data;
}

export async function listManagedBackupFiles(signal: AbortSignal): Promise<{ data: { items: ManagedBackupFile[] } }> {
  return result(client.get<{ 200: { data: { items: ManagedBackupFile[] } } }>({ url: "/api/admin/v1/system/backups", signal }));
}

export async function downloadManagedBackupFile(
  name: string,
  expectedSha256: string,
  signal: AbortSignal,
): Promise<Blob> {
  const generation = getSessionRequestGeneration();
  const response = await client.get<Blob>({
    url: "/api/admin/v1/system/backups/{name}/download",
    path: { name },
    query: { expected_sha256: expectedSha256 },
    parseAs: "blob",
    signal,
  });
  signal.throwIfAborted();
  if (generation !== getSessionRequestGeneration()) {
    throw new DOMException("管理员会话已变化，已忽略旧请求结果。", "AbortError");
  }
  if (response.error instanceof Error && response.error.name === "AbortError") {
    throw response.error;
  }
  if (!response.response?.ok) {
    throw new ApiError(response.response, response.error);
  }
  if (
    response.error !== undefined ||
    !(response.data instanceof Blob) ||
    !/^(application\/vnd\.sqlite3|application\/octet-stream)(;|$)/i.test(
      response.response.headers.get("content-type") ?? "",
    )
  ) {
    throw new Error("未收到完整的备份文件，请重新下载。");
  }
  return response.data;
}
