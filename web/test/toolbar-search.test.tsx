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

it("can clear a submitted query before the router renders it", () => {
  const change = vi.fn();
  render(<ToolbarSearch value="" onChange={change} />);
  const input = screen.getByLabelText("搜索");
  fireEvent.change(input, { target: { value: "第一次提交" } });
  fireEvent.keyDown(input, { key: "Enter" });
  fireEvent.keyDown(input, { key: "Escape" });
  act(() => { vi.advanceTimersByTime(500); });
  expect(input).toHaveValue("");
  expect(change.mock.calls).toEqual([["第一次提交"], [""]]);
});

it("keeps a newer draft and its debounce when a submitted query reaches the URL", () => {
  const change = vi.fn();
  const view = render(<ToolbarSearch value="" onChange={change} />);
  const input = screen.getByLabelText("搜索");
  fireEvent.change(input, { target: { value: "第一次提交" } });
  fireEvent.keyDown(input, { key: "Enter" });
  fireEvent.change(input, { target: { value: "第二次输入" } });
  view.rerender(<ToolbarSearch value="第一次提交" onChange={change} />);
  expect(input).toHaveValue("第二次输入");
  act(() => { vi.advanceTimersByTime(260); });
  expect(change.mock.calls).toEqual([["第一次提交"], ["第二次输入"]]);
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

function renderOrders() {
  function Orders() {
    const { pathname, search } = useLocation();
    const { searchParams, searchRef, patchParams } = useListSearchParams();
    const applyFilter = () => {
      searchRef.current?.flush();
      patchParams({ tab: "confirmed" });
    };
    return (
      <>
        <ToolbarSearch searchRef={searchRef} value={searchParams.get("q") ?? ""} onChange={(q) => patchParams({ q })} />
        <button onClick={applyFilter}>筛选</button>
        <Link to="?tab=confirmed">已确认</Link>
        <Link to="/sites/shop/orders">切换网站</Link>
        <output>{pathname}{search}</output>
      </>
    );
  }

  render(<MemoryRouter initialEntries={["/orders"]}><Orders /></MemoryRouter>);
  return screen.getByLabelText("搜索");
}

it("keeps a draft across filter changes but never submits it in another site", () => {
  const input = renderOrders();
  fireEvent.change(input, { target: { value: "旧站草稿" } });
  fireEvent.click(screen.getByText("已确认"));
  expect(input).toHaveValue("旧站草稿");
  fireEvent.click(screen.getByText("切换网站"));
  act(() => { vi.advanceTimersByTime(500); });
  expect(input).toHaveValue("");
  expect(screen.getByRole("status")).toHaveTextContent(/^\/sites\/shop\/orders$/);
});

it("combines a search with a same-frame filter and ignores actions left behind during navigation", () => {
  const input = renderOrders();
  fireEvent.change(input, { target: { value: "ALL" } });
  fireEvent.click(screen.getByRole("button", { name: "筛选" }));
  expect(screen.getByRole("status")).toHaveTextContent("/orders?q=ALL&tab=confirmed");

  const original = window.location.href;
  const state = window.history.state;
  try {
    fireEvent.change(input, { target: { value: "old" } });
    window.history.replaceState(null, "", "/sites/new/orders");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(screen.getByRole("status")).toHaveTextContent("/orders?q=ALL&tab=confirmed");
  } finally {
    window.history.replaceState(state, "", original);
  }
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
