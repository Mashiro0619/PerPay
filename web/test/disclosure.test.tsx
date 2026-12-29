import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { Disclosure } from "../src/components/disclosure";

it("defers closed details and preserves focus and input while the open content changes", async () => {
  const user = userEvent.setup();
  const content = vi.fn((label: string) => <input aria-label={label} />);
  const section = (label: string) => <Disclosure label="凭证">{() => content(label)}</Disclosure>;
  const { rerender } = render(section("旧值"));
  rerender(section("备注"));
  expect(content).not.toHaveBeenCalled();
  const toggle = screen.getByRole("button", { name: "凭证" });
  await user.click(toggle);
  const field = await screen.findByLabelText("备注");
  await user.type(field, "核对");
  rerender(section("新备注"));
  expect(screen.getByLabelText("新备注")).toHaveFocus();
  expect(field).toHaveValue("核对");
  await user.click(toggle);
  await waitFor(() => expect(field).not.toBeInTheDocument());
  expect(toggle).toHaveAttribute("aria-expanded", "false");
});
