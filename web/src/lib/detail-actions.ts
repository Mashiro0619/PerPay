import { useState } from "react";
import { refreshOperationalData, type AdminWorkItem } from "@/api/client";
import { toast } from "@/components/ui/toast";
import type { OperationKeyGetter } from "@/lib/idempotency";
import { ignoreAllWorkItems, ignoreSelectedWorkItems, restoreWorkItem } from "@/lib/site-api";

export async function runDetailAction(
  setPending: (pending: boolean) => void,
  failure: string,
  submit: () => Promise<void>,
  onError?: (error: unknown) => void,
) {
  setPending(true);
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
    setPending(false);
  }
}

const reminderKeys = {
  FINANCIAL_EXCEPTION: "exceptionId",
  LEDGER_CONFLICT: "conflictId",
  NOTIFICATION_FAILURE: "deliveryId",
} as const;

export function useReminderAction(
  getOpKey: OperationKeyGetter,
  siteId: string | null,
  type: AdminWorkItem["type"],
  labels = { ignored: "已忽略此提醒", restored: "已恢复待处理提醒", failure: "操作失败" },
) {
  const [pendingId, setPendingId] = useState<string | null>(null);

  function toggle(id: string, ignored: boolean) {
    const markPending = (pending: boolean) => setPendingId(pending ? id : null);
    return runDetailAction(markPending, labels.failure, async () => {
      const operationId = getOpKey({ [reminderKeys[type]]: id, ignore: !ignored });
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
      getOpKey.reset();
    });
  }

  return [pendingId, toggle] as const;
}
