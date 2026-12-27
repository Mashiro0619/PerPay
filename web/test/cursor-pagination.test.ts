import { act, renderHook } from "@testing-library/react";
import { expect, it } from "vitest";
import { useCursorPagination, usePagedList } from "../src/hooks/use-cursor-pagination";

it("retains a page within the same list and forgets it when the filter changes", () => {
  const { result, rerender } = renderHook(useCursorPagination, { initialProps: "all" });
  act(() => result.current.goNext("page-two"));
  act(() => result.current.goNext("page-three"));
  rerender("all");
  expect(result.current).toMatchObject({ cursor: "page-three", pageIndex: 3, hasPrev: true });
  act(() => result.current.goPrev());
  expect(result.current.cursor).toBe("page-two");

  rerender("recommended");
  expect(result.current).toMatchObject({ cursor: undefined, pageIndex: 1, hasPrev: false });
  rerender("all");
  expect(result.current).toMatchObject({ cursor: undefined, pageIndex: 1, hasPrev: false });
  act(() => result.current.goNext("fresh"));
  act(() => result.current.goPrev());
  expect(result.current.cursor).toBeUndefined();
});

it("ignores navigation from a previous filter after paging the next list", () => {
  const { result, rerender } = renderHook(useCursorPagination, { initialProps: "before" });
  act(() => result.current.goNext("old"));
  const previous = result.current;
  rerender("after");
  act(() => result.current.goNext("current"));
  act(() => previous.goPrev());
  expect(result.current.cursor).toBe("current");
  act(() => previous.goNext("obsolete"));
  expect(result.current.cursor).toBe("current");
});

it("uses the same filters for the request and the site-specific cache key", () => {
  const { result, rerender } = renderHook(
    ({ site, query, account }) => usePagedList(["orders", site], { q: query, account }),
    { initialProps: { site: "one", query: "a|b", account: "c" } },
  );
  act(() => result.current.goNext("two"));
  expect(result.current.params).toEqual({ q: "a|b", account: "c", cursor: "two" });
  expect(result.current.queryKey).toEqual(["orders", "one", { q: "a|b", account: "c" }, "two"]);
  rerender({ site: "one", query: "a", account: "b|c" });
  expect(result.current.params).toEqual({ q: "a", account: "b|c" });
  act(() => result.current.goNext("third"));
  rerender({ site: "other", query: "a", account: "b|c" });
  expect(result.current.cursor).toBeUndefined();
});
