// SPDX-License-Identifier: MIT
import { createRef } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { TableBody, TableCell, TableRow } from "@/components/ui/table";

it("keeps the native cell, caller overrides and ref through a row update", () => {
  const ref = createRef<HTMLTableCellElement>();
  const click = vi.fn();
  const table = (text: string) => (
    <table>
      <TableBody>
        <TableRow>
          <TableCell ref={ref} colSpan={3} data-slot="total" className="p-4" onClick={click}>
            {text}
          </TableCell>
        </TableRow>
      </TableBody>
    </table>
  );
  const { rerender, unmount } = render(table("合计"));
  const cell = screen.getByRole("cell");
  expect(ref.current).toBe(cell);
  expect(cell).toHaveAttribute("colspan", "3");
  expect(cell).toHaveAttribute("data-slot", "total");
  expect(cell).toHaveClass("p-4", "align-middle");
  expect(cell).not.toHaveClass("p-2");
  rerender(table("小计"));
  expect(screen.getByText("小计")).toBe(cell);
  fireEvent.click(cell);
  expect(click).toHaveBeenCalledTimes(1);
  unmount();
  expect(ref.current).toBeNull();
});
