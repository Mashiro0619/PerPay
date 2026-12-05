import { CornerDownLeft, Search, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

export function TableSearchBar({
  value,
  committedValue = value,
  placeholder,
  ariaLabel,
  onChange,
  onSubmit,
  onClear,
  className,
}: {
  value: string;
  committedValue?: string;
  placeholder: string;
  ariaLabel?: string;
  onChange: (next: string) => void;
  onSubmit: (value: string) => void;
  onClear: () => void;
  className?: string;
}) {
  const dirty = value.trim() !== committedValue.trim();
  const hasValue = value.length > 0;

  return (
    <form
      className={cn("relative flex w-full items-center sm:w-80", className)}
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit(value);
      }}
    >
      <Search
        aria-hidden="true"
        className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
      />
      <Input
        value={value}
        aria-label={ariaLabel ?? placeholder}
        placeholder={placeholder}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            if (dirty) {
              onChange(committedValue);
            } else if (hasValue) {
              onClear();
            }
          }
        }}
        className={cn(
          "h-9 pl-8 sm:h-8",
          dirty && hasValue ? "pr-14" : hasValue || dirty ? "pr-8" : "pr-3",
        )}
      />
      <div className="absolute top-1/2 right-1 flex -translate-y-1/2 items-center gap-0.5">
        {dirty && (
          <Button
            type="submit"
            variant="ghost"
            size="icon-xs"
            aria-label="执行搜索"
            title="按回车执行搜索"
            className="text-foreground hover:bg-muted"
          >
            <CornerDownLeft className="size-3" />
          </Button>
        )}
        {hasValue && (
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label="清空搜索"
            className="text-muted-foreground hover:text-foreground"
            onClick={onClear}
          >
            <X />
          </Button>
        )}
      </div>
    </form>
  );
}
