import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider, createMemoryRouter, matchRoutes } from "react-router";
import { queryClient } from "@/api/client";
import { appRoutes } from "@/App";
import { WorkspaceProvider, WorkspaceNavigationProvider } from "@/workspace";
import { DraftProvider } from "@/drafts";
import { SidebarProvider } from "@/components/ui/sidebar";
import { TooltipProvider } from "@/components/ui/tooltip";
import { NavUser } from "@/components/nav-user";

describe("admin routes & NavUser global navigation", () => {
  it("matches all 4 restored settings sub-routes directly instead of falling through to redirect-only routes", () => {
    const cases = [
      ["/settings/backup/edit", "settings/backup/edit"],
      ["/settings/security/password", "settings/security/password"],
      ["/settings/security/access", "settings/security/access"],
      ["/settings/security/sessions/sess-123", "settings/security/sessions/:sessionId"],
    ] as const;

    for (const [pathname, expectedRoutePath] of cases) {
      const matched = matchRoutes(appRoutes, pathname);
      expect(matched, pathname).not.toBeNull();
      const leaf = matched!.at(-1)!.route;
      expect(leaf.path).toBe(expectedRoutePath);
      expect(typeof leaf.lazy).toBe("function");
    }
  });

  it("links NavUser security shortcuts to global /settings/security paths even inside a site workspace", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ data: null }), { status: 404 })),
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
                    <SidebarProvider>
                      <NavUser name="admin" pending={false} onLogout={vi.fn()} />
                    </SidebarProvider>
                  </WorkspaceNavigationProvider>
                </WorkspaceProvider>
              </DraftProvider>
            </TooltipProvider>
          ),
        },
      ],
      { initialEntries: ["/sites/site_demo/orders"] },
    );

    render(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: /账户菜单/ }));
    const securityLink = await screen.findByRole("menuitem", { name: "账户与安全" });
    const passwordLink = screen.getByRole("menuitem", { name: "修改登录密码" });
    const accessLink = screen.getByRole("menuitem", { name: "IP 白名单" });

    expect(securityLink).toHaveAttribute("href", "/settings/security");
    expect(passwordLink).toHaveAttribute("href", "/settings/security/password");
    expect(accessLink).toHaveAttribute("href", "/settings/security/access");
  });
});
