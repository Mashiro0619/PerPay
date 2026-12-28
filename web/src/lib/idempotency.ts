import { useState } from "react";

export type OperationKeyGetter = ReturnType<typeof createOperationKey>;

export function createOperationKey() {
  // Unrelated targets can be retried in any order. Only retain the latest attempt per target.
  const attempts = new Map<string | undefined, { fingerprint: string; key: string }>();
  function get(payload: unknown, target?: string) {
    const fingerprint = JSON.stringify(payload);
    const previous = attempts.get(target);
    if (previous && previous.fingerprint === fingerprint) return previous.key;
    const key = crypto.randomUUID();
    attempts.set(target, { fingerprint, key });
    return key;
  }
  get.reset = (target?: string) => {
    attempts.delete(target);
  };
  return get;
}

export function useOperationKey(): OperationKeyGetter {
  return useState(createOperationKey)[0];
}
