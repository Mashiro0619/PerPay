import { useEffect, useRef, useState } from "react";
import { refreshOperationalData, type AdminWorkItem, type AdminWorkItemTypeFilter } from "@/api/client";
import { toast } from "@/components/ui/toast";
import { settleBatch } from "@/lib/admin-batch";
import { useOperationKey } from "@/lib/idempotency";
import { ignoreAllWorkItems, ignoreSelectedWorkItems, restoreWorkItem } from "@/lib/site-api";
import { apiSiteBodyScope } from "@/lib/site-filter";
import { itemKey } from "./work-item-queue";

type Row = { key: string; enabled: boolean; row: AdminWorkItem };
const NO_KEYS: ReadonlySet<string> = new Set();

function newBatch(page: string, selected = NO_KEYS) {
  return { page, selected, id: Symbol() };
}

export function useReminderActions({
  queue, page, siteId, siteFilters, typeFilter, keyword, ignoring, demoReadOnly, isPlaceholder, search,
}: {
  queue: readonly Row[];
  page: string;
  siteId: string | null;
  siteFilters: readonly string[];
  typeFilter: AdminWorkItemTypeFilter;
  keyword: string;
  ignoring: boolean;
  demoReadOnly: boolean;
  isPlaceholder: boolean;
  search: string;
}) {
  const getOpKey = useOperationKey();
  const running = useRef(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const locked = busyKey !== null || isPlaceholder;
  const [batch, setBatch] = useState(() => newBatch(page));
  const selected = batch.page === page ? batch.selected : NO_KEYS;
  const selectableRows = queue.filter(entry => entry.enabled);
  const selectedRows = selected.size
    ? selectableRows.filter(entry => selected.has(entry.key)).map(entry => entry.row)
    : [];
  const canSelect = selectableRows.length > 0;
  const allSelected = canSelect && selectedRows.length === selectableRows.length;
  const someSelected = selectedRows.length > 0 && !allSelected;

  // A refresh may prune a batch, but cannot turn it into a different user's
  // selection. Temporarily disabled reminders keep their place in the batch.
  if (batch.page !== page) {
    setBatch(newBatch(page));
  } else if (!isPlaceholder && selected.size > selectedRows.length) {
    const present = queue.filter(entry => selected.has(entry.key));
    if (present.length < selected.size) {
      setBatch({ ...batch, selected: new Set(present.map(entry => entry.key)) });
    }
  }

  // Flushing the search box can navigate. Bind approval to the resulting
  // filter, never the placeholder rows still visible under the menu.
  const [confirmation, setConfirmation] = useState<{ siteId: string | null; search: string } | null>(null);
  const matches = confirmation?.siteId === siteId && confirmation.search === search;
  const canIgnore = ignoring && queue.length > 0 && !demoReadOnly;
  const ignoreAllOpen = matches && !isPlaceholder && canIgnore;
  useEffect(() => {
    setConfirmation(current => current?.siteId === siteId && current.search === search &&
      (isPlaceholder || canIgnore) ? current : null);
  }, [siteId, search, isPlaceholder, canIgnore]);

  function clearSelection() {
    setBatch(newBatch(page));
    setConfirmation(null);
  }

  function toggleAll() {
    if (locked || !canSelect) return;
    setBatch(newBatch(page, allSelected ? NO_KEYS : new Set(selectableRows.map(entry => entry.key))));
  }

  function toggleOne(key: string) {
    if (locked || !canSelect) return;
    setBatch(current => {
      if (current.page !== page) return current;
      const next = new Set(current.selected);
      if (!next.delete(key)) next.add(key);
      return newBatch(page, next);
    });
  }

  const runAction = async (key: string, failure: string, perform: () => Promise<void>) => {
    if (demoReadOnly || locked || running.current) return;
    running.current = true;
    setBusyKey(key);
    try {
      await perform();
    } catch (error) {
      toast.add({
        title: failure,
        description: error instanceof Error ? error.message : undefined,
        type: "error",
      });
    } finally {
      running.current = false;
      setBusyKey(null);
    }
  };

  function handleIgnore(target: AdminWorkItem | "selected" | "all") {
    const item = typeof target === "string" ? null : target;
    const all = target === "all";
    if ((all && !ignoreAllOpen) || (target === "selected" && !selectedRows.length)) return;
    const key = item ? itemKey(item) : all ? "batch-all" : "batch-selected";
    return runAction(key, target === "selected" ? "批量忽略失败" : "忽略失败", async () => {
      const scope = siteId ? {} : apiSiteBodyScope(siteFilters);
      const request = all
        ? { type: typeFilter, ...scope, ...(keyword ? { q: keyword } : {}) }
        : {
            ...scope,
            items: (item ? [item] : selectedRows)
              .map(({ type, resource_id }) => ({ type, resource_id }))
              .sort((a, b) => itemKey(a).localeCompare(itemKey(b))),
          };
      const operation_id = getOpKey({ kind: "ignore", siteId, key, request });
      const { data } = "items" in request
        ? await ignoreSelectedWorkItems(siteId, { operation_id, ...request })
        : await ignoreAllWorkItems(siteId, { operation_id, ...request });
      toast.add({
        title: item ? "已忽略并切到下一条" : `已忽略 ${data.ignored_count} 条${all ? "提醒" : "事项"}`,
        type: "success",
      });
      getOpKey.reset();
      if (!item) setBatch(current => current.id === batch.id ? newBatch(page) : current);
      if (all) setConfirmation(current => current === confirmation ? null : current);
      await refreshOperationalData();
    });
  }

  // Keep each failed batch member retryable independently until its reminder changes.
  async function restore(item: AdminWorkItem, batch: boolean) {
    const key = itemKey(item);
    const operationId = batch
      ? getOpKey(item.ignored_at, key)
      : getOpKey({ kind: "restore", siteId, key });
    const { data } = await restoreWorkItem(siteId, item.type, item.resource_id, operationId);
    getOpKey.reset(key);
    return data.restored;
  }

  const handleRestoreSelected = () => {
    if (!selectedRows.length) return;
    return runAction("batch-restore", "批量恢复失败", async () => {
      const settled = await settleBatch(selectedRows, (item) => restore(item, true));
      if (!settled) return;
      const completed = new Set<string>();
      let restored = 0;
      for (const [index, entry] of settled.entries()) {
        if (entry.status !== "fulfilled") continue;
        completed.add(itemKey(selectedRows[index]!));
        if (entry.value) restored++;
      }
      const failed = selectedRows.length - completed.size;
      const unchanged = completed.size - restored;
      const firstError = settled.find((entry) => entry.status === "rejected");
      const summary = [
        restored && `已恢复 ${restored} 条提醒`,
        unchanged && `${unchanged} 条已在待处理中`,
        failed && `${failed} 条恢复失败`,
      ].filter(Boolean).join("，");
      toast.add({
        title: summary,
        description: firstError?.reason instanceof Error ? firstError.reason.message : undefined,
        type: failed ? (completed.size ? "warning" : "error") : restored ? "success" : "info",
      });
      setBatch((current) => current.id !== batch.id ? current : {
        ...current,
        selected: new Set([...current.selected].filter((key) => !completed.has(key))),
      });
      await refreshOperationalData();
    });
  };

  const handleRestore = (item: AdminWorkItem) =>
    runAction(itemKey(item), "恢复失败", async () => {
      const restored = await restore(item, false);
      toast.add(restored ? { title: "已恢复提醒", type: "success" } : { title: "提醒已在待处理中", type: "info" });
      getOpKey.reset();
      await refreshOperationalData();
    });


  return {
    busyKey, locked, selected, selectedRows, selectableRows, canSelect, allSelected, someSelected,
    ignoreAllOpen, clearSelection, toggleAll, toggleOne, handleIgnore, handleRestore, handleRestoreSelected,
    confirmFilter: (target: string) => setConfirmation({ siteId, search: target }),
    dismissConfirmation: () => setConfirmation(null),
  };
}
