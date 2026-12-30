import { useSyncExternalStore } from "react";
import { getSessionRequestGeneration, refreshOperationalData, type AdminWorkItem } from "@/api/client";
import { toast } from "@/components/ui/toast";
import { useOperationKey } from "@/lib/idempotency";
import { ignoreAllWorkItems, ignoreSelectedWorkItems, restoreWorkItem } from "@/lib/site-api";

// A request can outlive its drawer. Keep only the IDs until refresh finishes,
// never the form values or response, and isolate old sessions during logout.
const active = new Map<string, readonly string[]>();
const idle: readonly string[] = [];
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

type DetailAction = {
  failure: string;
  success: string;
  onSuccess?: () => void;
  onError?: (error: unknown) => void;
} & (
  | { payload: unknown; target?: string; send: (operationId: string) => Promise<unknown> }
  | { send: () => Promise<unknown> }
);

export function useDetailActions(...scope: (string | null)[]) {
  // Retry IDs belong to this form. Only pending action names outlive the drawer.
  const operationId = useOperationKey();
  const key = JSON.stringify([getSessionRequestGeneration(), ...scope]);
  const read = () => active.get(key) ?? idle;
  const pending = useSyncExternalStore(subscribe, read, () => idle);

  function update(ids: readonly string[]) {
    if (ids.length) active.set(key, ids);
    else active.delete(key);
    for (const listener of listeners) listener();
  }

  async function run(id: string, action: DetailAction) {
    if (read().includes(id)) return;
    update([...read(), id]);
    try {
      if ("payload" in action) {
        const target = action.target ?? id;
        await action.send(operationId(action.payload, target));
        operationId.reset(target);
      } else {
        await action.send();
      }
      toast.add({ title: action.success, type: "success" });
      action.onSuccess?.();
      await refreshOperationalData();
    } catch (error) {
      action.onError?.(error);
      toast.add({
        title: action.failure,
        description: error instanceof Error ? error.message : undefined,
        type: "error",
      });
    } finally {
      update(read().filter(value => value !== id));
    }
  }

  return [pending, run] as const;
}

export function useReminderAction(
  siteId: string | null,
  type: AdminWorkItem["type"],
  ownerId: string,
  labels = { ignored: "已忽略此提醒", restored: "已恢复待处理提醒", failure: "操作失败" },
) {
  const [pending, run] = useDetailActions("reminder", siteId, type, ownerId);

  function toggle(id: string, ignored: boolean) {
    return run(id, {
      failure: labels.failure,
      success: ignored ? labels.restored : labels.ignored,
      payload: { siteId, type, ignore: !ignored },
      send(operation_id) {
        if (ignored) return restoreWorkItem(siteId, type, id, operation_id);
        if (type === "FINANCIAL_EXCEPTION") {
          // Exceptions use the resource-scoped ignore-all endpoint.
          return ignoreAllWorkItems(siteId, { operation_id, type, resource_id: id });
        }
        return ignoreSelectedWorkItems(siteId, { operation_id, items: [{ type, resource_id: id }] });
      },
    });
  }

  return [pending[0] ?? null, toggle] as const;
}
