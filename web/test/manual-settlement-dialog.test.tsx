import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { ManualSettlementDialog } from "../src/components/manual-settlement-dialog";
import { json, ledger, ledgerId, order } from "./fixtures";

function candidates(version = order.version) {
  return json({
    data: [{
      ledger_entry: ledger,
      recommendation: {
        amount_match: true,
        time_window_overlap: true,
        time_distance_milliseconds: 0,
        order_version: version,
        order_payment_status: "UNPAID",
        ledger_match_count: 0,
      },
    }],
    page: { next_cursor: null },
  });
}

function review(client: QueryClient, relatedLedgerId = ledgerId) {
  return (
    <QueryClientProvider client={client}>
      <ManualSettlementDialog open onOpenChange={() => {}} source={{ order, relatedLedgerId }} />
    </QueryClientProvider>
  );
}

it("does not choose a cached exception entry when rechecking eligibility fails", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  const fetch = vi.fn()
    .mockResolvedValueOnce(candidates())
    .mockResolvedValueOnce(json({ error: { code: "failed", message: "候选读取失败" } }, 503))
    .mockResolvedValueOnce(candidates());
  vi.stubGlobal("fetch", fetch);
  const first = render(review(client));
  expect(await screen.findByText("金额一致")).toBeVisible();
  first.unmount();

  const second = render(review(client));
  expect(await screen.findByText("候选读取失败")).toBeVisible();
  expect(screen.queryByText("金额一致")).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "确认已收款" })).toBeDisabled();
  await userEvent.click(screen.getByRole("button", { name: "重试" }));
  expect(await screen.findByText("金额一致")).toBeVisible();
  expect(screen.getByRole("button", { name: "确认已收款" })).toBeEnabled();
  second.unmount();
  client.clear();
});

it("starts a new review when the related exception changes under the same order", async () => {
  const other = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const fetch = vi.fn().mockResolvedValueOnce(candidates())
    .mockResolvedValueOnce(json({ data: [], page: { next_cursor: null } }));
  vi.stubGlobal("fetch", fetch);
  const view = render(review(client));
  await userEvent.type(await screen.findByLabelText("备注（可选）"), "前一笔的凭证");
  view.rerender(review(client, other));
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
  expect(new URL((fetch.mock.calls[1]![0] as Request).url).searchParams.get("q")).toBe(other);
  expect(screen.queryByText("金额一致")).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "确认已收款" })).toBeDisabled();
  view.unmount();
  client.clear();
});

it("keeps the reviewed snapshot stale instead of silently submitting a refreshed order", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const fetch = vi.fn().mockResolvedValueOnce(candidates()).mockResolvedValueOnce(candidates(2));
  vi.stubGlobal("fetch", fetch);
  const view = render(review(client));
  expect(await screen.findByText("金额一致")).toBeVisible();
  await act(async () => { await client.invalidateQueries({ queryKey: ["manual-settlement"] }); });
  await waitFor(() => expect(screen.getByText(/订单或流水已变化/)).toBeVisible());
  expect(screen.getByRole("button", { name: "确认已收款" })).toBeDisabled();
  expect(fetch).toHaveBeenCalledTimes(2);
  view.unmount();
  client.clear();
});
