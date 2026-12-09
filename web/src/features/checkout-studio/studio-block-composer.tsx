import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  EyeIcon,
  EyeOffIcon,
  GripVerticalIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "cn";

export interface BlockComposerItem<T extends string> {
  readonly id: T;
  readonly label: string;
  readonly visible?: boolean;
  readonly onToggleVisible?: () => void;
}

/**
 * Accessible Pointer Drag-and-Drop + Keyboard Reorderable Block List
 * built per Modern Web Guidance drag-and-drop standards:
 * - Dedicated drag handle (`touch-action: none; user-select: none`)
 * - Single-pointer capture with `onLostPointerCapture`, out-of-bounds cancel, and midpoint drop-slot calc
 * - Global Escape cancellation while dragging + screen-reader polite live announcements
 * - Keyboard-reachable ArrowUp/ArrowDown on drag handles + Up/Down buttons with safe focus management
 */
export function StudioBlockComposer<T extends string>({
  title,
  items,
  disabled = false,
  onReorder,
}: {
  title: string;
  items: readonly BlockComposerItem<T>[];
  disabled?: boolean;
  onReorder: (nextOrder: T[]) => void;
}) {
  const listRef = useRef<HTMLDivElement>(null);
  const activePointerIdRef = useRef<number | null>(null);
  const captureElRef = useRef<HTMLElement | null>(null);
  const [draggingIndex, setDraggingIndex] = useState<number | null>(null);
  const [dropIndex, setDropIndex] = useState<number | null>(null);
  const [outOfBounds, setOutOfBounds] = useState(false);
  const [announcement, setAnnouncement] = useState<{ readonly seq: number; readonly text: string }>({
    seq: 0,
    text: "",
  });

  const ids = items.map((item) => item.id);
  const itemsSignature = ids.join(",");

  const announce = useCallback((text: string) => {
    setAnnouncement((prev) => ({ seq: prev.seq + 1, text }));
  }, []);

  const clearDrag = useCallback(() => {
    const pointerId = activePointerIdRef.current;
    const captureEl = captureElRef.current;
    activePointerIdRef.current = null;
    captureElRef.current = null;
    if (pointerId !== null && captureEl && typeof captureEl.releasePointerCapture === "function") {
      try {
        if (captureEl.hasPointerCapture?.(pointerId)) {
          captureEl.releasePointerCapture(pointerId);
        }
      } catch {
        // Ignore release errors when capture was already revoked.
      }
    }
    setDraggingIndex(null);
    setDropIndex(null);
    setOutOfBounds(false);
  }, []);

  // Reset drag cleanly if disabled toggles or item list changes mid-drag.
  useEffect(() => {
    if (disabled && draggingIndex !== null) {
      clearDrag();
    }
  }, [disabled, draggingIndex, clearDrag]);

  useEffect(() => {
    if (draggingIndex !== null) {
      clearDrag();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [itemsSignature]);

  // Global Escape cancels drag even on Safari/macOS where buttons don't focus on pointerdown.
  useEffect(() => {
    if (draggingIndex === null) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        clearDrag();
        announce("已取消拖拽排序");
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [draggingIndex, clearDrag, announce]);

  const commitMove = (fromIndex: number, toIndex: number, focusTarget?: "up" | "down" | "handle") => {
    if (fromIndex === toIndex || toIndex < 0 || toIndex >= ids.length) return;
    const movedId = ids[fromIndex]!;
    const label = items[fromIndex]?.label ?? "";
    const next = [...ids];
    const [moved] = next.splice(fromIndex, 1);
    next.splice(toIndex, 0, moved!);
    onReorder(next);
    announce(`已将「${label}」移动到第 ${toIndex + 1} 位`);

    if (focusTarget) {
      window.requestAnimationFrame(() => {
        const row = listRef.current?.querySelector<HTMLElement>(`[data-block-row="${movedId}"]`);
        if (!row) return;
        const selector =
          focusTarget === "handle"
            ? "[data-block-handle]"
            : focusTarget === "up"
              ? toIndex === 0
                ? "[data-block-down]"
                : "[data-block-up]"
              : toIndex === next.length - 1
                ? "[data-block-up]"
                : "[data-block-down]";
        row.querySelector<HTMLElement>(selector)?.focus();
      });
    }
  };

  const computeDropSlot = (
    clientX: number,
    clientY: number,
    sourceIndex: number,
  ): { readonly slot: number; readonly outside: boolean } => {
    const container = listRef.current;
    if (!container) return { slot: sourceIndex, outside: false };
    const listRect = container.getBoundingClientRect();
    const toleranceX = 56;
    if (
      listRect.width > 0 &&
      (clientX < listRect.left - toleranceX || clientX > listRect.right + toleranceX)
    ) {
      return { slot: sourceIndex, outside: true };
    }
    const rows = Array.from(container.querySelectorAll<HTMLElement>("[data-block-row]"));
    for (let i = 0; i < rows.length; i += 1) {
      const rect = rows[i]!.getBoundingClientRect();
      const midpoint = rect.top + rect.height / 2;
      if (clientY < midpoint) {
        return { slot: i > sourceIndex ? i - 1 : i, outside: false };
      }
    }
    return { slot: rows.length - 1, outside: false };
  };

  return (
    <div
      className="flex flex-col gap-1.5"
      data-studio-dragging={draggingIndex !== null ? "true" : undefined}
    >
      <div className="flex items-center justify-between">
        <span className="text-[11px] font-medium text-muted-foreground">{title}</span>
        <span className="text-[10px] text-muted-foreground/80">拖拽或方向键排序</span>
      </div>
      <div
        ref={listRef}
        role="list"
        aria-label={title}
        className="relative flex flex-col gap-1.5"
      >
        {items.map((item, index) => {
          const isDragging = draggingIndex === index;
          const showBefore =
            !outOfBounds &&
            draggingIndex !== null &&
            dropIndex === index &&
            dropIndex < draggingIndex;
          const showAfter =
            !outOfBounds &&
            draggingIndex !== null &&
            dropIndex === index &&
            dropIndex > draggingIndex;

          return (
            <div
              key={item.id}
              role="listitem"
              data-block-row={item.id}
              data-dragging={isDragging ? "true" : undefined}
              data-drop-position={
                showBefore ? "before" : showAfter ? "after" : undefined
              }
              className={cn(
                "studio-block-row flex items-center justify-between gap-1.5 rounded-lg border border-border bg-card px-2 py-1.5 text-xs",
                item.visible === false && "opacity-55",
              )}
            >
              <div className="flex min-w-0 items-center gap-1.5">
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  disabled={disabled}
                  data-block-handle
                  aria-label={`拖拽或按上下方向键调整「${item.label}」顺序`}
                  className="studio-drag-handle size-6 shrink-0 text-muted-foreground hover:text-foreground"
                  onKeyDown={(event) => {
                    if (disabled) return;
                    if (event.key === "ArrowUp" && index > 0) {
                      event.preventDefault();
                      commitMove(index, index - 1, "handle");
                    } else if (event.key === "ArrowDown" && index < items.length - 1) {
                      event.preventDefault();
                      commitMove(index, index + 1, "handle");
                    }
                  }}
                  onPointerDown={(event) => {
                    if (disabled || event.button !== 0 || activePointerIdRef.current !== null) {
                      return;
                    }
                    activePointerIdRef.current = event.pointerId;
                    captureElRef.current = event.currentTarget;
                    try {
                      event.currentTarget.setPointerCapture?.(event.pointerId);
                    } catch {
                      // Synthetic/JSDOM pointer events may not support capture.
                    }
                    setDraggingIndex(index);
                    setDropIndex(index);
                    setOutOfBounds(false);
                  }}
                  onPointerMove={(event) => {
                    if (
                      activePointerIdRef.current !== event.pointerId ||
                      draggingIndex === null
                    ) {
                      return;
                    }
                    const next = computeDropSlot(event.clientX, event.clientY, draggingIndex);
                    setDropIndex(next.slot);
                    setOutOfBounds(next.outside);
                  }}
                  onPointerUp={(event) => {
                    if (activePointerIdRef.current !== event.pointerId) return;
                    if (
                      !outOfBounds &&
                      draggingIndex !== null &&
                      dropIndex !== null &&
                      dropIndex !== draggingIndex
                    ) {
                      commitMove(draggingIndex, dropIndex);
                    } else if (outOfBounds) {
                      announce("已取消拖拽排序");
                    }
                    clearDrag();
                  }}
                  onPointerCancel={(event) => {
                    if (activePointerIdRef.current !== event.pointerId) return;
                    clearDrag();
                    announce("已取消拖拽排序");
                  }}
                  onLostPointerCapture={() => {
                    if (activePointerIdRef.current !== null) {
                      clearDrag();
                    }
                  }}
                >
                  <GripVerticalIcon className="size-3.5" aria-hidden="true" />
                </Button>
                <span className="truncate font-medium text-foreground">{item.label}</span>
              </div>

              <div className="flex shrink-0 items-center gap-0.5">
                {item.onToggleVisible && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    disabled={disabled}
                    aria-label={
                      item.visible === false
                        ? `显示${item.label}`
                        : `隐藏${item.label}`
                    }
                    title={item.visible === false ? "点击显示" : "点击隐藏"}
                    onClick={item.onToggleVisible}
                    className="size-6 text-muted-foreground hover:text-foreground"
                  >
                    {item.visible === false ? (
                      <EyeOffIcon className="size-3" aria-hidden="true" />
                    ) : (
                      <EyeIcon className="size-3" aria-hidden="true" />
                    )}
                  </Button>
                )}
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  data-block-up
                  aria-label={`上移${item.label}`}
                  disabled={disabled || index === 0}
                  onClick={() => commitMove(index, index - 1, "up")}
                  className="size-6"
                >
                  <ArrowUpIcon className="size-3" aria-hidden="true" />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  data-block-down
                  aria-label={`下移${item.label}`}
                  disabled={disabled || index === items.length - 1}
                  onClick={() => commitMove(index, index + 1, "down")}
                  className="size-6"
                >
                  <ArrowDownIcon className="size-3" aria-hidden="true" />
                </Button>
              </div>
            </div>
          );
        })}
      </div>
      <span className="sr-only" role="status" aria-live="polite" key={announcement.seq}>
        {announcement.text}
      </span>
    </div>
  );
}
