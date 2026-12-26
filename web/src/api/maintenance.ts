import { ApiError, api, getSessionRequestGeneration, result, type MaintenanceJob } from "@/api/client";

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
  const response = await api.downloadBackupFile({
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
