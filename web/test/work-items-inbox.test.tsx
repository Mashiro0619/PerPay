import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider, createMemoryRouter } from "react-router";
import { queryClient } from "@/api/client";
import { SystemStatusBoundary } from "@/features/system-status";
import { WorkspaceProvider, WorkspaceNavigationProvider } from "@/workspace";
import { DraftProvider } from "@/drafts";
import { TooltipProvider } from "@/components/ui/tooltip";
import WorkItems from "@/pages/WorkItems";
import { json } from "./fixtures";

function renderWorkItems() {
  vi.stubGlobal("innerWidth", 1440);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url.includes("/api/admin/v1/system/status")) {
        return json({
          data: {
            status: "ready",
            ok: true,
            configured: true,
            version: "1.1.0",
            instance_id: "inst-test",
            database: { ok: true, result: "ok" },
            ledger: { enabled: true, collection_ready: true, last_success_at: "2026-12-04T12:00:00Z", last_success_age_milliseconds: 1000, last_error_code: null },
            reconciliation: { enabled: true, confirmation_ready: true, pending_orders: 0, last_success_at: "2026-12-04T12:00:00Z", last_error_code: null },
            webhook: { enabled: true, pending_deliveries: 0, last_success_at: "2026-12-04T12:00:00Z", last_error_code: null },
            backup: { enabled: true, ok: true, status: "ok", backup_available: true, backup_in_progress: false, backup_required: false, recovery_required: false, clock_moved_backwards: false, configuration_mismatch: false, instance_matches: true, retained_count: 3, last_attempt_at: "2026-12-04T12:00:00Z", last_success_at: "2026-12-04T12:00:00Z", content_verified_at: "2026-12-04T12:00:00Z", last_error_stage: null },
            work_items: {
              total: 12,
              financial_exceptions: 5,
              ledger_conflicts: 3,
              notification_failures: 4,
            },
          },
        });
      }
      if (url.includes("/api/admin/v1/work-items")) {
        return json({
          data: [
            {
              type: "FINANCIAL_EXCEPTION",
              resource_id: "ex-1",
              priority: 100,
              created_at: "2026-12-04T12:00:00Z",
              ignored_at: null,
              exception_type: "UNDERPAID",
              status: "OPEN",
              order_id: "ord-1",
              ledger_entry_id: "led-1",
              order_summary: {
                order_id: "ord-1",
                api_client_id: "site-a",
                site_name: "测试站点 A",
                merchant_order_no: "ORD_001",
                product_name: "商品甲",
                payable_amount_cents: 1000,
              },
            },
            {
              type: "FINANCIAL_EXCEPTION",
              resource_id: "ex-2",
              priority: 90,
              created_at: "2026-12-04T11:50:00Z",
              ignored_at: null,
              exception_type: "OVERPAID",
              status: "OPEN",
              order_id: "ord-2",
              ledger_entry_id: "led-2",
              order_summary: {
                order_id: "ord-2",
                api_client_id: "site-a",
                site_name: "测试站点 A",
                merchant_order_no: "ORD_002",
                product_name: "商品乙",
                payable_amount_cents: 2000,
              },
            },
          ],
          page: { next_cursor: null },
        });
      }
      if (url.includes("/api/admin/v1/reconciliation/exceptions/")) {
        const id = url.split("/").pop()!;
        return json({
          data: {
            exception_id: id,
            exception_type: id === "ex-1" ? "UNDERPAID" : "OVERPAID",
            status: "OPEN",
            order_id: null,
            ledger_entry_id: null,
            created_at: "2026-12-04T12:00:00Z",
            reminder_ignored: false,
            details: {},
          },
        });
      }
      return json({ data: [] });
    }),
  );

  const router = createMemoryRouter(
    [
      {
        path: "*",
        element: (
          <TooltipProvider>
            <DraftProvider>
              <WorkspaceProvider>
                <WorkspaceNavigationProvider>
                  <SystemStatusBoundary>
                    <WorkItems />
                  </SystemStatusBoundary>
                </WorkspaceNavigationProvider>
              </WorkspaceProvider>
            </DraftProvider>
          </TooltipProvider>
        ),
      },
    ],
    { initialEntries: ["/work-items"] },
  );

  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

describe("WorkItems inbox triage", () => {
  it("renders live category tab counts, accessible checkboxes, J/K keyboard triage, and footer stepper", async () => {
    renderWorkItems();

    const queue = await screen.findByRole("region", { name: "待办事项队列" });
    const rows = Array.from(queue.querySelectorAll<HTMLElement>("[data-work-item-key]"));
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveAttribute("data-selected", "true");
    expect(rows[1]).toHaveAttribute("data-selected", "false");

    await waitFor(() => {
      expect(screen.getByRole("tab", { name: /全部.*12/ })).toBeInTheDocument();
      expect(screen.getByRole("tab", { name: /收款异常.*5/ })).toBeInTheDocument();
      expect(screen.getByRole("tab", { name: /账本冲突.*3/ })).toBeInTheDocument();
      expect(screen.getByRole("tab", { name: /通知失败.*4/ })).toBeInTheDocument();
    });

    const rowCheckboxes = screen.getAllByRole("checkbox", { name: /选择待办：/ });
    expect(rowCheckboxes).toHaveLength(2);

    // Pressing j moves selection down; typing j in the search input does NOT
    fireEvent.keyDown(window, { key: "j" });
    expect(rows[1]).toHaveAttribute("data-selected", "true");
    expect(screen.getByText("当前第 2 / 2 条")).toBeInTheDocument();

    const search = screen.getByPlaceholderText("搜索单号、流水号或原因…");
    fireEvent.keyDown(search, { key: "k" });
    expect(rows[1]).toHaveAttribute("data-selected", "true");

    fireEvent.keyDown(window, { key: "k" });
    expect(rows[0]).toHaveAttribute("data-selected", "true");
    expect(screen.getByText("当前第 1 / 2 条")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "下一条" }));
    expect(rows[1]).toHaveAttribute("data-selected", "true");
  });
});
