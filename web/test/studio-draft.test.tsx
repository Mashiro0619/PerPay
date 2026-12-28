import { useState } from "react";
import { createMemoryRouter, Outlet, RouterProvider } from "react-router";
import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, onTestFinished, vi } from "vitest";
import { DraftProvider } from "../src/context/drafts";
import type { CheckoutStudioProps } from "../src/features/checkout-studio/checkout-studio";
import { normalizeSiteDisplay } from "../src/features/checkout-studio/normalize-display";
import { StudioWorkspace } from "../src/features/checkout-studio/studio-workspace";

vi.mock("../src/features/checkout-studio/checkout-studio", () => ({
  CheckoutStudio: ({ value, onChange, onBack }: CheckoutStudioProps) => (
    <>
      <input
        aria-label="品牌名"
        value={value.checkout_name ?? ""}
        onChange={(e) => onChange(normalizeSiteDisplay({ ...value, checkout_name: e.target.value }))}
      />
      <button type="button" onClick={onBack}>返回</button>
    </>
  ),
}));

function editStudio() {
  const user = userEvent.setup();
  const save = vi.fn<() => Promise<boolean>>();
  const reset = vi.fn();
  const original = normalizeSiteDisplay({
    checkout_name: "原名称", checkout_help_url: "https://example.com/help", checkout_show_product_name: true,
  });

  function Editor() {
    const [display, setDisplay] = useState(original);
    return (
      <StudioWorkspace
        title="新网站默认外观"
        backTo="/settings"
        value={display}
        dirty={display.checkout_name !== original.checkout_name}
        otherDirty={false}
        withinSettings={(path) => path === "/settings"}
        onChange={setDisplay}
        onReset={reset}
        onSave={save}
      />
    );
  }

  const router = createMemoryRouter([{
    element: <DraftProvider><Outlet /></DraftProvider>,
    children: [
      { path: "/settings", element: <div>原设置页</div> },
      { path: "/settings/checkout", element: <Editor /> },
    ],
  }], { initialEntries: ["/settings", "/settings/checkout"] });
  onTestFinished(() => router.dispose());
  render(<RouterProvider router={router} />);
  fireEvent.change(screen.getByLabelText("品牌名"), { target: { value: "新名称" } });
  const click = async (name: string) => user.click(await screen.findByRole("button", { name }));
  return { click, save, reset };
}

it("keeps studio edits on cancel and discards only on explicit confirmation", async () => {
  const { click, save, reset } = editStudio();
  await click("返回");
  await click("继续编辑");
  expect(await screen.findByRole("textbox", { name: "品牌名" })).toHaveValue("新名称");
  expect(reset).not.toHaveBeenCalled();
  await click("返回");
  await click("放弃并退出");
  expect(await screen.findByText("原设置页")).toBeVisible();
  expect(reset).toHaveBeenCalledTimes(1);
  expect(save).not.toHaveBeenCalled();
});

it("retains a failed save and resumes navigation only after a successful retry", async () => {
  const { click, save, reset } = editStudio();
  save.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  await click("返回");
  await click("保存并退出");
  expect(await screen.findByRole("textbox", { name: "品牌名" })).toHaveValue("新名称");
  await click("返回");
  await click("保存并退出");
  expect(await screen.findByText("原设置页")).toBeVisible();
  expect(save).toHaveBeenCalledTimes(2);
  expect(reset).not.toHaveBeenCalled();
});

it("resumes the blocked navigation only once when save and exit fires twice", async () => {
  const { click, save, reset } = editStudio();
  const saved = Promise.withResolvers<boolean>();
  save.mockReturnValue(saved.promise);
  await click("返回");
  const exit = await screen.findByRole("button", { name: "保存并退出" });
  act(() => {
    exit.click();
    exit.click();
  });
  expect(save).toHaveBeenCalledOnce();
  expect(exit).toBeDisabled();
  await act(async () => saved.resolve(true));
  expect(await screen.findByText("原设置页")).toBeVisible();
  expect(reset).not.toHaveBeenCalled();
});
