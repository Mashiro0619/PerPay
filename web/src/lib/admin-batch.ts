import { api, getSessionRequestGeneration, refreshOperationalData, result, type AlipayAccount } from "@/api/client";
import { toast } from "@/components/ui/toast";
import type { ScanTarget } from "./manual-scan";

/** Keep the result order so failures can be tied back to the original selection. */
export async function settleBatch<T, R>(items: readonly T[], submit: (item: T) => Promise<R>) {
  const generation = getSessionRequestGeneration();
  const results: PromiseSettledResult<R>[] = [];
  for (let i = 0; i < items.length; i += 4) {
    const batch = items.slice(i, i + 4);
    results.push(...await Promise.allSettled(batch.map(async (item) => submit(item))));
    if (generation !== getSessionRequestGeneration()) return null;
  }
  return results;
}

type ScanAccount = Pick<AlipayAccount, "id" | "name">;

export async function submitManualScan(target: ScanTarget, source: "ledger" | "command") {
  const generation = getSessionRequestGeneration();
  try {
    if ("accounts" in target) {
      await scanAccounts(target.accounts);
      return;
    }
    const body = target.accountId === null ? {} : { alipay_account_id: target.accountId };
    await result(api.requestLedgerScan({ body }));
    if (generation !== getSessionRequestGeneration()) return;
    toast.add({ title: source === "ledger" ? "已提交查账请求" : "已提交即时查账请求", type: "success" });
    await refreshOperationalData();
  } catch (err) {
    if (generation !== getSessionRequestGeneration()) return;
    toast.add({
      title: source === "ledger" ? "查账提交失败" : "提交查账失败",
      description: err instanceof Error ? err.message : undefined,
      type: "error",
    });
  }
}

async function scanAccounts(accounts: readonly ScanAccount[]) {
  const generation = getSessionRequestGeneration();
  const settled = await settleBatch(accounts, (account) =>
    result(api.requestLedgerScan({ body: { alipay_account_id: account.id } })),
  );
  if (!settled) return;
  const failures = settled.flatMap((entry, index) => entry.status === "rejected"
    ? [{ account: accounts[index]!, reason: entry.reason instanceof Error ? entry.reason.message : "提交失败" }]
    : []);
  if (!failures.length) {
    toast.add({ title: `已为 ${accounts.length} 个收款账号提交查账请求`, type: "success" });
  } else {
    const succeeded = accounts.length - failures.length;
    let retrying = false;
    const id = toast.add({
      title: succeeded ? `已提交 ${succeeded} 个账号，${failures.length} 个失败` : "提交查账失败",
      description: failures.map(({ account, reason }) => `${account.name}（${reason}）`).join("、"),
      type: succeeded ? "warning" : "error",
      timeout: 15000,
      actionProps: {
        children: "重试失败项",
        onClick: () => {
          if (retrying) return;
          retrying = true;
          toast.close(id);
          if (generation !== getSessionRequestGeneration()) return;
          void scanAccounts(failures.map(({ account }) => account));
        },
      },
    });
  }
  await refreshOperationalData();
}
