// SPDX-License-Identifier: MIT
import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { DataTable } from "@/components/data-table";
import { compactDateTime } from "@/lib/format";
import { mobileMedia } from "./mobile-media";

it("keeps relative dates in sync across both list layouts when unchanged rows cross Beijing midnight", () => {
  const viewport = mobileMedia(1024);
  const clock = vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-12-31T15:59:59Z"));
  const rows = [{ id: "one", time: "2026-12-31T15:30:00Z" }];
  const cell = (row: typeof rows[number]) => compactDateTime(row.time);
  const columns = [{ id: "time", header: "入账时间", cell }];
  const list = (fetching: boolean) => (
    <DataTable
      tableLabel="流水"
      rows={rows}
      columns={columns}
      getRowId={row => row.id}
      renderMobileCard={cell}
      fetching={fetching}
    />
  );
  try {
    const { rerender } = render(list(false));
    const table = screen.getByRole("table");
    expect(screen.getByText("今天 23:30")).toBeInTheDocument();
    viewport.resize(1023);
    expect(screen.getAllByText("今天 23:30")).toHaveLength(2);
    clock.mockReturnValue(Date.parse("2026-12-31T16:00:00Z"));
    rerender(list(true));
    expect(screen.getAllByText("昨天 23:30")).toHaveLength(2);
    expect(screen.queryByText("今天 23:30")).toBeNull();
    viewport.resize(1024);
    expect(screen.getByRole("table")).toBe(table);
  } finally {
    clock.mockRestore();
  }
});

it("does not build desktop cells before the table is shown or discard an expanded card on resize", () => {
  const viewport = mobileMedia(390);
  const cell = vi.fn((name: string) => name);
  render(
    <DataTable
      tableLabel="文件"
      rows={["备份"]}
      getRowId={(name) => name}
      columns={[{ id: "name", header: "文件名", cell }]}
      renderMobileCard={(name) => <details><summary>文件信息</summary>{name}</details>}
    />,
  );
  expect(cell).not.toHaveBeenCalled();
  const summary = screen.getByText("文件信息");
  fireEvent.click(summary);
  expect(summary.parentElement).toHaveAttribute("open");
  viewport.resize(1024);
  expect(screen.getByRole("cell", { name: "备份" })).toBeInTheDocument();
  viewport.resize(390);
  expect(screen.getByText("文件信息")).toBe(summary);
  expect(summary.parentElement).toHaveAttribute("open");
});

it("switches from cards at the table breakpoint without matchMedia", () => {
  const viewport = mobileMedia(1023);
  vi.stubGlobal("matchMedia", undefined);
  render(
    <DataTable
      tableLabel="网站"
      rows={["商店"]}
      getRowId={name => name}
      columns={[{ id: "name", header: "名称", cell: name => name }]}
      renderMobileCard={name => <span>{name}</span>}
    />,
  );
  expect(screen.queryByRole("table")).toBeNull();
  viewport.resize(1024);
  expect(screen.getByRole("cell", { name: "商店" })).toBeInTheDocument();
});

it("uses the browser default font for the first table layout without matchMedia", () => {
  const viewport = mobileMedia(1280);
  vi.stubGlobal("matchMedia", undefined);
  const { container } = render(<span id="admin-rem" />);
  vi.spyOn(container.firstElementChild!, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 24, 16));
  render(
    <DataTable
      tableLabel="流水"
      rows={["收入"]}
      getRowId={row => row}
      columns={[{ id: "name", header: "方向", cell: row => row }]}
      renderMobileCard={row => <span>{row}</span>}
    />,
  );
  expect(screen.queryByRole("table")).toBeNull();
  expect(screen.getByText("收入")).toBeInTheDocument();
  viewport.resize(1536);
  expect(screen.getByRole("cell", { name: "收入" })).toBeInTheDocument();
});

it("uses Shift from the checkbox activation even after a cancelled pointer gesture", () => {
  const rows = ["a", "b", "c", "d"];
  const change = vi.fn();
  const view = render(
    <DataTable
      tableLabel="选择通知"
      rows={rows}
      columns={[{ id: "value", header: "通知", cell: (row) => row }]}
      getRowId={(row) => row}
      selectedIds={new Set(["a"])}
      isRowSelectable={(row) => row !== "c"}
      rowSelectionLabel={(row) => row}
      onSelectionChange={change}
    />,
  );
  const box = (name: string) => screen.getByRole("checkbox", { name });
  fireEvent.click(box("a"));
  fireEvent.pointerDown(box("b"), { shiftKey: true });
  fireEvent.pointerCancel(box("b"));
  fireEvent.click(box("d"));
  expect(change).toHaveBeenLastCalledWith(new Set(["a", "d"]));
  fireEvent.click(box("a"), { shiftKey: true });
  expect(change).toHaveBeenLastCalledWith(new Set());
  fireEvent.click(box("d"), { shiftKey: true });
  expect(change).toHaveBeenLastCalledWith(new Set(["a", "b", "d"]));
  view.unmount();
});
