import type { AlipayAccount, SiteCollection } from "@/api/client";
import type { LabelSpec } from "./labels";

export function boundAccounts(collection: SiteCollection | undefined, accounts: readonly AlipayAccount[]) {
  const ids = new Set(collection?.accounts.map(a => a.account_id));
  return accounts.filter(a => ids.has(a.id));
}

export function canCollect(account: AlipayAccount) {
  return account.enabled && account.configured && account.environment === "PRODUCTION";
}

// One ready route suffices. The other states rank the most useful explanation.
function rankedStatus(rank: number, label: string, tone: LabelSpec["tone"]) {
  return { rank, spec: { label, tone } };
}

const paused: LabelSpec = { label: "已暂停", tone: "muted" };
const missing = rankedStatus(0, "账号待核对", "neutral");
const disabled = rankedStatus(1, "账号已停用", "warning");
const unconfigured = rankedStatus(2, "账号待配置", "warning");
const waiting = rankedStatus(3, "查账未就绪", "warning");
const ready = rankedStatus(4, "接单中", "success");

function availability(account: AlipayAccount) {
  if (!account.enabled) return disabled;
  if (!canCollect(account)) return unconfigured;
  return account.health?.collection_ready ? ready : waiting;
}

export function siteCollectionStatus(accepting: boolean, bound: readonly AlipayAccount[]): LabelSpec {
  if (!accepting) return paused;
  let best = missing;
  for (const account of bound) {
    const state = availability(account);
    if (state === ready) return ready.spec;
    if (state.rank > best.rank) best = state;
  }
  return best.spec;
}

// Account bindings cover sites beyond the first page of the workspace catalog.
export function indexSiteStatus(accounts: readonly AlipayAccount[]) {
  const bySite = new Map<string, ReturnType<typeof rankedStatus>>();
  for (const account of accounts) {
    const state = availability(account);
    for (const { client_id } of account.sites) {
      if (state.rank > (bySite.get(client_id) ?? missing).rank) bySite.set(client_id, state);
    }
  }
  return (id: string, accepting: boolean) =>
    accepting ? (bySite.get(id) ?? missing).spec : paused;
}
