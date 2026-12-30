import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import {
  getRestoreSessionHold,
  queryClient,
  sessionKey,
  setRestoreSessionHold,
  type MaintenanceJob,
} from "../src/api/client";
import { maintenanceKey } from "../src/api/maintenance";
import { AuthProvider } from "../src/context/auth";
import { WorkspaceProvider } from "../src/context/workspace";
import { SystemPage } from "../src/pages/system-page";
import { renderInRouter } from "./admin-render";
import { apiError, json, withIdleMaintenance } from "./fixtures";

const restore: MaintenanceJob = {
  id: "restore-a",
  kind: "RESTORE",
  status: "RUNNING",
  stage: "restoring",
  message: "正在回退数据库",
  started_at: Date.UTC(2026, 10, 1),
  finished_at: null,
  error: null,
  result: null,
};

afterEach(() => setRestoreSessionHold(null));

it.each(["pending", "completed", "recovery_required"])(
  "keeps a restore from another tab protected when receipt access expires (%s)",
  async (stage) => {
    queryClient.setQueryData(sessionKey, { username: "admin" });
    queryClient.setQueryData(maintenanceKey, { active: restore, latest: restore });
    vi.stubGlobal("fetch", vi.fn(async (request: Request) =>
      new URL(request.url).pathname.endsWith("/maintenance/jobs")
        ? apiError("session_invalid", "登录已失效", 401)
        : apiError("service_unavailable", "维护中", 503),
    ));
    renderInRouter(
      <AuthProvider>
        <WorkspaceProvider>
          <SystemPage />
        </WorkspaceProvider>
      </AuthProvider>,
      { initialEntries: ["/system"] },
    );
    expect(await screen.findByText(restore.message)).toBeVisible();

    if (stage !== "pending") {
      const latest: MaintenanceJob = {
        ...restore,
        stage,
        status: stage === "completed" ? "SUCCEEDED" : "FAILED",
        message: "已写入维护结果",
        finished_at: restore.started_at + 1000,
        result: { safety_backup_name: "safe.db", requires_login: true },
      };
      act(() => {
        queryClient.setQueryData(maintenanceKey, { active: null, latest });
      });
      expect(await screen.findByText(/已保留安全备份.*safe\.db/)).toBeVisible();
    }

    await act(async () => {
      await queryClient.refetchQueries({ queryKey: maintenanceKey });
    });
    await waitFor(() => expect(queryClient.getQueryData(maintenanceKey)).toBeUndefined());
    expect(getRestoreSessionHold()).toBe(restore.id);
    expect(screen.queryByRole("button", { name: "立即备份" })).toBeNull();
    if (stage === "pending") {
      expect(await screen.findByText("登录已失效，恢复结果待核对")).toBeVisible();
    } else {
      expect(screen.getByText(/已保留安全备份.*safe\.db/)).toBeVisible();
      expect(screen.queryByText("登录已失效，恢复结果待核对")).toBeNull();
    }
    if (stage === "recovery_required") {
      expect(screen.getByText("维护失败，服务未恢复")).toBeVisible();
    } else {
      expect(screen.getByRole("button", { name: "重新登录" })).toBeEnabled();
    }
  },
);

it("retires an unsubmitted confirmation when another tab starts restoring", async () => {
  const user = userEvent.setup();
  queryClient.setQueryData(sessionKey, { username: "admin" });
  queryClient.setQueryData(maintenanceKey, { active: null, latest: null });
  const requests = vi.fn(withIdleMaintenance(() => apiError("service_unavailable", "维护中", 503)));
  vi.stubGlobal("fetch", requests);
  renderInRouter(
    <AuthProvider>
      <WorkspaceProvider>
        <SystemPage />
      </WorkspaceProvider>
    </AuthProvider>,
    { initialEntries: ["/system"] },
  );
  await user.click(await screen.findByRole("button", { name: "立即备份" }));
  expect(await screen.findByRole("alertdialog", { name: "立即创建数据库备份" })).toBeVisible();

  act(() => { queryClient.setQueryData(maintenanceKey, { active: restore, latest: restore }); });
  await waitFor(() => expect(getRestoreSessionHold()).toBe(restore.id));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
  expect(await screen.findByText(restore.message)).toBeVisible();
  expect(requests.mock.calls.every(([request]) => request.method === "GET")).toBe(true);
});

it("keeps every pending backup download disabled until that file settles", async () => {
  const user = userEvent.setup();
  const files = ["first.db", "second.db"].map((name) => ({
    name, size_bytes: 1234, sha256: "a".repeat(64), schema_version: 55,
    restore_status: "candidate", created_at: "2026-08-17T08:00:00Z", safety_backup: false,
  }));
  const downloads: ((response: Response) => void)[] = [];
  queryClient.setQueryData(sessionKey, { username: "admin" });
  vi.stubGlobal("fetch", withIdleMaintenance((request) => {
    const path = new URL(request.url).pathname;
    if (path.endsWith("/system/backups")) return json({ data: { items: files } });
    if (path.endsWith("/download")) return new Promise<Response>(resolve => downloads.push(resolve));
    return apiError("service_unavailable", "维护中", 503);
  }));
  renderInRouter(
    <AuthProvider><WorkspaceProvider><SystemPage /></WorkspaceProvider></AuthProvider>,
    { initialEntries: ["/system"] },
  );
  const table = await screen.findByRole("region", { name: "备份文件列表" });
  const [first, second] = await within(table).findAllByRole("button", { name: "下载" });
  await user.click(first!);
  await user.click(second!);
  await waitFor(() => expect(downloads).toHaveLength(2));
  expect(first).toBeDisabled();
  expect(second).toBeDisabled();
  await act(async () => downloads[0]!(apiError("backup_changed", "文件已变化")));
  await waitFor(() => expect(first).toBeEnabled());
  expect(second).toBeDisabled();
  await act(async () => downloads[1]!(apiError("backup_changed", "文件已变化")));
  await waitFor(() => expect(second).toBeEnabled());

  // Two activations may occur before React commits the disabled attribute.
  act(() => {
    first!.click();
    first!.click();
  });
  await waitFor(() => expect(downloads).toHaveLength(3));
  expect(first).toBeDisabled();
  expect(second).toBeEnabled();
  await act(async () => downloads[2]!(apiError("backup_changed", "文件已变化")));
  await waitFor(() => expect(first).toBeEnabled());
});
