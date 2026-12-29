import { useState } from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { FacetedFilter, MultiFacetedFilter, type FacetOption } from "../src/components/faceted-filter";
import {
  apiSiteBodyScope,
  apiSiteQueryParam,
  parseMultiSiteParam,
  serializeMultiSiteParam,
} from "../src/lib/site-filter";

const OPTIONS: readonly FacetOption[] = [
  { value: "site_a", label: "示例网站 A" },
  { value: "site_b", label: "示例网站 B" },
  { value: "site_c", label: "示例网站 C" },
  { value: "site_d", label: "示例网站 D" },
  { value: "site_e", label: "示例网站 E" },
  { value: "site_f", label: "示例网站 F" },
];

describe("site-filter helpers", () => {
  it("parses, deduplicates, serializes, and canonicalizes single and multi-site params", () => {
    expect(parseMultiSiteParam(null)).toEqual([]);
    expect(parseMultiSiteParam("ALL")).toEqual([]);
    expect(parseMultiSiteParam("site_b, site_a, site_b, ALL, ")).toEqual(["site_b", "site_a"]);

    expect(serializeMultiSiteParam([])).toBeUndefined();
    expect(serializeMultiSiteParam(["site_b", "site_a", "site_b"])).toBe("site_b,site_a");

    expect(apiSiteQueryParam([])).toBeUndefined();
    expect(apiSiteQueryParam(["site_b", "site_a"])).toBe("site_a,site_b");

    expect(apiSiteBodyScope([])).toEqual({});
    expect(apiSiteBodyScope(["site_a"])).toEqual({ api_client_id: "site_a" });
    expect(apiSiteBodyScope(["site_c", "site_a", "site_c"])).toEqual({
      api_client_ids: ["site_a", "site_c"],
    });
  });
});

describe("FacetedFilter", () => {
  it("excludes the all option from search and closes when selecting the same value to clear", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const props = { label: "网站", value: "site_b", allValue: "ALL", onChange };
    const options = [{ value: "ALL", label: "全部网站" }, ...OPTIONS];
    const { rerender } = render(<FacetedFilter {...props} options={options} />);
    await user.click(screen.getByRole("button", { name: /示例网站 B/ }));
    expect(screen.getByRole("listbox")).toHaveAccessibleName("搜索结果");
    expect(screen.queryByPlaceholderText("搜索网站…")).not.toBeInTheDocument();
    expect(screen.queryByText("全部网站")).not.toBeInTheDocument();
    await user.click(screen.getByRole("option", { name: "示例网站 B" }));
    expect(onChange).toHaveBeenLastCalledWith("ALL");
    expect(screen.getByRole("button", { name: /示例网站 B/ })).toHaveAttribute("aria-expanded", "false");

    rerender(<FacetedFilter {...props} options={[...options, { value: "site_g", label: "示例网站 G" }]} />);
    await user.click(screen.getByRole("button", { name: /示例网站 B/ }));
    await user.type(await screen.findByPlaceholderText("搜索网站…"), "site_g{Enter}");
    expect(onChange).toHaveBeenLastCalledWith("site_g");
  });
});

describe("MultiFacetedFilter", () => {
  it("uses the latest values and handler for an unchanged option in an open popover", async () => {
    const user = userEvent.setup();
    const first = vi.fn();
    const second = vi.fn();
    const { rerender } = render(
      <MultiFacetedFilter label="网站" values={[]} options={OPTIONS} onChange={first} />,
    );
    await user.click(screen.getByRole("button", { name: /网站/ }));
    rerender(<MultiFacetedFilter label="网站" values={["hidden"]} options={OPTIONS} onChange={second} />);
    await user.click(screen.getByText("示例网站 B"));
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledExactlyOnceWith(["hidden", "site_b"]);
  });

  it("keeps the popover open during multi-selection in pill variant and clears cleanly", async () => {
    const user = userEvent.setup();
    const changes: string[][] = [];

    function Harness() {
      const [values, setValues] = useState<string[]>([]);
      return (
        <MultiFacetedFilter
          label="网站"
          values={values}
          options={OPTIONS}
          onChange={(next) => {
            changes.push(next);
            setValues(next);
          }}
        />
      );
    }

    render(<Harness />);
    await user.click(screen.getByRole("button", { name: /网站/ }));
    expect(screen.getByPlaceholderText("搜索网站…")).toBeInTheDocument();

    // Selecting first option keeps popover open for immediate second click
    await user.click(screen.getByText("示例网站 B"));
    expect(screen.getByText("已选 1 项")).toBeInTheDocument();

    await user.click(screen.getByText("示例网站 A"));
    expect(screen.getByText("已选 2 项")).toBeInTheDocument();
    expect(changes.at(-1)).toEqual(["site_b", "site_a"]);

    // Pill displays first selected site label plus +1 count badge and clear X button
    expect(screen.getByText("+1")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "清除网站筛选" }));
    expect(changes.at(-1)).toEqual([]);
  });

  it("supports searchable multi-selection and footer clear in field variant (audit popover)", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();

    function Harness() {
      const [values, setValues] = useState<string[]>(["site_a"]);
      return (
        <MultiFacetedFilter
          variant="field"
          label="关联网站"
          placeholder="全部网站"
          ariaLabel="按关联网站筛选"
          values={values}
          options={OPTIONS}
          onChange={(next) => {
            onChange(next);
            setValues(next);
          }}
        />
      );
    }

    render(<Harness />);
    const trigger = screen.getByRole("button", { name: "按关联网站筛选" });
    expect(trigger).toHaveTextContent("示例网站 A");

    await user.click(trigger);
    await user.click(screen.getByText("示例网站 C"));
    expect(trigger).toHaveTextContent("示例网站 A");
    expect(trigger).toHaveTextContent("+1");
    expect(onChange).toHaveBeenLastCalledWith(["site_a", "site_c"]);

    await user.click(screen.getByRole("button", { name: "清空" }));
    expect(trigger).toHaveTextContent("全部网站");
    expect(onChange).toHaveBeenLastCalledWith([]);
  });
});
