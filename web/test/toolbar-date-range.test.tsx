import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";

import { ToolbarDateRange } from "../src/components/toolbar-date-range";

it("keeps focus on the chosen date and cancels the draft with Escape", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-10-15T06:00:00Z"));
  try {
    const user = userEvent.setup();
    const change = vi.fn();
    render(<ToolbarDateRange from="2026-10-01" to="2026-10-05" onChange={change} />);
    const trigger = screen.getByRole("button", { name: "2026-10-01 至 2026-10-05" });
    await user.click(trigger);
    const day = document.querySelector<HTMLButtonElement>('td[data-day="2026-10-12"] button');
    expect(day).toBeEnabled();
    await user.click(day!);
    expect(day).toHaveFocus();
    expect(day).toHaveAttribute("data-range-end", "true");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(trigger).toHaveFocus());
    expect(change).not.toHaveBeenCalled();
    expect(trigger).toHaveTextContent("2026-10-01 至 2026-10-05");
  } finally {
    vi.useRealTimers();
  }
});
