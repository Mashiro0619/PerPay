import { useState } from "react";
import { createMemoryRouter, Link, Outlet, RouterProvider, useNavigate } from "react-router";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { DirtyBar } from "../src/components/dirty-bar";
import { SelectionBar } from "../src/components/selection-bar";
import { DraftProvider, useDraftNavigation, useRegisterDraft } from "../src/context/drafts";

function DirtyForm({
  dirty,
  message = "表单有未保存更改",
}: {
  dirty: boolean;
  message?: string;
}) {
  useRegisterDraft(dirty, { message });
  return <div data-testid="dirty-state">{dirty ? "dirty" : "clean"}</div>;
}

describe("DraftProvider", () => {
  it("protects drafts without a save bar on reload and releases them when clean", () => {
    const { rerender } = render(<DirtyForm dirty />);
    expect(fireEvent(window, new Event("beforeunload", { cancelable: true }))).toBe(false);
    rerender(<DirtyForm dirty={false} />);
    expect(fireEvent(window, new Event("beforeunload", { cancelable: true }))).toBe(true);
  });

  it("consumes repeated save shortcuts and keeps reload protection until saving completes", () => {
    const onSave = vi.fn();
    const props = { headless: true, dirty: true, onSave, onReset: vi.fn() };
    const { rerender, unmount } = render(<DirtyBar {...props} />);
    const key = { key: "s", ctrlKey: true };
    expect(fireEvent.keyDown(window, key)).toBe(false);
    expect(fireEvent.keyDown(window, { ...key, repeat: true })).toBe(false);
    rerender(<DirtyBar {...props} saving dirty={false} />);
    expect(fireEvent.keyDown(window, key)).toBe(false);
    expect(onSave).toHaveBeenCalledOnce();
    expect(fireEvent(window, new Event("beforeunload", { cancelable: true }))).toBe(false);
    unmount();
    expect(fireEvent.keyDown(window, key)).toBe(true);
  });

  it("reserves each bottom offset until the last visible bar of that kind closes", () => {
    const save = vi.fn();
    const root = document.documentElement.dataset;
    const bars = (dirty: boolean, count: number) => (
      <>
        <DirtyBar dirty={dirty} onSave={save} onReset={vi.fn()} />
        <SelectionBar count={count} onClear={vi.fn()}>忽略</SelectionBar>
      </>
    );
    const first = render(bars(true, 1));
    const second = render(bars(true, 3));
    first.unmount();
    expect(root.dirtyBar).toBe("true");
    expect(root.selectionBar).toBe("true");
    second.rerender(bars(false, 3));
    expect(root.dirtyBar).toBeUndefined();
    expect(root.selectionBar).toBe("true");
    second.rerender(bars(true, 0));
    expect(root.selectionBar).toBeUndefined();
    expect(root.dirtyBar).toBe("true");
    fireEvent.keyDown(window, { key: "s", ctrlKey: true });
    expect(save).toHaveBeenCalledOnce();
    second.unmount();
    expect(root.dirtyBar).toBeUndefined();
  });

  it("keeps dirty protection active across proceed when the dirty component stays mounted", async () => {
    const user = userEvent.setup();

    function Layout() {
      return (
        <DraftProvider>
          <DirtyForm dirty={true} />
          <nav>
            <Link to="/tab-b">Go Tab B</Link>
            <Link to="/other">Go Other</Link>
          </nav>
          <Outlet />
        </DraftProvider>
      );
    }

    const router = createMemoryRouter(
      [
        {
          element: <Layout />,
          children: [
            { path: "/tab-a", element: <div>Tab A</div> },
            { path: "/tab-b", element: <div>Tab B</div> },
            { path: "/other", element: <div>Other</div> },
          ],
        },
      ],
      { initialEntries: ["/tab-a"] },
    );

    try {
      render(<RouterProvider router={router} />);
      expect(screen.getByText("Tab A")).toBeInTheDocument();

      // First navigation blocks and proceeds.
      await user.click(screen.getByRole("link", { name: "Go Tab B" }));
      expect(await screen.findByText("放弃未保存的更改？")).toBeInTheDocument();
      await user.click(screen.getByRole("button", { name: "放弃并离开" }));
      expect(await screen.findByText("Tab B")).toBeInTheDocument();

      // DirtyForm stayed mounted across /tab-a -> /tab-b, so navigating to /other MUST still block!
      await user.click(screen.getByRole("link", { name: "Go Other" }));
      expect(await screen.findByText("放弃未保存的更改？")).toBeInTheDocument();
      await user.click(screen.getByRole("button", { name: "留在当前页" }));
      await waitFor(() => {
        expect(screen.queryByText("放弃未保存的更改？")).not.toBeInTheDocument();
      });
      expect(screen.getByText("Tab B")).toBeInTheDocument();
    } finally {
      router.dispose();
    }
  });

  it("auto-resets an unused allowNextNavigation latch so later navigations still block", async () => {
    const user = userEvent.setup();

    function Page() {
      const { allowNextNavigation } = useDraftNavigation();
      useRegisterDraft(true, { message: "配置未保存" });
      return (
        <div>
          <button type="button" onClick={() => allowNextNavigation()}>
            Arm Unused Bypass
          </button>
          <Link to="/next">Go Next</Link>
        </div>
      );
    }

    const router = createMemoryRouter(
      [
        {
          element: (
            <DraftProvider>
              <Outlet />
            </DraftProvider>
          ),
          children: [
            { path: "/start", element: <Page /> },
            { path: "/next", element: <div>Next Page</div> },
          ],
        },
      ],
      { initialEntries: ["/start"] },
    );

    try {
      render(<RouterProvider router={router} />);
      // Calling allowNextNavigation without an immediate navigation must expire in a microtask.
      await user.click(screen.getByRole("button", { name: "Arm Unused Bypass" }));
      await Promise.resolve();

      await user.click(screen.getByRole("link", { name: "Go Next" }));
      expect(await screen.findByText("放弃未保存的更改？")).toBeInTheDocument();
      expect(screen.queryByText("Next Page")).not.toBeInTheDocument();
    } finally {
      router.dispose();
    }
  });

  it("allows immediate logout/navigation without trapping the login page behind a discard modal", async () => {
    const user = userEvent.setup();

    function Shell() {
      const [authed, setAuthed] = useState(true);
      const navigate = useNavigate();

      function AuthenticatedContent() {
        const { allowNextNavigation } = useDraftNavigation();
        useRegisterDraft(true, { message: "编辑中" });
        return (
          <button
            type="button"
            onClick={() => {
              allowNextNavigation();
              setAuthed(false);
              void navigate("/login", { replace: true });
            }}
          >
            Sign Out
          </button>
        );
      }

      if (!authed) {
        return <div>Login Screen</div>;
      }

      return (
        <DraftProvider>
          <AuthenticatedContent />
          <Outlet />
        </DraftProvider>
      );
    }

    const router = createMemoryRouter(
      [
        {
          element: <Shell />,
          children: [
            { path: "/settings", element: <div>Settings</div> },
            { path: "/login", element: <div>Login Route</div> },
          ],
        },
      ],
      { initialEntries: ["/settings"] },
    );

    try {
      render(<RouterProvider router={router} />);
      await user.click(screen.getByRole("button", { name: "Sign Out" }));
      expect(await screen.findByText("Login Screen")).toBeInTheDocument();
      expect(screen.queryByText("放弃未保存的更改？")).not.toBeInTheDocument();
    } finally {
      router.dispose();
    }
  });
});
