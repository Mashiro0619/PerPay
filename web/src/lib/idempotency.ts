import { useRef } from "react";

export type OperationKeyGetter = ((payload: unknown) => string) & {
  /** Clear the memoized key after a confirmed success so repeat identical operations receive a fresh ID. */
  reset: () => void;
};

export function createOperationKey(): OperationKeyGetter {
  let previous: { fingerprint: string; key: string } | undefined;
  const getter = ((payload: unknown) => {
    const fingerprint = JSON.stringify(payload);
    if (previous?.fingerprint !== fingerprint) {
      previous = { fingerprint, key: crypto.randomUUID() };
    }
    return previous.key;
  }) as OperationKeyGetter;
  getter.reset = () => {
    previous = undefined;
  };
  return getter;
}

export function useOperationKey(): OperationKeyGetter {
  const key = useRef<OperationKeyGetter | null>(null);
  key.current ??= createOperationKey();
  return key.current;
}
