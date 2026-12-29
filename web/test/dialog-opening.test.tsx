import { useState } from "react";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it } from "vitest";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "../src/components/ui/dialog";

function Preview() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button onClick={() => setOpen(true)}>预览</button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogTitle>收款码预览</DialogTitle>
          <DialogDescription>请核对收款账号</DialogDescription>
          <button onClick={() => setOpen(false)}>返回</button>
        </DialogContent>
      </Dialog>
    </>
  );
}

it("returns focus after Escape on the first opening and after a second opening", async () => {
  const user = userEvent.setup();
  render(<Preview />);
  const opener = screen.getByRole("button", { name: "预览" });
  for (const escape of [true, false]) {
    await user.click(opener);
    const dialog = await screen.findByRole("dialog", { name: "收款码预览" });
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
    if (escape) await user.keyboard("{Escape}");
    else await user.click(screen.getByRole("button", { name: "返回" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(opener).toHaveFocus());
  }
});
