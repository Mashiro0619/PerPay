import { api, checkedDownload, getSessionRequestGeneration, result, type MaintenanceJob } from "@/api/client";

export const maintenanceKey = ["maintenance"] as const;

export function maintenanceJobRequiresLogin(job: MaintenanceJob | null | undefined): boolean {
  return (job?.status === "SUCCEEDED" || job?.status === "FAILED") &&
    job.stage !== "recovery_required" && job.result?.requires_login === true;
}

export async function getMaintenanceState(signal: AbortSignal) {
  return (await result(api.getMaintenanceState({ signal }))).data;
}

export async function getMaintenanceJob(id: string, signal: AbortSignal) {
  return (await result(api.getMaintenanceJob({ path: { id }, signal }))).data;
}

export async function downloadManagedBackupFile(
  name: string,
  expectedSha256: string,
  signal: AbortSignal,
): Promise<Blob> {
  const generation = getSessionRequestGeneration();
  const reply = await api.downloadBackupFile({
    path: { name },
    query: { expected_sha256: expectedSha256 },
    parseAs: "blob",
    signal,
  });
  signal.throwIfAborted();
  const { data, type } = checkedDownload(reply, generation);
  if (
    !(data instanceof Blob) ||
    !data.size ||
    (type !== "application/vnd.sqlite3" && type !== "application/octet-stream")
  ) {
    throw new Error("未收到完整的备份文件，请重新下载。");
  }
  return data;
}
