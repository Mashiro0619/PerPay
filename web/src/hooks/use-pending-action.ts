import { useRef, useState } from "react";

/** Keep one invocation in flight per control, including before React disables it. */
export function usePendingAction() {
  const running = useRef(false);
  const [pending, setPending] = useState(false);

  async function run(action: () => Promise<void>, onError?: (error: unknown) => void | Promise<void>) {
    if (running.current) return false;
    running.current = true;
    setPending(true);
    try {
      await action();
      return true;
    } catch (error) {
      if (!onError) throw error;
      await onError(error);
      return false;
    } finally {
      running.current = false;
      setPending(false);
    }
  }

  return [pending, run] as const;
}
