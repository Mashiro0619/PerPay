import { useRef, useState } from "react";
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
 * - Single-pointer capture with layout midpoint drop-spot calculation
 * - Escape cancellation & screen-reader polite live announcements
 * - Keyboard-reachable Up/Down buttons + optional visibility toggle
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
  const [draggingIndex, setDraggingIndex] = useState<number | null>(null);
  const [dropIndex, setDropIndex] = useState<number | null>(null);
  const [announcement, setAnnouncement] = useState("");

  const ids = items.map((item) => item.id);

  const commitMove = (fromIndex: number, toIndex: number) => {
    if (fromIndex === toIndex || toIndex < 0 || toIndex >= ids.length) return;
    const next = [...ids];
    const [moved] = next.splice(fromIndex, 1);
    next.splice(toIndex, 0, moved!);
    onReorder(next);
    const label = items[fromIndex]?.label ?? "";
    setAnnouncement(`已将「${label}」移动到第 ${toIndex + 1} 位`);
  };

  const computeDropSlot = (clientY: number, sourceIndex: number): number => {
    const container = listRef.current;
    if (!container) return sourceIndex;
    const rows = Array.from(container.querySelectorAll<HTMLElement>("[data-block-row]"));
    for (let i = 0; i < rows.length; i += 1) {
      const rect = rows[i]!.getBoundingClientRect();
      const midpoint = rect.top + rect.height / 2;
      if (clientY < midpoint) {
        return i > sourceIndex ? i - 1 : i;
      }
    }
    return rows.length - 1;
  };

  const clearDrag = () => {
    activePointerIdRef.current = null;
    setDraggingIndex(null);
    setDropIndex(null);
  };

  return (
    <div
      className="flex flex-col gap-1.5"
      data-studio-dragging={draggingIndex !== null ? "true" : undefined}
    >
      <div className="flex items-center justify-between">
        <span className="text-[11px] font-medium text-muted-foreground">{title}</span>
        <span className="text-[10px] text-muted-foreground/80">拖拽排序</span>
      </div>
      <div
        ref={listRef}
        role="list"
        aria-label={title}
        className="relative flex flex-col gap-1.5"
        onKeyDown={(event) => {
          if (event.key === "Escape" && draggingIndex !== null) {
            event.preventDefault();
            clearDrag();
            setAnnouncement("已取消拖拽排序");
          }
        }}
      >
        {items.map((item, index) => {
          const isDragging = draggingIndex === index;
          const showBefore =
            draggingIndex !== null &&
            dropIndex === index &&
            dropIndex < draggingIndex;
          const showAfter =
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
                  aria-label={`拖拽调整「${item.label}」顺序`}
                  className="studio-drag-handle size-6 shrink-0 text-muted-foreground hover:text-foreground"
                  onPointerDown={(event) => {
                    if (disabled || event.button !== 0 || activePointerIdRef.current !== null) {
                      return;
                    }
                    activePointerIdRef.current = event.pointerId;
                    event.currentTarget.setPointerCapture(event.pointerId);
                    setDraggingIndex(index);
                    setDropIndex(index);
                  }}
                  onPointerMove={(event) => {
                    if (
                      activePointerIdRef.current !== event.pointerId ||
                      draggingIndex === null
                    ) {
                      return;
                    }
                    const target = computeDropSlot(event.clientY, draggingIndex);
                    setDropIndex(target);
                  }}
                  onPointerUp={(event) => {
                    if (activePointerIdRef.current !== event.pointerId) return;
                    if (
                      draggingIndex !== null &&
                      dropIndex !== null &&
                      dropIndex !== draggingIndex
                    ) {
                      commitMove(draggingIndex, dropIndex);
                    }
                    clearDrag();
                  }}
                  onPointerCancel={(event) => {
                    if (activePointerIdRef.current !== event.pointerId) return;
                    clearDrag();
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
                  aria-label={`上移${item.label}`}
                  disabled={disabled || index === 0}
                  onClick={() => commitMove(index, index - 1)}
                  className="size-6"
                >
                  <ArrowUpIcon className="size-3" aria-hidden="true" />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label={`下移${item.label}`}
                  disabled={disabled || index === items.length - 1}
                  onClick={() => commitMove(index, index + 1)}
                  className="size-6"
                >
                  <ArrowDownIcon className="size-3" aria-hidden="true" />
                </Button>
              </div>
            </div>
          );
        })}
      </div>
      <span className="sr-only" role="status" aria-live="polite">
        {announcement}
      </span>
    </div>
  );
}
