import { useId, useMemo, useState, type Ref } from "react";
import { useQuery } from "@tanstack/react-query";
import { Check, ChevronsUpDown, Globe, Search } from "lucide-react";
import { api, result } from "@/api/client";
import { useIsMobile } from "@/hooks/use-mobile";
import { siteChoiceLabel } from "@/lib/site-choice-label";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { ErrorNotice } from "@/components/request-state";

export function SitePicker({
  value,
  onChange,
  disabled = false,
  label = "商户网站",
  invalid = false,
  errorMessage,
  triggerRef,
}: {
  value: string;
  onChange: (clientId: string) => void;
  disabled?: boolean;
  label?: string;
  invalid?: boolean;
  errorMessage?: string | undefined;
  triggerRef?: Ref<HTMLButtonElement> | undefined;
}) {
  const isMobile = useIsMobile();
  const [open, setOpen] = useState(false);
  const [mobileQuery, setMobileQuery] = useState("");
  const triggerId = useId();
  const errorId = useId();

  const listQuery = useQuery({
    queryKey: ["sites", "combobox"],
    queryFn: ({ signal }) =>
      result(api.listSites({ query: { limit: 100 }, signal })),
    staleTime: 30_000,
  });

  const sites = listQuery.data?.data ?? [];
  const selected = useMemo(
    () => sites.find((item) => item.client_id === value),
    [sites, value],
  );

  const fallbackQuery = useQuery({
    queryKey: ["site-choice", value],
    queryFn: ({ signal }) =>
      result(api.getSite({ path: { clientId: value }, signal })),
    enabled: Boolean(value) && !selected,
    refetchOnWindowFocus: false,
  });

  const resolved = selected ?? fallbackQuery.data?.data;
  const mobileFilteredSites = useMemo(() => {
    const needle = mobileQuery.trim().toLowerCase();
    if (!needle) return sites;
    return sites.filter((site) => {
      const publicId = site.api_client_id ?? site.client_id;
      return (
        site.configuration.name.toLowerCase().includes(needle) ||
        publicId.toLowerCase().includes(needle) ||
        site.client_id.toLowerCase().includes(needle)
      );
    });
  }, [sites, mobileQuery]);

  if (isMobile) {
    return (
      <Field
        className="w-full min-w-0"
        data-disabled={disabled || undefined}
        data-invalid={invalid || undefined}
      >
        <FieldLabel htmlFor={triggerId}>{label}</FieldLabel>
        <Button
          ref={triggerRef}
          id={triggerId}
          type="button"
          variant="outline"
          role="combobox"
          aria-label={label}
          aria-expanded={open}
          aria-invalid={invalid || undefined}
          aria-describedby={invalid && errorMessage ? errorId : undefined}
          disabled={disabled}
          onClick={() => setOpen((v) => !v)}
          className="h-10 w-full justify-between font-normal"
        >
          <span className="flex min-w-0 items-center gap-2 truncate">
            <Globe className="size-4 shrink-0 text-muted-foreground" />
            <span className={cn("truncate", !value && "text-muted-foreground")}>
              {value
                ? resolved
                  ? siteChoiceLabel(resolved, sites)
                  : fallbackQuery.isError
                    ? value
                    : "正在读取…"
                : "选择商户网站…"}
            </span>
          </span>
          <ChevronsUpDown className="size-4 shrink-0 text-muted-foreground" />
        </Button>
        {open && !disabled && (
          <div className="flex flex-col gap-2 rounded-xl border bg-muted/25 p-2">
            {sites.length > 5 && (
              <div className="relative">
                <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
                <Input
                  value={mobileQuery}
                  onChange={(e) => setMobileQuery(e.target.value)}
                  placeholder="搜索网站名称或 Client ID…"
                  aria-label="搜索网站"
                  className="h-9 pl-8 text-base"
                />
              </div>
            )}
            <div className="flex max-h-52 flex-col gap-1 overflow-y-auto overscroll-contain">
              {listQuery.isPending && (
                <div className="px-2 py-3 text-center text-xs text-muted-foreground">
                  正在读取网站…
                </div>
              )}
              {!listQuery.isPending && mobileFilteredSites.length === 0 && (
                <div className="px-2 py-3 text-center text-xs text-muted-foreground">
                  未找到匹配的网站
                </div>
              )}
              {mobileFilteredSites.map((site) => {
                const isSelected = site.client_id === value;
                const publicId = site.api_client_id ?? site.client_id;
                return (
                  <Button
                    key={site.client_id}
                    type="button"
                    variant="ghost"
                    onClick={() => {
                      onChange(site.client_id);
                      setOpen(false);
                      setMobileQuery("");
                    }}
                    className={cn(
                      "flex h-auto min-h-11 w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left font-normal",
                      isSelected && "bg-background ring-1 ring-foreground/15",
                    )}
                  >
                    <div className="flex min-w-0 flex-1 flex-col">
                      <div className="flex min-w-0 items-center gap-1.5">
                        <span className="truncate text-sm font-medium text-foreground">
                          {site.configuration.name}
                        </span>
                        {!site.configuration.accepting_orders && (
                          <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                            已暂停
                          </span>
                        )}
                      </div>
                      <span className="truncate font-mono text-[11px] text-muted-foreground">
                        {publicId}
                      </span>
                    </div>
                    <Check
                      className={cn(
                        "size-4 shrink-0 text-primary",
                        isSelected ? "opacity-100" : "opacity-0",
                      )}
                    />
                  </Button>
                );
              })}
            </div>
          </div>
        )}
        {invalid && errorMessage && <FieldError id={errorId}>{errorMessage}</FieldError>}
        {listQuery.error && (
          <ErrorNotice error={listQuery.error} retry={() => void listQuery.refetch()} />
        )}
      </Field>
    );
  }

  return (
    <Field
      className="w-full min-w-0 max-w-md"
      data-disabled={disabled || undefined}
      data-invalid={invalid || undefined}
    >
      <FieldLabel htmlFor={triggerId}>{label}</FieldLabel>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger
          render={
            <Button
              ref={triggerRef}
              id={triggerId}
              type="button"
              variant="outline"
              role="combobox"
              aria-label={label}
              aria-expanded={open}
              aria-invalid={invalid || undefined}
              aria-describedby={invalid && errorMessage ? errorId : undefined}
              disabled={disabled}
              className="w-full justify-between font-normal"
            />
          }
        >
          <span className="flex min-w-0 items-center gap-2 truncate">
            <Globe className="size-3.5 shrink-0 text-muted-foreground" />
            <span className={cn("truncate", !value && "text-muted-foreground")}>
              {value
                ? resolved
                  ? siteChoiceLabel(resolved, sites)
                  : fallbackQuery.isError
                    ? value
                    : "正在读取…"
                : "选择商户网站…"}
            </span>
          </span>
          <ChevronsUpDown className="size-3.5 shrink-0 text-muted-foreground" />
        </PopoverTrigger>
        <PopoverContent align="start" className="w-(--anchor-width) min-w-64 p-0">
          <Command>
            <CommandInput placeholder="搜索网站名称或 Client ID…" />
            <CommandList>
              <CommandEmpty>
                {listQuery.isPending ? "正在读取网站…" : "未找到匹配的网站"}
              </CommandEmpty>
              <CommandGroup>
                {sites.map((site) => {
                  const isSelected = site.client_id === value;
                  const publicId = site.api_client_id ?? site.client_id;
                  return (
                    <CommandItem
                      key={site.client_id}
                      value={`${site.configuration.name} ${publicId} ${site.client_id}`}
                      onSelect={() => {
                        onChange(site.client_id);
                        setOpen(false);
                      }}
                    >
                      <Check
                        className={cn(
                          "size-4 shrink-0",
                          isSelected ? "opacity-100" : "opacity-0",
                        )}
                      />
                      <div className="flex min-w-0 flex-1 flex-col">
                        <div className="flex min-w-0 items-center gap-1.5">
                          <span className="truncate text-sm">
                            {site.configuration.name}
                          </span>
                          {!site.configuration.accepting_orders && (
                            <span className="shrink-0 rounded bg-muted px-1 py-0.2 text-[10px] text-muted-foreground">
                              已暂停
                            </span>
                          )}
                        </div>
                        <span className="truncate font-mono text-xs text-muted-foreground">
                          {publicId}
                        </span>
                      </div>
                    </CommandItem>
                  );
                })}
              </CommandGroup>
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>
      {invalid && errorMessage && <FieldError id={errorId}>{errorMessage}</FieldError>}
      {listQuery.error && (
        <ErrorNotice error={listQuery.error} retry={() => void listQuery.refetch()} />
      )}
    </Field>
  );
}
