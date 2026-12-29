import { useLayoutEffect, useRef, useState, type PointerEvent } from "react";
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
function dropSlot(list: HTMLElement, rows: readonly HTMLElement[], from: number, { clientX, clientY }: PointerEvent) {
  const { width, left, right } = list.getBoundingClientRect();
  if (width > 0 && (clientX < left - 56 || clientX > right + 56)) return null;
  for (let i = 0; i < rows.length; i++) {
    const rect = rows[i]!.getBoundingClientRect();
    if (clientY < rect.top + rect.height / 2) return i > from ? i - 1 : i;
  }
  return rows.length - 1;
}

type MoveControl = "up" | "down" | "handle";
const directions = [
  { control: "up", step: -1, title: "上移", Icon: ArrowUpIcon },
  { control: "down", step: 1, title: "下移", Icon: ArrowDownIcon },
] as const;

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
  const pointer = useRef<{
    id: number;
    from: number;
    position: (event: PointerEvent) => number | null;
    end: (cancelled?: boolean) => void;
  } | null>(null);
  const [announcement, setAnnouncement] = useState({ seq: 0, text: "" });
  const focus = useRef<{ id: T; index: number; control: MoveControl } | null>(null);
  const ids = items.map(item => item.id);
  const itemsSignature = ids.join(",");

  function announce(text: string) {
    setAnnouncement(prev => ({ seq: prev.seq + 1, text }));
  }

  // End the gesture before a replacement list can receive its pointer events.
  useLayoutEffect(() => () => pointer.current?.end(), [disabled, itemsSignature]);

  // Restore focus with the committed move. A later frame could steal focus
  // from a different field or a new list.
  useLayoutEffect(() => {
    const next = focus.current;
    if (!next) return;
    focus.current = null;
    if (disabled || ids[next.index] !== next.id) return;
    listRef.current?.children[next.index]?.querySelector<HTMLElement>(`[data-block-${next.control}]`)?.focus();
  });

  function commitMove(from: number, to: number, control?: MoveControl) {
    const item = items[from];
    if (disabled || !item || from === to || to < 0 || to >= items.length) return;
    if (control) {
      if (control === "up" && to === 0) control = "down";
      if (control === "down" && to === items.length - 1) control = "up";
      focus.current = { id: item.id, index: to, control };
    }
    onReorder(moveBlock(ids, from, to));
    announce(`已将「${item.label}」移动到第 ${to + 1} 位`);
  }

  function beginDrag(event: PointerEvent<HTMLButtonElement>, from: number) {
    const list = listRef.current;
    if (!list || disabled || event.button !== 0 || pointer.current) return;
    const { currentTarget: handle, pointerId: id } = event;
    const root = list.parentElement!;
    const rows = Array.from(list.querySelectorAll<HTMLElement>("[data-block-row]"));
    const source = rows[from]!;
    let marker: HTMLElement | undefined;

    // These temporary marks belong only to this gesture, not the saved order.
    const position = (event: PointerEvent) => {
      const to = dropSlot(list, rows, from, event);
      if (event.type === "pointerup") return to;
      const next = to === null || to === from ? undefined : rows[to];
      if (next !== marker) {
        marker?.removeAttribute("data-drop-position");
        marker = next;
        if (marker && to !== null) marker.dataset.dropPosition = to < from ? "before" : "after";
      }
      return to;
    };

    function escape(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      event.preventDefault();
      end(true);
    }

    function end(cancelled = false) {
      pointer.current = null;
      window.removeEventListener("keydown", escape);
      root.removeAttribute("data-studio-dragging");
      source.removeAttribute("data-dragging");
      marker?.removeAttribute("data-drop-position");
      if (cancelled) announce("已取消拖拽排序");
      try {
        if (handle.hasPointerCapture?.(id)) handle.releasePointerCapture(id);
      } catch {
        // The pointer may already be gone.
      }
    }

    pointer.current = { id, from, position, end };
    root.dataset.studioDragging = "true";
    source.dataset.dragging = "true";
    window.addEventListener("keydown", escape);
    try {
      handle.setPointerCapture?.(id);
    } catch {
      // Synthetic events may not have an active pointer.
    }
  }

  function trackDrag(event: PointerEvent<HTMLButtonElement>) {
    const active = pointer.current;
    if (!active || active.id !== event.pointerId) return;
    const to = active.position(event);
    if (event.type === "pointerup") {
      active.end(to === null);
      if (to !== null) commitMove(active.from, to);
    }
  }

  return (
    <div className="flex flex-col gap-1.5">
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
          return (
            <div
              key={item.id}
              role="listitem"
              data-block-row={item.id}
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
                  onKeyDown={event => {
                    const step = event.key === "ArrowUp" ? -1 : event.key === "ArrowDown" ? 1 : 0;
                    if (disabled || !step || !items[index + step]) return;
                    event.preventDefault();
                    commitMove(index, index + step, "handle");
                  }}
                  onPointerDown={event => beginDrag(event, index)}
                  onPointerMove={trackDrag}
                  onPointerUp={trackDrag}
                  onPointerCancel={event => {
                    if (pointer.current && pointer.current.id === event.pointerId) pointer.current.end(true);
                  }}
                  onLostPointerCapture={event => {
                    if (pointer.current && pointer.current.id === event.pointerId) pointer.current.end();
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
                {directions.map(({ control, step, title, Icon }) => (
                  <Button
                    key={control}
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    data-block-up={control === "up" || undefined}
                    data-block-down={control === "down" || undefined}
                    aria-label={title + item.label}
                    disabled={disabled || !items[index + step]}
                    onClick={() => commitMove(index, index + step, control)}
                    className="size-6"
                  >
                    <Icon className="size-3" aria-hidden="true" />
                  </Button>
                ))}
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
