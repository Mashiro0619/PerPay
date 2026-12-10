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
  const accountById = new Map(accounts.map(account => [account.id, account]));
  const candidates = collection.accounts.flatMap(candidate => {
    const account = accountById.get(candidate.account_id);
    return account?.environment === "PRODUCTION" && account.enabled && account.configured && isProductionProvider(account.provider) && available(account.id, account)
      ? [{ account, weight: collection.mode === "WEIGHTED" ? candidate.weight : 1 }]
      : [];
  });
  if (collection.mode === "FIXED") return candidates.slice(0, 1).map(candidate => candidate.account);
  const result: AlipayAccountSnapshot[] = [];
  while (candidates.length) {
    const total = candidates.reduce((sum, candidate) => sum + candidate.weight, 0);
    let position = random() * total;
    let index = 0;
    while (index < candidates.length - 1 && position >= candidates[index]!.weight) {
      position -= candidates[index]!.weight;
      index++;
    }
    result.push(candidates.splice(index, 1)[0]!.account);
  }
  return result;
}
