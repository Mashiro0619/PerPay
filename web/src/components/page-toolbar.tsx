import {
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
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
}: {
  children: ReactNode;
  end?: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-2 md:flex-row md:flex-wrap md:items-center md:justify-between">
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2 md:basis-44">
        {children}
      </div>
      {end && (
        <div className="flex max-w-full flex-wrap items-center gap-2">{end}</div>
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
  const timer = useRef<number | undefined>(undefined);
  const published = useRef(value);
  const onChangeRef = useRef(onChange);
  useLayoutEffect(() => {
    onChangeRef.current = onChange;
  }, [onChange]);

  function cancelTimer() {
    window.clearTimeout(timer.current);
    timer.current = undefined;
  }

  function reset() {
    cancelTimer();
    published.current = value;
    setDraft(value);
  }

  function publish(next: string) {
    published.current = next;
    onChangeRef.current(next);
  }

  function update(next: string, debounce = false) {
    cancelTimer();
    setDraft(next);
    if (next === published.current) return;
    if (!debounce) return publish(next);
    // Browser history may switch sites before React commits the next route.
    const path = window.location.pathname;
    timer.current = window.setTimeout(() => {
      timer.current = undefined;
      if (window.location.pathname === path) publish(next);
    }, 260);
  }

  useImperativeHandle(searchRef, () => ({
    flush: () => update(draft),
    cancel: reset,
  }), [draft, value]);

  // The URL can catch up after the next keystroke. Only an external change
  // should replace the draft or cancel its debounce.
  useLayoutEffect(() => {
    if (published.current !== value) reset();
  }, [value]);
  useLayoutEffect(() => cancelTimer, []);

  // Press `/` outside inputs/overlays to jump directly into the primary list search box.
  useEffect(() => {
    if (!enableSlashShortcut) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "/" || event.isComposing) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        (target.matches("input, textarea, select") || target.isContentEditable)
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
        "w-full max-w-full min-w-0 bg-background sm:w-56 xl:w-64",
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
        onChange={(event) => update(event.target.value, true)}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === "Enter") {
            update(draft);
          } else if (event.key === "Escape") {
            event.preventDefault();
            if (draft) update("");
            else inputRef.current?.blur();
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
              update("");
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
