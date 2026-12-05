import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { TableSearchBar } from "@/components/admin/search-bar";
import { AmountRangePopover, FacetedFilter } from "@/components/admin/faceted-filter";
import { DateRangeFilter } from "@/components/admin/date-range-filter";
import { MobileFilterSheet } from "@/components/admin/mobile-filter-sheet";
import { mobileMedia } from "./mobile-media";

describe("TableSearchBar", () => {
  it("shows dirty enter button, reverts on first Escape, and clears on second Escape", () => {
    const onSubmit = vi.fn();
    const onClear = vi.fn();
    function Harness() {
      const [val, setVal] = useState("abc");
      return (
        <TableSearchBar
          value={val}
          committedValue="abc"
          placeholder="搜索订单…"
          onChange={setVal}
          onSubmit={onSubmit}
          onClear={() => {
            setVal("");
            onClear();
          }}
        />
      );
    }

    render(<Harness />);
    const input = screen.getByPlaceholderText("搜索订单…");
    expect(screen.queryByRole("button", { name: "执行搜索" })).not.toBeInTheDocument();

    fireEvent.change(input, { target: { value: "abcd" } });
    const submitBtn = screen.getByRole("button", { name: "执行搜索" });
    expect(submitBtn).toBeInTheDocument();

    fireEvent.keyDown(input, { key: "Escape" });
    expect(input).toHaveValue("abc");
    expect(onClear).not.toHaveBeenCalled();

    fireEvent.keyDown(input, { key: "Escape" });
    expect(onClear).toHaveBeenCalledTimes(1);

    fireEvent.change(input, { target: { value: "ORDER_9" } });
    fireEvent.submit(input.closest("form")!);
    expect(onSubmit).toHaveBeenCalledWith("ORDER_9");
  });
});

describe("connected filter pills", () => {
  it("provides one-click connected clear buttons for active FacetedFilter, DateRangeFilter, and AmountRangePopover", () => {
    const onFacet = vi.fn();
    const onDate = vi.fn();
    const onAmount = vi.fn();

    render(
      <div>
        <FacetedFilter
          title="收银台"
          value="OPEN"
          options={[
            { value: "", label: "全部" },
            { value: "OPEN", label: "有效期内" },
          ]}
          onChange={onFacet}
        />
        <DateRangeFilter
          label="创建日期"
          from="2026-12-01"
          to="2026-12-04"
          onChange={onDate}
        />
        <AmountRangePopover
          minCents="100"
          maxCents="5000"
          onApply={onAmount}
        />
      </div>,
    );

    fireEvent.click(screen.getByRole("button", { name: "清除收银台筛选" }));
    expect(onFacet).toHaveBeenCalledWith("");

    fireEvent.click(screen.getByRole("button", { name: "清除创建日期筛选" }));
    expect(onDate).toHaveBeenCalledWith({ from: null, to: null });

    fireEvent.click(screen.getByRole("button", { name: "清除金额筛选" }));
    expect(onAmount).toHaveBeenCalledWith({
      min_amount_cents: null,
      max_amount_cents: null,
    });
  });

  it("validates invalid and inverted AmountRangePopover values", () => {
    const onApply = vi.fn();
    render(<AmountRangePopover minCents={null} maxCents={null} onApply={onApply} />);

    fireEvent.click(screen.getByRole("button", { name: "金额区间" }));
    fireEvent.change(screen.getByPlaceholderText("最低"), { target: { value: "100" } });
    fireEvent.change(screen.getByPlaceholderText("最高"), { target: { value: "50" } });
    fireEvent.click(screen.getByRole("button", { name: "确定" }));
    expect(screen.getByText("最低金额不能大于最高金额")).toBeInTheDocument();
    expect(onApply).not.toHaveBeenCalled();

    fireEvent.change(screen.getByPlaceholderText("最低"), { target: { value: "12.5" } });
    fireEvent.click(screen.getByRole("button", { name: "确定" }));
    expect(onApply).toHaveBeenCalledWith({
      min_amount_cents: "1250",
      max_amount_cents: "5000",
    });
  });
});

describe("MobileFilterSheet", () => {
  it("renders inline children on desktop and collapses into a trigger sheet on mobile", () => {
    const media = mobileMedia(1280);
    const { rerender } = render(
      <MobileFilterSheet activeCount={2} onReset={vi.fn()}>
        <span>日期控件</span>
      </MobileFilterSheet>,
    );
    expect(screen.getByText("日期控件")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /筛选条件/ })).not.toBeInTheDocument();

    media.resize(390);
    rerender(
      <MobileFilterSheet activeCount={2} onReset={vi.fn()}>
        <span>日期控件</span>
      </MobileFilterSheet>,
    );
    const trigger = screen.getByRole("button", { name: "筛选条件（已选 2 项）" });
    expect(trigger).toBeInTheDocument();
    expect(screen.queryByText("日期控件")).not.toBeInTheDocument();

    fireEvent.click(trigger);
    expect(screen.getByText("日期控件")).toBeInTheDocument();
  });
});
