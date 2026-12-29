// SPDX-License-Identifier: MIT
import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { DataTable } from "@/components/data-table";
import { compactDateTime } from "@/lib/format";

it("keeps relative dates in sync across both list layouts when unchanged rows cross Beijing midnight", () => {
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
    expect(screen.getAllByText("今天 23:30")).toHaveLength(2);
    clock.mockReturnValue(Date.parse("2026-12-31T16:00:00Z"));
    rerender(list(true));
    expect(screen.getAllByText("昨天 23:30")).toHaveLength(2);
    expect(screen.queryByText("今天 23:30")).toBeNull();
  } finally {
    clock.mockRestore();
  }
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
