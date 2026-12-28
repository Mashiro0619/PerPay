import { useState, type ReactNode } from "react";
import { Code2Icon, MoreHorizontalIcon } from "lucide-react";
import { JsonDialog } from "@/components/json-dialog";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

type MenuOptions = {
  size?: "icon-xs" | "icon-sm";
  extraItems?: ReactNode;
};

export function RawJsonAction({ title, value, ...menu }: MenuOptions & { title: string; value: unknown }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <RawJsonMenu {...menu} onInspectJson={() => setOpen(true)} />
      <JsonDialog open={open} onOpenChange={setOpen} title={title} value={value} />
    </>
  );
}

// The ledger also opens its shared inspector from individual source rows.
export function RawJsonMenu({
  onInspectJson,
  size = "icon-sm",
  extraItems,
}: MenuOptions & { onInspectJson: () => void }) {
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
            查看原始数据
          </DropdownMenuItem>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
