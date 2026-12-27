import { useCallback, useEffect, useLayoutEffect, useRef, useState, type PointerEvent } from "react";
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

export function moveBlock<T>(items: readonly T[], from: number, to: number): T[] {
  const next = [...items];
  if (from === to || from < 0 || from >= next.length || to < 0 || to >= next.length) return next;
  next.splice(from, 1);
  next.splice(to, 0, items[from]!);
  return next;
}

// A null destination cancels a horizontal drag outside the list's tolerance.
function dropSlot(list: HTMLElement, from: number, { clientX, clientY }: PointerEvent) {
  const { width, left, right } = list.getBoundingClientRect();
  if (width > 0 && (clientX < left - 56 || clientX > right + 56)) return null;
  const rows = list.querySelectorAll<HTMLElement>("[data-block-row]");
  for (let i = 0; i < rows.length; i++) {
    const rect = rows[i]!.getBoundingClientRect();
    if (clientY < rect.top + rect.height / 2) return i > from ? i - 1 : i;
  }
  return rows.length - 1;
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
  const pointer = useRef<{ id: number; handle: HTMLElement; from: number } | null>(null);
  const [drag, setDrag] = useState<{ from: number; to: number | null } | null>(null);
  const [announcement, setAnnouncement] = useState<{ readonly seq: number; readonly text: string }>({
    seq: 0,
    text: "",
  });

  const isDragging = drag !== null;
  const ids = items.map((item) => item.id);
  const itemsSignature = ids.join(",");

  const announce = useCallback((text: string) => {
    setAnnouncement((prev) => ({ seq: prev.seq + 1, text }));
  }, []);

  const endDrag = useCallback((cancelled = false) => {
    const active = pointer.current;
    if (!active) return;
    pointer.current = null;
    setDrag(null);
    if (cancelled) announce("已取消拖拽排序");
    try {
      if (active.handle.hasPointerCapture?.(active.id)) active.handle.releasePointerCapture(active.id);
    } catch {
      // The pointer may already be gone.
    }
  }, [announce]);

  // A stale source index must never reorder a replacement list.
  useLayoutEffect(() => endDrag(), [disabled, itemsSignature, endDrag]);

  useEffect(() => {
    if (!isDragging) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        endDrag(true);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isDragging, endDrag]);

  const commitMove = (fromIndex: number, toIndex: number, focusTarget?: "up" | "down" | "handle") => {
    const movedItem = items[fromIndex];
    if (!movedItem || fromIndex === toIndex || toIndex < 0 || toIndex >= items.length) return;
    const next = moveBlock(ids, fromIndex, toIndex);
    onReorder(next);
    announce(`已将「${movedItem.label}」移动到第 ${toIndex + 1} 位`);

    if (focusTarget) {
      window.requestAnimationFrame(() => {
        const row = listRef.current?.querySelector<HTMLElement>(`[data-block-row="${movedItem.id}"]`);
        if (!row) return;
        const nextFocus =
          focusTarget === "up" && toIndex === 0
            ? "down"
            : focusTarget === "down" && toIndex === next.length - 1
              ? "up"
              : focusTarget;
        row.querySelector<HTMLElement>(`[data-block-${nextFocus}]`)?.focus();
      });
    }
  };

  function handlePointerMove(event: PointerEvent<HTMLButtonElement>) {
    const active = pointer.current;
    if (!active || active.id !== event.pointerId || !listRef.current) return;
    const to = dropSlot(listRef.current, active.from, event);
    setDrag((prev) => prev && prev.to !== to ? { from: active.from, to } : prev);
  }

  function handlePointerUp(event: PointerEvent<HTMLButtonElement>) {
    const active = pointer.current;
    if (!active || active.id !== event.pointerId || !listRef.current) return;
    // The final move may still be waiting for a render when the pointer is released.
    const to = dropSlot(listRef.current, active.from, event);
    endDrag(to === null);
    if (to !== null) commitMove(active.from, to);
  }

  return (
    <div
      className="flex flex-col gap-1.5"
      data-studio-dragging={isDragging ? "true" : undefined}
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
          const hidden = item.visible === false;
          const dropPosition =
            drag?.to === index && drag.from !== index
              ? drag.to < drag.from
                ? "before"
                : "after"
              : undefined;

          return (
            <div
              key={item.id}
              role="listitem"
              data-block-row={item.id}
              data-dragging={drag?.from === index ? "true" : undefined}
              data-drop-position={dropPosition}
              className={cn(
                "studio-block-row flex items-center justify-between gap-1.5 rounded-lg border border-border bg-card px-2 py-1.5 text-xs",
                hidden && "opacity-55",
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
                    if (disabled || event.button !== 0 || pointer.current) return;
                    const { currentTarget: handle, pointerId: id } = event;
                    pointer.current = { id, handle, from: index };
                    try {
                      handle.setPointerCapture?.(id);
                    } catch {
                      // Synthetic pointer events may not support capture.
                    }
                    setDrag({ from: index, to: index });
                  }}
                  onPointerMove={handlePointerMove}
                  onPointerUp={handlePointerUp}
                  onPointerCancel={(event) => {
                    if (pointer.current?.id === event.pointerId) endDrag(true);
                  }}
                  onLostPointerCapture={(event) => {
                    if (pointer.current?.id === event.pointerId) endDrag();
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
                    aria-label={hidden ? `显示${item.label}` : `隐藏${item.label}`}
                    title={hidden ? "点击显示" : "点击隐藏"}
                    onClick={item.onToggleVisible}
                    className="size-6 text-muted-foreground hover:text-foreground"
                  >
                    {hidden ? (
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
