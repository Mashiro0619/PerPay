// SPDX-License-Identifier: MIT
import { useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import type { SitePolicy } from "@/api/client";
import { OrderPolicyCard } from "@/features/sites/site-policy-fields";

const initial: SitePolicy["orders"] = {
  order_ttl_seconds: 900,
  amount_reuse_cooldown_seconds: 300,
  pending_order_limit: 12,
  amount_offset_maximum_cents: 2,
  allow_zero_amount_offset: false,
};

function renderPolicy(disabled = false) {
  const saved = vi.fn();
  function Controlled() {
    const [value, setValue] = useState(initial);
    return <OrderPolicyCard disabled={disabled} value={value} onChange={(next) => {
      setValue(next);
      saved(next);
    }} />;
  }
  render(<Controlled />);
  return saved;
}

it("previews available prices in allocation order and preserves unrelated settings", async () => {
  const user = userEvent.setup();
  const saved = renderPolicy();
  expect(screen.getByText("¥80.01、¥80.02")).toBeVisible();
  expect(screen.getByText("每笔新订单都调价。")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "减价" }));
  expect(screen.getByText("¥79.99、¥79.98")).toBeVisible();
  expect(saved).toHaveBeenLastCalledWith({ ...initial, amount_offset_mode: "DECREASE" });
  await user.click(screen.getByRole("button", { name: "双向" }));
  expect(screen.getByText("¥80.01、¥79.99、¥80.02、¥79.98")).toBeVisible();
  expect(saved).toHaveBeenLastCalledWith({ ...initial, amount_offset_mode: "BIDIRECTIONAL" });
  await user.click(screen.getByRole("switch", { name: "优先按原价收款" }));
  expect(screen.getByText("原价被占用或仍在冷却时才调价。")).toBeVisible();
  const max = screen.getByLabelText("调价上限（分）");
  await user.clear(max);
  await user.type(max, "0");
  expect(screen.getByText("¥80.00")).toBeVisible();
  expect(screen.getByText(/只收原价/)).toBeVisible();
  expect(screen.queryByText(/¥79.99/)).toBeNull();
  await user.click(screen.getByRole("switch", { name: "优先按原价收款" }));
  expect(max).toHaveValue(1);
  expect(screen.getByText("¥80.01、¥79.99")).toBeVisible();
});

it("locks price settings while saving", async () => {
  const saved = renderPolicy(true);
  await userEvent.setup().click(screen.getByRole("button", { name: "减价" }));
  expect(saved).not.toHaveBeenCalled();
  expect(screen.getByLabelText("调价上限（分）")).toBeDisabled();
});

it("keeps the typed text until blur and only clears the optional limit", async () => {
  const user = userEvent.setup();
  const saved = renderPolicy();
  const minutes = screen.getByLabelText("订单有效期（分钟）");
  await user.clear(minutes);
  expect(minutes).toHaveValue(null);
  expect(saved).not.toHaveBeenCalled();
  await user.tab();
  expect(minutes).toHaveValue(15);

  await user.click(minutes);
  fireEvent.change(minutes, { target: { value: "45.2" } });
  expect(minutes).toHaveValue(45.2);
  const capped = { ...initial, order_ttl_seconds: 1800 };
  expect(saved).toHaveBeenLastCalledWith(capped);
  await user.tab();
  expect(minutes).toHaveValue(30);
  expect(saved).toHaveBeenCalledTimes(1);

  const limit = screen.getByLabelText("待付款订单数上限（可选）");
  await user.clear(limit);
  expect(saved).toHaveBeenLastCalledWith({ ...capped, pending_order_limit: null });
  fireEvent.change(limit, { target: { value: "2.6" } });
  expect(saved).toHaveBeenCalledTimes(2);
  await user.tab();
  expect(limit).toHaveValue(3);
  expect(saved).toHaveBeenLastCalledWith({ ...capped, pending_order_limit: 3 });
});
