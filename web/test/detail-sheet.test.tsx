import { startTransition, Suspense, useLayoutEffect, useState } from "react";
import { act, render, renderHook, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { expect, it } from "vitest";
import { DetailSheet } from "../src/components/detail-sheet";
import { TooltipProvider } from "../src/components/ui/tooltip";
import { useWindowShortcut } from "../src/hooks/use-window-shortcut";

it("only passes named keys outside composition to active window shortcuts", () => {
  const keys: string[] = [];
  const { unmount } = renderHook(() => useWindowShortcut(true, event => keys.push(event.key)));
  window.dispatchEvent(new Event("keydown"));
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "j", isComposing: true }));
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "k" }));
  unmount();
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "j" }));
  expect(keys).toEqual(["k"]);
});

it("keeps the committed record during exit when another record suspended", async () => {
  const pending = new Promise<never>(() => {});
  const shown: string[] = [];
  let blocked = true;
  let attempted = false;
  let show!: (state: { id: string; open: boolean }) => void;

  function RecordBody({ id }: { id: string }) {
    useLayoutEffect(() => { shown.push(id); }, [id]);
    if (id === "B" && blocked) {
      attempted = true;
      throw pending;
    }
    return <span>记录 {id}</span>;
  }
  function Harness() {
    const [state, setState] = useState({ id: "A", open: true });
    show = setState;
    return (
      <Suspense fallback="加载中">
        <DetailSheet open={state.open} title={state.id} onOpenChange={() => {}}>
          <RecordBody id={state.id} />
        </DetailSheet>
      </Suspense>
    );
  }

  render(<MemoryRouter><TooltipProvider><Harness /></TooltipProvider></MemoryRouter>);
  await screen.findByText("记录 A");
  await act(async () => startTransition(() => show({ id: "B", open: true })));
  expect(attempted).toBe(true);
  expect(screen.getByText("记录 A")).toBeVisible();
  blocked = false;
  await act(async () => show({ id: "A", open: false }));
  expect(shown).not.toContain("B");
});
