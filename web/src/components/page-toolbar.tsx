import {
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type Ref,
} from "react";
import { RotateCcwIcon, SearchIcon, XIcon } from "lucide-react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@/components/ui/input-group";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

// Keep filters, search fields and joined buttons aligned at the default input height.
export const TOOLBAR_HEIGHT_CLS = "h-8!";
export const TOOLBAR_CONTROL_CLS = "h-8! rounded-lg!";

export function PageToolbar({
  children,
  end,
  className,
}: {
  children: ReactNode;
  end?: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "flex flex-col gap-2 md:flex-row md:flex-wrap md:items-center md:justify-between",
        className,
      )}
    >
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
        {children}
      </div>
      {end && (
        <div className="flex shrink-0 flex-wrap items-center gap-2">{end}</div>
      )}
    </div>
  );
}

export interface ToolbarSearchHandle {
  /** Commit any uncommitted draft immediately. */
  flush: () => void;
  /** Cancel pending debounce and restore draft to the active value. */
  cancel: () => void;
}

function clearSearchTimer(ref: { current: number | null }) {
  if (ref.current !== null) {
    window.clearTimeout(ref.current);
    ref.current = null;
  }
}

export function ToolbarSearch({
  value,
  onChange,
  placeholder = "搜索…",
  ariaLabel = "搜索",
  enableSlashShortcut = true,
  searchRef,
  className,
}: {
  value: string;
  onChange: (next: string) => void;
  placeholder?: string;
  ariaLabel?: string;
  enableSlashShortcut?: boolean;
  searchRef?: Ref<ToolbarSearchHandle>;
  className?: string;
}) {
  const [draft, setDraft] = useState(value);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const timerRef = useRef<number | null>(null);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  useImperativeHandle(
    searchRef,
    () => ({
      flush() {
        clearSearchTimer(timerRef);
        if (draft !== value) {
          onChangeRef.current(draft);
        }
      },
      cancel() {
        clearSearchTimer(timerRef);
        setDraft(value);
      },
    }),
    [draft, value],
  );

  useEffect(() => {
    clearSearchTimer(timerRef);
    setDraft(value);
  }, [value]);

  useEffect(() => {
    if (draft === value) return;
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      onChangeRef.current(draft);
    }, 260);
    return () => clearSearchTimer(timerRef);
  }, [draft, value]);

  // Press `/` outside inputs/overlays to jump directly into the primary list search box.
  useEffect(() => {
    if (!enableSlashShortcut) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.key !== "/" ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        event.isComposing
      ) {
        return;
      }
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }
      if (
        document.querySelector(
          '[data-slot="dialog-content"], [data-slot="alert-dialog-content"], [data-slot="sheet-content"], [data-slot="popover-content"], [data-slot="dropdown-menu-content"], [data-slot="select-content"]',
        )
      ) {
        return;
      }
      const input = inputRef.current;
      if (!input || input.offsetParent === null) return;
      const first = document.querySelector<HTMLInputElement>("main [data-toolbar-search]");
      if (first && first !== input) return;
      event.preventDefault();
      input.focus();
      input.select();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [enableSlashShortcut]);

  return (
    <InputGroup
      className={cn(
        TOOLBAR_CONTROL_CLS,
        "w-full min-w-0 bg-background sm:w-56 xl:w-64",
        className,
      )}
    >
      <InputGroupAddon align="inline-start">
        <SearchIcon className="text-muted-foreground" aria-hidden="true" />
      </InputGroupAddon>
      <InputGroupInput
        ref={inputRef}
        data-toolbar-search=""
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.nativeEvent.isComposing) {
            clearSearchTimer(timerRef);
            if (draft !== value) {
              onChangeRef.current(draft);
            }
          } else if (event.key === "Escape" && !event.nativeEvent.isComposing) {
            event.preventDefault();
            if (draft) {
              clearSearchTimer(timerRef);
              setDraft("");
              if (value !== "") {
                onChangeRef.current("");
              }
            } else {
              inputRef.current?.blur();
            }
          }
        }}
        placeholder={placeholder}
        aria-label={ariaLabel}
        className="h-full pr-1.5 text-base md:text-sm"
      />
      {draft && (
        <InputGroupAddon align="inline-end">
          <InputGroupButton
            size="icon-xs"
            aria-label="清空搜索"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => {
              clearSearchTimer(timerRef);
              setDraft("");
              if (value !== "") {
                onChangeRef.current("");
              }
              inputRef.current?.focus();
            }}
          >
            <XIcon aria-hidden="true" />
          </InputGroupButton>
        </InputGroupAddon>
      )}
    </InputGroup>
  );
}

export interface SelectOption<T extends string = string> {
  readonly value: T;
  readonly label: string;
}

export function ToolbarSelect<T extends string>({
  value,
  onChange,
  items,
  ariaLabel,
  align = "start",
  className,
  contentClassName,
}: {
  value: T;
  onChange: (value: T) => void;
  items: readonly SelectOption<T>[];
  ariaLabel: string;
  align?: "start" | "center" | "end";
  className?: string;
  contentClassName?: string;
}) {
  const selectItems = useMemo(
    () => items.map((item) => ({ value: item.value as string, label: item.label })),
    [items],
  );
  return (
    <Select
      items={selectItems}
      value={value}
      onValueChange={(next) => {
        if (typeof next === "string") onChange(next as T);
      }}
    >
      <SelectTrigger
        aria-label={ariaLabel}
        className={cn(TOOLBAR_CONTROL_CLS, "bg-background px-2.5 text-sm", className)}
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent align={align} alignItemWithTrigger={false} className={cn("min-w-36", contentClassName)}>
        <SelectGroup>
          {items.map((item) => (
            <SelectItem key={item.value} value={item.value}>
              {item.label}
            </SelectItem>
          ))}
        </SelectGroup>
      </SelectContent>
    </Select>
  );
}

export function ToolbarResetButton({
  visible,
  onReset,
}: {
  visible: boolean;
  onReset: () => void;
}) {
  if (!visible) return null;
  return (
    <Button
      type="button"
      variant="ghost"
      onClick={onReset}
      className={cn(TOOLBAR_CONTROL_CLS, "px-2.5 text-muted-foreground hover:text-foreground")}
    >
      <RotateCcwIcon data-icon="inline-start" aria-hidden="true" />
      重置
    </Button>
  );
}
