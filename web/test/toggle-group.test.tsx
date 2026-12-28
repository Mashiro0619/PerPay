import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it } from "vitest";

import { ToggleGroup, ToggleGroupItem } from "../src/components/ui/toggle-group";

it.each(["horizontal", "vertical"] as const)("uses %s arrow keys to move focus past disabled options", async (orientation) => {
  const user = userEvent.setup();
  render(
    <ToggleGroup orientation={orientation} defaultValue={["a"]}>
      <ToggleGroupItem value="a">A</ToggleGroupItem>
      <ToggleGroupItem value="b" disabled>B</ToggleGroupItem>
      <ToggleGroupItem value="c">C</ToggleGroupItem>
    </ToggleGroup>,
  );
  expect(screen.getByRole("group")).toHaveAttribute("data-orientation", orientation);
  await user.tab();
  expect(screen.getByText("A")).toHaveFocus();
  await user.keyboard(orientation === "vertical" ? "{ArrowDown}" : "{ArrowRight}");
  await waitFor(() => expect(screen.getByText("C")).toHaveFocus());
  expect(screen.getByText("A")).toHaveAttribute("aria-pressed", "true");
});
