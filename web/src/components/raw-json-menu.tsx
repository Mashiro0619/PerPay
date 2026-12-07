import type { ReactNode } from "react";
import { Code2Icon, MoreHorizontalIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

/** Compact overflow menu keeping developer-oriented raw JSON out of primary action bars. */
export function RawJsonMenu({
  onInspectJson,
  jsonLabel = "查看原始数据",
  size = "icon-sm",
  extraItems,
}: {
  onInspectJson: () => void;
  jsonLabel?: string;
  size?: "icon-xs" | "icon-sm";
  extraItems?: ReactNode;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={<Button type="button" variant="outline" size={size} aria-label="更多操作" />}
      >
        <MoreHorizontalIcon aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-40">
        <DropdownMenuGroup>
          {extraItems}
          <DropdownMenuItem onClick={onInspectJson}>
            <Code2Icon aria-hidden="true" />
            {jsonLabel}
          </DropdownMenuItem>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
