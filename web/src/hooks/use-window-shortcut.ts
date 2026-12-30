import { useEffect, useEffectEvent } from "react";

const dialogs = '[data-slot="dialog-content"],[data-slot="alert-dialog-content"]';
const sheets = '[data-slot="sheet-content"]';
const menus = '[data-slot="dropdown-menu-content"],[data-slot="select-content"],[data-slot="popover-content"]';
const contextMenu = '[data-slot="context-menu-content"]';

// A shortcut's owner decides which surfaces take precedence over it.
const blockers = {
  modal: `${dialogs},${sheets}`,
  sidebar: `${dialogs},${sheets}:not([data-sidebar-mobile="true"])`,
  search: `${dialogs},${sheets},${menus}`,
  detail: `${dialogs},${menus},${contextMenu}`,
  all: `${dialogs},${sheets},${menus},${contextMenu}`,
};

export function shortcutBlocked(by: keyof typeof blockers) {
  return document.querySelector(blockers[by]) !== null;
}

export function isFieldTarget(target: EventTarget | null) {
  return target instanceof HTMLElement &&
    (target.matches("input, textarea, select") || target.isContentEditable);
}

export function useWindowShortcut(enabled: boolean, run: (event: KeyboardEvent) => void) {
  const handle = useEffectEvent((event: KeyboardEvent) => {
    if (enabled && !event.isComposing && typeof event.key === "string") run(event);
  });

  useEffect(() => {
    if (!enabled) return;
    window.addEventListener("keydown", handle);
    return () => window.removeEventListener("keydown", handle);
  }, [enabled]);
}
