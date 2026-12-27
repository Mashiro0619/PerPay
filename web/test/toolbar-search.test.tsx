import { createRef } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ToolbarSearch, type ToolbarSearchHandle } from "../src/components/page-toolbar";

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

it.each(["Escape", "button"])("clears once with %s even while the old query is still active", (method) => {
  const change = vi.fn();
  render(<ToolbarSearch value="旧值" onChange={change} />);
  const input = screen.getByLabelText("搜索");
  fireEvent.change(input, { target: { value: "草稿" } });
  if (method === "Escape") fireEvent.keyDown(input, { key: "Escape" });
  else fireEvent.click(screen.getByRole("button", { name: "清空搜索" }));
  expect(input).toHaveValue("");
  expect(change).toHaveBeenCalledWith("");
  act(() => { vi.advanceTimersByTime(500); });
  expect(change).toHaveBeenCalledOnce();
});

it("cancels obsolete searches and flushes the current draft through the latest callback", () => {
  const ref = createRef<ToolbarSearchHandle>();
  const previous = vi.fn();
  const current = vi.fn();
  const view = render(<ToolbarSearch value="" onChange={previous} searchRef={ref} />);
  const input = screen.getByLabelText("搜索");
  fireEvent.change(input, { target: { value: "过期" } });
  view.rerender(<ToolbarSearch value="新值" onChange={current} searchRef={ref} />);
  expect(input).toHaveValue("新值");
  fireEvent.change(input, { target: { value: "未提交" } });
  act(() => ref.current!.cancel());
  expect(input).toHaveValue("新值");
  fireEvent.change(input, { target: { value: "导出" } });
  act(() => { vi.advanceTimersByTime(259); });
  expect(current).not.toHaveBeenCalled();
  act(() => ref.current!.flush());
  expect(current).toHaveBeenCalledWith("导出");
  act(() => { vi.advanceTimersByTime(500); });
  expect(current).toHaveBeenCalledOnce();
  expect(previous).not.toHaveBeenCalled();
});
