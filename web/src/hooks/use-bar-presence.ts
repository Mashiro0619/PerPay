import { useEffect, useState } from "react";

const visibleBars = { dirtyBar: 0, selectionBar: 0 };

/** Only open bars reserve space. Keep the closed portal around for its exit transition. */
export function useBarPresence(offset: keyof typeof visibleBars, open: boolean) {
  const [mounted, setMounted] = useState(open);
  if (open && !mounted) setMounted(true);

  useEffect(() => {
    if (!mounted) return;
    if (!open) {
      const timer = window.setTimeout(() => setMounted(false), 160);
      return () => window.clearTimeout(timer);
    }
    const root = document.documentElement;
    visibleBars[offset]++;
    root.dataset[offset] = "true";
    return () => {
      visibleBars[offset]--;
      if (visibleBars[offset] === 0) delete root.dataset[offset];
    };
  }, [offset, open, mounted]);

  return mounted && typeof document !== "undefined";
}
