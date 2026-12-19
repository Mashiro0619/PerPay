import type { AlipayAccount, SiteCollection } from "@/api/client";
import type { LabelSpec } from "./labels";

// The workspace site list is paged. The account bindings cover every site.
export function indexAccountsBySite(accounts: readonly AlipayAccount[]) {
  const bindings = new Map<string, AlipayAccount[]>();
  for (const account of accounts) {
    for (const { client_id } of account.sites) {
      const list = bindings.get(client_id);
      if (list) list.push(account);
      else bindings.set(client_id, [account]);
    }
  }
  return bindings;
}

export function boundAccounts(collection: SiteCollection | undefined, accounts: readonly AlipayAccount[]) {
  const ids = new Set(collection?.accounts.map(a => a.account_id));
  return accounts.filter(a => ids.has(a.id));
}

export function canCollect(account: AlipayAccount) {
  return account.enabled && account.configured && account.environment === "PRODUCTION";
}

// A site may have several routes. One usable account is enough.
export function siteCollectionStatus(accepting: boolean, bound: readonly AlipayAccount[]): LabelSpec {
  if (!accepting) return { label: "已暂停", tone: "muted" };
  if (!bound.length) return { label: "账号待核对", tone: "neutral" };
  const enabled = bound.filter(canCollect);
  if (!enabled.length) {
    return { label: bound.every(a => !a.enabled) ? "账号已停用" : "账号待配置", tone: "warning" };
  }
  if (enabled.some(a => a.health?.collection_ready)) return { label: "接单中", tone: "success" };
  return { label: "查账未就绪", tone: "warning" };
}
