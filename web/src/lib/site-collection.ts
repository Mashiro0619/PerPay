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

const collection = {
  paused: { label: "已暂停", tone: "muted" },
  missing: { label: "账号待核对", tone: "neutral" },
  disabled: { label: "账号已停用", tone: "warning" },
  unconfigured: { label: "账号待配置", tone: "warning" },
  waiting: { label: "查账未就绪", tone: "warning" },
  ready: { label: "接单中", tone: "success" },
} as const satisfies Record<string, LabelSpec>;

// A site may have several routes. One usable account is enough.
export function siteCollectionStatus(accepting: boolean, bound: readonly AlipayAccount[]): LabelSpec {
  if (!accepting) return collection.paused;
  if (!bound.length) return collection.missing;
  let status: keyof typeof collection = "disabled";
  for (const account of bound) {
    if (canCollect(account)) {
      if (account.health?.collection_ready) return collection.ready;
      status = "waiting";
    } else if (account.enabled && status === "disabled") {
      status = "unconfigured";
    }
  }
  return collection[status];
}
