import { createRef } from "react";
import { Link, MemoryRouter, useLocation } from "react-router";
import { useListSearchParams } from "../src/hooks/use-list-search-params";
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

it("keeps a draft across filter changes but never submits it in another site", () => {
  function Orders() {
    const { pathname, search } = useLocation();
    const { searchParams, searchRef, patchParams } = useListSearchParams();
    return (
      <>
        <ToolbarSearch searchRef={searchRef} value={searchParams.get("q") ?? ""} onChange={(q) => patchParams({ q })} />
        <Link to="?tab=confirmed">已确认</Link>
        <Link to="/sites/shop/orders">切换网站</Link>
        <output>{pathname}{search}</output>
      </>
    );
  }

  render(<MemoryRouter initialEntries={["/orders"]}><Orders /></MemoryRouter>);
  const input = screen.getByLabelText("搜索");
  fireEvent.change(input, { target: { value: "旧站草稿" } });
  fireEvent.click(screen.getByText("已确认"));
  expect(input).toHaveValue("旧站草稿");
  fireEvent.click(screen.getByText("切换网站"));
  act(() => { vi.advanceTimersByTime(500); });
  expect(input).toHaveValue("");
  expect(screen.getByRole("status")).toHaveTextContent(/^\/sites\/shop\/orders$/);
});

it("does not publish an old search after history changes but before the new view commits", () => {
  const change = vi.fn();
  const original = window.location.href;
  const state = window.history.state;
  render(<ToolbarSearch value="" onChange={change} />);
  fireEvent.change(screen.getByLabelText("搜索"), { target: { value: "旧站草稿" } });
  try {
    window.history.replaceState(null, "", "/sites/shop/orders");
    act(() => { vi.advanceTimersByTime(260); });
    expect(change).not.toHaveBeenCalled();
  } finally {
    window.history.replaceState(state, "", original);
  }
});
