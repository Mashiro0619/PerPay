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

export function useDetailActions(...scope: (string | null)[]) {
  const key = JSON.stringify([getSessionRequestGeneration(), ...scope]);
  const read = () => active.get(key) ?? idle;
  const pending = useSyncExternalStore(subscribe, read, () => idle);

  function update(ids: readonly string[]) {
    if (ids.length) active.set(key, ids);
    else active.delete(key);
    for (const listener of listeners) listener();
  }

  async function run(
    id: string,
    failure: string,
    submit: () => Promise<void>,
    onError?: (error: unknown) => void,
  ) {
    if (read().includes(id)) return;
    update([...read(), id]);
    try {
      await submit();
      await refreshOperationalData();
    } catch (error) {
      onError?.(error);
      toast.add({
        title: failure,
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
  // Reminder completion must not reset a failed redelivery or settlement's operation ID.
  const getOpKey = useOperationKey();
  const [pending, run] = useDetailActions("reminder", siteId, type, ownerId);

  function toggle(id: string, ignored: boolean) {
    return run(id, labels.failure, async () => {
      const operationId = getOpKey({ siteId, type, ignore: !ignored }, id);
      if (ignored) {
        await restoreWorkItem(siteId, type, id, operationId);
      } else if (type === "FINANCIAL_EXCEPTION") {
        // Exception reminders use the resource-scoped ignore-all endpoint.
        await ignoreAllWorkItems(siteId, { operation_id: operationId, type, resource_id: id });
      } else {
        await ignoreSelectedWorkItems(siteId, {
          operation_id: operationId,
          items: [{ type, resource_id: id }],
        });
      }
      toast.add({ title: ignored ? labels.restored : labels.ignored, type: "success" });
      getOpKey.reset(id);
    });
  }

  return [pending[0] ?? null, toggle] as const;
}
