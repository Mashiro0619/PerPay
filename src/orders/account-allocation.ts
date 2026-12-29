import type { AlipayAccountSnapshot } from "../alipay-accounts/model.ts";
import type { SiteConfiguration } from "../sites/model.ts";
import { isProductionProvider } from "../settings/model.ts";

/** Each draw removes its winner, so failed candidates are never retried in the same order. */
export function collectionCandidates(
  collection: SiteConfiguration["collection"],
  accounts: readonly AlipayAccountSnapshot[],
  available: (accountId: string, account?: AlipayAccountSnapshot) => boolean,
  random: () => number = Math.random,
): AlipayAccountSnapshot[] {
  if (!collection) return [];
  const byId = collection.accounts.length === 1 ? null : new Map<string, AlipayAccountSnapshot>();
  if (byId) {
    for (const account of accounts) byId.set(account.id, account);
  }
  const candidates: { account: AlipayAccountSnapshot; weight: number }[] = [];
  let total = 0;
  for (const item of collection.accounts) {
    const account = byId ? byId.get(item.account_id) : accounts.findLast(row => row.id === item.account_id);
    if (account?.environment !== "PRODUCTION" || !account.enabled || !account.configured ||
        !isProductionProvider(account.provider) || !available(account.id, account)) continue;
    if (collection.mode === "FIXED") return [account];
    const weight = collection.mode === "WEIGHTED" ? item.weight : 1;
    candidates.push({ account, weight });
    total += weight; // At most 100 integer weights of 1,000,000 each.
  }

  const result: AlipayAccountSnapshot[] = [];
  while (candidates.length) {
    let position = random() * total;
    let index = 0;
    while (index < candidates.length - 1 && position >= candidates[index]!.weight) {
      position -= candidates[index]!.weight;
      index++;
    }
    const chosen = candidates.splice(index, 1)[0]!;
    total -= chosen.weight;
    result.push(chosen.account);
  }
  return result;
}
