import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import {
  SwipeActionButton,
  SwipeActionRow,
  SwipeRowGroup,
} from "@/components/admin/swipe-action-row";

describe("SwipeActionRow", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("renders real focusable buttons hidden from tab order until snapped open", () => {
    const onRetry = vi.fn();
    let observerCallback: IntersectionObserverCallback | null = null;
    class MockIntersectionObserver implements IntersectionObserver {
      readonly root = null;
      readonly rootMargin = "";
      readonly scrollMargin = "";
      readonly thresholds = [0, 0.75, 1];
      constructor(cb: IntersectionObserverCallback) {
        observerCallback = cb;
      }
      observe() {}
      unobserve() {}
      disconnect() {}
      takeRecords(): IntersectionObserverEntry[] {
        return [];
      }
    }
    vi.stubGlobal("IntersectionObserver", MockIntersectionObserver);

    const { container } = render(
      <SwipeRowGroup>
        <SwipeActionRow
          actions={
            <SwipeActionButton tone="primary" onClick={onRetry}>
              重试
            </SwipeActionButton>
          }
        >
          <div>回调记录 #1</div>
        </SwipeActionRow>
      </SwipeRowGroup>,
    );

    const row = container.querySelector("[data-swipe-row]") as HTMLElement;
    const panel = container.querySelector("[data-swipe-panel]") as HTMLElement;
    const btn = screen.getByRole("button", { name: "重试", hidden: true });

    expect(row).toHaveAttribute("data-swipe-open", "false");
    expect(panel).toHaveAttribute("aria-hidden", "true");
    expect(btn).toHaveAttribute("tabindex", "-1");

    act(() => {
      observerCallback?.(
        [{ target: panel, intersectionRatio: 1 } as unknown as IntersectionObserverEntry],
        {} as IntersectionObserver,
      );
    });

    expect(row).toHaveAttribute("data-swipe-open", "true");
    expect(panel).toHaveAttribute("aria-hidden", "false");
    expect(btn).toHaveAttribute("tabindex", "0");

    fireEvent.click(btn);
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(row).toHaveAttribute("data-swipe-open", "false");
  });

  it("removes swipe container and action panel when disabled (e.g. batch mode)", () => {
    const { container } = render(
      <SwipeActionRow
        disabled
        actions={<SwipeActionButton onClick={() => {}}>忽略</SwipeActionButton>}
      >
        <div>待办事项 #2</div>
      </SwipeActionRow>,
    );

    expect(container.querySelector("[data-swipe-row]")).toBeNull();
    expect(container.querySelector("[data-swipe-panel]")).toBeNull();
    expect(screen.getByText("待办事项 #2")).toBeVisible();
  });
});
