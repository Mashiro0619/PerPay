import { startTransition, Suspense, useState } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { SelectionBar } from "../src/components/selection-bar";

it("Escape and the exit count belong to the visible selection during an interrupted update", async () => {
  const cleared: number[] = [];
  const pending = new Promise<never>(() => {});
  let attempted = false;
  let update!: (count: number) => void;
  function DelayedList({ count }: { count: number }) {
    if (count === 7) {
      attempted = true;
      throw pending;
    }
    return null;
  }
  function Harness() {
    const [count, setCount] = useState(3);
    update = setCount;
    return (
      <Suspense fallback={null}>
        <SelectionBar count={count} onClear={() => cleared.push(count)}>操作</SelectionBar>
        <DelayedList count={count} />
      </Suspense>
    );
  }

  render(<Harness />);
  await act(async () => startTransition(() => update(7)));
  expect(attempted).toBe(true);
  expect(screen.getByText("已选 3 项")).toBeVisible();
  fireEvent.keyDown(window, { key: "Escape" });
  act(() => update(0));
  expect(cleared).toEqual([3]);
  expect(screen.getByText("已选 3 项")).toBeInTheDocument();
});
