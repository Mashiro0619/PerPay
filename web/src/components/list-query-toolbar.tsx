import { Children, Fragment, cloneElement, isValidElement, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { cn } from "cn";
import { ChevronDown, Columns3, Search, X } from "lucide-react";
import { normalizeKeyword, type ListQueryControl } from "@/lib/list-query";
import { useIsMobile } from "@/hooks/use-mobile";
import { ListColumnsSlot, useListSummary } from "@/components/list-columns";
import { ListDensityOptions } from "@/components/list-density";
import { CreatedDateFilter } from "@/components/created-date-filter";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@/components/ui/popover";
import { ListActionsMenu, ListActionsProvider } from "@/components/list-actions-menu";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Spinner } from "@/components/ui/spinner";
import { ErrorNotice } from "@/components/request-state";
import { Field, FieldGroup, FieldLabel, FieldError } from "@/components/ui/field";
import {
  InputGroup,
  InputGroupInput,
  InputGroupAddon,
  InputGroupButton,
} from "@/components/ui/input-group";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuItem,
} from "@/components/ui/dropdown-menu";
import {
  ListFilterSheet,
  type ListFilter,
  type ListFilterDraftControl,
} from "@/components/list-filter-sheet";
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetFooter, SheetClose } from "@/components/ui/sheet";
import { Separator } from "@/components/ui/separator";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
export type { ListFilter, ListFilterDraftControl } from "@/components/list-filter-sheet";

function filterControls(children: ReactNode, prefix: string): ReactNode[] {
  return Children.toArray(children).flatMap((child, index) => {
    const key = prefix + ":" + (isValidElement(child) ? child.key ?? index : index);
    if (isValidElement<{ children?: ReactNode }>(child) && child.type === Fragment) return filterControls(child.props.children, key);
    return [isValidElement(child) ? cloneElement(child, { key }) : child];
  });
}

export type ListQueryLookup = {
  context?: (mode: string) => ReactNode;
  modes: readonly {
    value: string;
    label: string;
    placeholder: string;
    pattern?: string;
  }[];
  inputLabel: string;
  inputName: string;
  maxLength?: number;
  pending?: boolean;
  error?: unknown;
  onSubmit: (mode: string, value: string) => void;
  onReset?: () => void;
};

export function ListQueryToolbar({
  control,
  sorts,
  children,
  disabled = false,
  label = "关键词搜索",
  filters = [],
  lookup,
  mobileLeading,
  mobileActions,
  desktopFilters,
  desktopActions,
  desktopFilterContent,
  mobileFilterContent,
  mobileFilterSummary = [],
  mobileFilterReset,
}: {
  control: ListQueryControl;
  sorts: readonly { value: string; label: string }[];
  children?: ReactNode;
  disabled?: boolean;
  label?: string;
  filters?: readonly ListFilter[];
  lookup?: ListQueryLookup | undefined;
  mobileLeading?: ReactNode;
  mobileActions?: ReactNode;
  desktopFilters?: ReactNode;
  desktopActions?: ReactNode;
  desktopFilterContent?: ReactNode;
  mobileFilterContent?: (control: ListFilterDraftControl) => ReactNode;
  mobileFilterSummary?: readonly string[];
  mobileFilterReset?: Record<string, string | null>;
}) {
  const compactViewport = useIsMobile();
  const summary = useListSummary();
  const compact = compactViewport || summary;
  const [draft, setDraft] = useState(control.query.q);
  const [lookupDraft, setLookupDraft] = useState("");
  const [mode, setMode] = useState("");
  const [error, setError] = useState("");
  const [displayOpen, setDisplayOpen] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const advancedId = useId();
  const actionsTrigger = useRef<HTMLButtonElement | null>(null);
  const searchInput = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    if (!compact) setDisplayOpen(false);
  }, [compact]);
  useEffect(() => {
    setDraft(control.query.q);
    setError("");
  }, [control.query.q]);
  const selectedMode = lookup?.modes.find((item) => item.value === mode);
  const busy = disabled || !!lookup?.pending;
  const activeFilters = filters.filter(
    (filter) => filter.value !== (filter.defaultValue ?? ""),
  );
  const summaries = [
    ...(control.query.q ? ["关键词：" + control.query.q] : []),
    ...activeFilters.map(
      (filter) =>
        filter.label +
        "：" +
        (filter.options.find((option) => option.value === filter.value)
          ?.label ?? filter.value),
    ),
    ...mobileFilterSummary,
  ];
  const controls = filterControls(desktopFilters, "primary");
  const extras = filterControls(desktopFilterContent, "advanced");
  const date = extras.find(child => isValidElement(child) && child.type === CreatedDateFilter);
  const primaryCount = date ? 1 : 2;
  const primaryControls = [...(date ? [date] : []), ...controls.slice(0, primaryCount)];
  const advancedControls = [...controls.slice(primaryCount), ...extras.filter(child => child !== date)];
  const clearSearch = () => {
    setError("");
    if (selectedMode) {
      setLookupDraft("");
      lookup?.onReset?.();
    } else {
      setDraft("");
      if (control.query.q) control.setKeyword("");
    }
    searchInput.current?.focus({ preventScroll: true });
  };
  const clearFilters = () => {
    setDraft("");
    setLookupDraft("");
    setError("");
    lookup?.onReset?.();
    control.update({
      q: null,
      ...mobileFilterReset,
      ...Object.fromEntries(filters.map(filter => [filter.key, filter.defaultValue ?? null])),
    });
    searchInput.current?.focus({ preventScroll: true });
  };
  return (
    <Collapsible
      open={!compact && advancedOpen}
      onOpenChange={setAdvancedOpen}
      className="list-query-toolbar min-w-0"
      data-list-query-toolbar
      data-compact={compact}
    >
      <div
        className="list-toolbar-row flex min-w-0 flex-wrap items-start gap-x-4 gap-y-3"
        data-list-toolbar-row
      >
        {selectedMode && lookup?.context?.(selectedMode.value)}
        <search
          role="search"
          className={cn(
            "min-w-0",
            compact
              ? "w-full"
              : "min-w-[min(100%,20rem)] max-w-lg flex-[1_1_20rem]",
          )}
          aria-label={selectedMode ? lookup!.inputLabel + "精确查询" : label}
        >
        <form
          className="min-w-0 w-full"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            if (busy) return;
            if (selectedMode && lookup) {
              const trimmed = lookupDraft.trim();
              if (!trimmed) {
                setError("请输入" + lookup.inputLabel + "。");
                searchInput.current?.focus();
                return;
              }
              if (
                selectedMode.pattern &&
                !new RegExp("^(?:" + selectedMode.pattern + ")$").test(trimmed)
              ) {
                setError("请输入有效的" + selectedMode.label + "格式。");
                searchInput.current?.focus();
                return;
              }
              setError("");
              lookup.onSubmit(selectedMode.value, trimmed);
              return;
            }
            try {
              const q = normalizeKeyword(draft);
              setError("");
              setDraft(q);
              control.setKeyword(q);
            } catch {
              setError("关键词最多 100 个字符。");
              searchInput.current?.focus();
            }
          }}
        >
          <FieldGroup className="flex-row flex-wrap items-start justify-end gap-2">
            <Field
              className="min-w-[min(100%,11rem)] flex-1"
              data-invalid={!!error}
              data-disabled={busy}
            >
              <FieldLabel htmlFor={advancedId + "-search"} className="sr-only">
                {selectedMode ? lookup!.inputLabel : label}
              </FieldLabel>
              <InputGroup>
                <InputGroupAddon align="inline-start">
                  {lookup ? (
                    <DropdownMenu>
                      <Tooltip>
                        <TooltipTrigger
                          render={
                            <DropdownMenuTrigger
                              render={
                                <InputGroupButton
                                  size="xs"
                                  disabled={busy}
                                />
                              }
                              aria-label={
                                "查询方式：" + (selectedMode?.label ?? "关键词")
                              }
                            />
                          }
                        >
                          {compact ? (
                            <Search data-icon="inline-start" aria-hidden="true" />
                          ) : (
                            (selectedMode?.label ?? "关键词")
                          )}
                          <ChevronDown data-icon="inline-end" aria-hidden="true" />
                        </TooltipTrigger>
                        <TooltipContent>
                          {"查询方式：" + (selectedMode?.label ?? "关键词")}
                        </TooltipContent>
                      </Tooltip>
                      <DropdownMenuContent align="start" className="w-max max-w-[calc(100dvw-2rem)]">
                        <DropdownMenuGroup>
                          <DropdownMenuRadioGroup
                            value={mode}
                            onValueChange={(value) => {
                              setMode(value);
                              setError("");
                              lookup.onReset?.();
                            }}
                          >
                            <DropdownMenuRadioItem value="">
                              关键词
                            </DropdownMenuRadioItem>
                            {lookup.modes.map((item) => (
                              <DropdownMenuRadioItem
                                key={item.value}
                                value={item.value}
                              >
                                {item.label}
                              </DropdownMenuRadioItem>
                            ))}
                          </DropdownMenuRadioGroup>
                        </DropdownMenuGroup>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  ) : (
                    <Search aria-hidden="true" />
                  )}
                </InputGroupAddon>
                <InputGroupInput
                  ref={searchInput}
                  id={advancedId + "-search"}
                  type="search"
                  className="[&::-webkit-search-cancel-button]:appearance-none"
                  name={selectedMode ? lookup!.inputName : "q"}
                  enterKeyHint="search"
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  placeholder={
                    selectedMode?.placeholder ??
                    (compact ? "关键词" : "输入关键词，回车搜索")
                  }
                  value={selectedMode ? lookupDraft : draft}
                  required={!!selectedMode}
                  maxLength={selectedMode ? lookup?.maxLength : undefined}
                  pattern={selectedMode?.pattern}
                  autoComplete={selectedMode ? "off" : undefined}
                  disabled={busy}
                  aria-invalid={!!error}
                  aria-describedby={error ? advancedId + "-search-error" : undefined}
                  onChange={(event) => {
                    if (selectedMode) {
                      setLookupDraft(event.target.value);
                      lookup?.onReset?.();
                    } else setDraft(event.target.value);
                    setError("");
                  }}
                />
                {(selectedMode ? lookupDraft : draft || control.query.q) && (
                  <InputGroupAddon align="inline-end">
                    <Tooltip>
                      <TooltipTrigger
                        render={
                          <InputGroupButton
                            size="icon-xs"
                            aria-label={selectedMode ? "清除查询编号" : "清除搜索"}
                            disabled={busy}
                            onClick={clearSearch}
                          />
                        }
                      >
                        <X aria-hidden="true" />
                      </TooltipTrigger>
                      <TooltipContent>
                        {selectedMode ? "清除查询编号" : "清除搜索"}
                      </TooltipContent>
                    </Tooltip>
                  </InputGroupAddon>
                )}
              </InputGroup>
              {error && <FieldError id={advancedId + "-search-error"}>{error}</FieldError>}
            </Field>
            <Button
              type="submit"
              variant="outline"
              disabled={busy}
            >
              {lookup?.pending && <Spinner aria-hidden="true" data-icon="inline-start" />}
              {selectedMode ? "查找" : "搜索"}
            </Button>
          </FieldGroup>
        </form>
        </search>
        {!compact && (
          <>
            {primaryControls.length > 0 && (
              <div
                className="flex shrink-0 items-start gap-2"
                data-list-desktop-filters
              >
                {primaryControls}
              </div>
            )}
            {advancedControls.length > 0 && (
              <CollapsibleTrigger
                disabled={busy}
                render={
                  <Button
                    type="button"
                    variant="outline"
                    data-list-advanced-trigger
                  />
                }
              >
                高级筛选
                <ChevronDown aria-hidden="true" className={advancedOpen ? "rotate-180" : undefined} data-icon="inline-end" />
              </CollapsibleTrigger>
            )}
            {desktopActions && (
              <div
                className="ml-auto flex shrink-0 items-center gap-2"
                data-list-desktop-actions
              >
                {desktopActions}
              </div>
            )}
            <Popover open={displayOpen} onOpenChange={setDisplayOpen}>
              <PopoverTrigger render={<Button type="button" variant="outline" className={!desktopActions ? "ml-auto" : undefined} aria-label="列表显示" data-list-display-trigger />}>
                <Columns3 data-icon="inline-start" />显示
              </PopoverTrigger>
              <PopoverContent align="end" className="max-h-[min(36rem,calc(100dvh-2rem))] overflow-y-auto overscroll-contain" data-list-display-menu>
                <PopoverTitle>列表显示</PopoverTitle>
                <ListDensityOptions />
                {!summary && <Separator />}
                <ListColumnsSlot display />
              </PopoverContent>
            </Popover>
          </>
        )}
      </div>
      {!compact && advancedControls.length > 0 && (
        <CollapsibleContent
          id={advancedId}
          className="list-toolbar-detail flex min-w-0 flex-wrap items-end gap-3"
          data-list-advanced-filters
        >
          {advancedControls}
        </CollapsibleContent>
      )}
      {selectedMode && (
        <div className="list-toolbar-detail empty:hidden">
          <ErrorNotice error={lookup?.error} />
        </div>
      )}
      {compact && (
        <>
          {mobileLeading && <div className="list-toolbar-detail flex min-w-0 flex-wrap items-center gap-2" data-list-mobile-leading>{mobileLeading}</div>}
          <div
            className="list-toolbar-detail flex min-w-0 items-center justify-between gap-2"
            data-list-mobile-actions
          >
            <ListFilterSheet
              control={control}
              sorts={sorts}
              filters={filters}
              disabled={busy}
              content={mobileFilterContent}
              activeContentCount={mobileFilterSummary.length}
            />
            <ListActionsProvider triggerRef={actionsTrigger} items={<DropdownMenuItem onClick={() => setDisplayOpen(true)}><Columns3 />列表显示</DropdownMenuItem>}>
              {mobileActions ?? <ListActionsMenu label="更多列表操作" disabled={busy} />}
            </ListActionsProvider>
          </div>
          <Sheet open={displayOpen} onOpenChange={setDisplayOpen}>
            <SheetContent side="bottom" finalFocus={actionsTrigger} className="h-dvh max-h-dvh gap-0 overflow-hidden rounded-none border-0" data-list-display-sheet>
              <SheetHeader className="shrink-0 pr-[calc(max(1.75rem,44px)+1.5rem)]">
                <SheetTitle>列表显示</SheetTitle>
              </SheetHeader>
              <div className="flex min-h-0 flex-1 flex-col overflow-hidden" data-list-display-scroll>
                <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto overscroll-contain px-4 pt-1 pb-4" data-list-display-body>
                  <ListDensityOptions />
                  {!summary && <Separator />}
                  <ListColumnsSlot display />
                </div>
                <SheetFooter className="mt-auto shrink-0 border-t bg-popover pt-3 pb-[max(1rem,env(safe-area-inset-bottom))]">
                  <SheetClose render={<Button type="button" />}>完成</SheetClose>
                </SheetFooter>
              </div>
            </SheetContent>
          </Sheet>
          {summaries.length > 0 && (
            <div
              className="list-toolbar-detail flex min-w-0 items-center gap-2"
              aria-label="当前查询条件"
            >
              <div
                className="flex min-w-0 flex-1 flex-wrap gap-1"
                role="status"
              >
                {summaries.map((text) => (
                  <Badge
                    key={text}
                    variant="secondary"
                    className="max-w-full"
                    title={text}
                  >
                    <span className="truncate">{text}</span>
                  </Badge>
                ))}
              </div>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                disabled={busy}
                aria-label="清除搜索和筛选"
                onClick={clearFilters}
              >
                <X />
              </Button>
            </div>
          )}
        </>
      )}
      {!compact && summaries.length > 0 && <div className="list-toolbar-detail flex min-w-0 items-center gap-2" aria-label="当前查询条件" data-list-applied-filters>
        <div className="flex min-w-0 flex-1 flex-wrap gap-1" role="status">{summaries.map(text => <Badge key={text} variant="secondary" className="max-w-full" title={text}><span className="truncate">{text}</span></Badge>)}</div>
        <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={clearFilters} aria-label="清除搜索和筛选">清除</Button>
      </div>}
      {children && (
        <div className="list-toolbar-detail flex flex-wrap items-center gap-2">
          {children}
        </div>
      )}
    </Collapsible>
  );
}
