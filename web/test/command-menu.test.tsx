import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider, createMemoryRouter } from "react-router";
import { queryClient } from "@/api/client";
import { WorkspaceProvider, WorkspaceNavigationProvider } from "@/workspace";
import { DraftProvider } from "@/drafts";
import { TestPaymentProvider } from "@/components/test-payment-provider";
import { CommandMenuProvider, CommandMenuTrigger } from "@/components/admin/command-menu";
import { TooltipProvider } from "@/components/ui/tooltip";
import { json } from "./fixtures";

function renderCommandMenu() {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url.includes("/api/admin/v1/sites")) {
        return json({
          data: [
            {
              client_id: "site_7acb3afe-88a8-40dc-b8f1-c21c95907b12",
              configuration: { name: "星河商店", accepting_orders: true },
            },
          ],
          page: { next_cursor: null },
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
                  <TestPaymentProvider>
                    <CommandMenuProvider>
                      <CommandMenuTrigger />
                    </CommandMenuProvider>
                  </TestPaymentProvider>
                </WorkspaceNavigationProvider>
              </WorkspaceProvider>
            </DraftProvider>
          </TooltipProvider>
        ),
      },
    ],
    { initialEntries: ["/"] },
  );

  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

describe("GlobalCommandDialog", () => {
  it("opens with Ctrl+K, shows direct settings links, instant searches, UUID jumps, and truncates long site IDs", async () => {
    renderCommandMenu();

    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    const input = await screen.findByPlaceholderText("输入单号、流水号、商户网站或功能名称…");
    expect(input).toBeInTheDocument();

    expect(screen.getByText("修改管理员密码")).toBeInTheDocument();
    expect(screen.getByText("管理员 IP 白名单")).toBeInTheDocument();
    expect(screen.getByText("编辑自动备份策略")).toBeInTheDocument();

    await waitFor(() => {
      const idShortcut = screen.getByText("site_7acb3afe-88a8-40dc-b8f1-c21c95907b12");
      expect(idShortcut).toHaveClass("truncate", "font-mono");
    });

    const uuid = "702b5839-d705-4d38-8147-b5fd64737052";
    fireEvent.change(input, { target: { value: uuid } });
    expect(await screen.findByText(`直接打开内部订单号 ${uuid}`)).toBeInTheDocument();
    expect(screen.getByText(`直接打开内部流水号 ${uuid}`)).toBeInTheDocument();
    expect(screen.getByText(/在回调通知中搜索/)).toBeInTheDocument();
    expect(screen.getByText(/在审计日志中搜索/)).toBeInTheDocument();
  });
});
