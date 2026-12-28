import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { CopyText } from "../src/components/copy-text";
import { CodeBlockCopyButton } from "../src/components/ui/code-block";
import { JsonDialog } from "../src/components/json-dialog";
import { SecretDialog } from "../src/components/secret-dialog";

it("copies the underlying secret while masked and ignores a late success after the value changes", async () => {
  const user = userEvent.setup();
  const pending = Promise.withResolvers<void>();
  const write = vi.spyOn(navigator.clipboard, "writeText").mockReturnValueOnce(pending.promise);
  const dialog = (secret: string) => (
    <SecretDialog title="凭证" open onOpenChange={() => {}} secret={secret} />
  );
  const { rerender } = render(dialog("first-demo-key"));
  await user.click(await screen.findByRole("button", { name: "遮挡内容" }));
  expect(document.body).not.toHaveTextContent("first-demo-key");
  await user.click(screen.getByRole("button", { name: "复制" }));
  expect(write).toHaveBeenCalledWith("first-demo-key");
  rerender(dialog("second-demo-key"));
  await act(async () => pending.resolve());
  expect(screen.getByRole("button", { name: "复制" })).toBeVisible();
  expect(screen.queryByText("已复制")).toBeNull();
  expect(document.body).not.toHaveTextContent("second-demo-key");
});

it("only serializes a JSON preview once mounted and preserves the original copy text", async () => {
  const user = userEvent.setup();
  const value = { toJSON: vi.fn(() => ({ message: 'a"b', amount: 0, flag: false })) };
  const props = { value, title: "回执", onOpenChange: () => {} };
  const { rerender } = render(<JsonDialog {...props} open={false} />);
  expect(value.toJSON).not.toHaveBeenCalled();
  rerender(<JsonDialog {...props} open />);
  await user.click(await screen.findByRole("button", { name: "复制" }));
  const expected = JSON.stringify(value, null, 2);
  expect(document.querySelector("pre")?.textContent).toBe(expected);
  expect(await navigator.clipboard.readText()).toBe(expected);
});

it("only reports the latest copy across inline text and code blocks, including a failed retry", async () => {
  const user = userEvent.setup();
  const delayed = Promise.withResolvers<void>();
  const write = vi.spyOn(navigator.clipboard, "writeText")
    .mockReturnValueOnce(delayed.promise)
    .mockResolvedValueOnce()
    .mockResolvedValueOnce()
    .mockRejectedValueOnce(new Error("permission denied"));
  render(
    <>
      <CopyText value="first" label="复制标识" subtle />
      <CodeBlockCopyButton value="second" label="复制配置" />
    </>,
  );
  const inline = screen.getByRole("button", { name: "复制标识 first" });
  const block = screen.getByRole("button", { name: "复制配置" });
  await user.click(inline);
  await user.click(block);
  await act(async () => delayed.resolve());
  expect(block).toHaveAttribute("data-copy-state", "success");
  expect(inline).not.toHaveAttribute("data-copy-feedback");
  await user.click(inline);
  expect(block).toHaveAttribute("data-copy-state", "idle");
  expect(inline).toHaveAttribute("data-copy-feedback");
  await user.click(inline);
  expect(inline).not.toHaveAttribute("data-copy-feedback");
  expect(write.mock.calls.map(([text]) => text)).toEqual(["first", "second", "first", "first"]);
  write.mockRestore();
});
