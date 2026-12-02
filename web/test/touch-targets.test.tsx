import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Button } from "../src/components/ui/button";
import { Input } from "../src/components/ui/input";
import { Switch } from "../src/components/ui/switch";
import { Tabs, TabsList, TabsTrigger } from "../src/components/ui/tabs";
import { Toggle } from "../src/components/ui/toggle";
import { ToggleGroup, ToggleGroupItem } from "../src/components/ui/toggle-group";
import {
  InputGroup, InputGroupAddon, InputGroupButton,
  InputGroupInput, InputGroupTextarea,
} from "../src/components/ui/input-group";
import {
  DropdownMenu, DropdownMenuTrigger, DropdownMenuContent,
  DropdownMenuGroup, DropdownMenuItem, DropdownMenuCheckboxItem,
} from "../src/components/ui/dropdown-menu";

const primitivesCss = readFileSync(resolve(process.cwd(), "web/src/styles/primitives.css"), "utf8");
const stylesCss = readFileSync(resolve(process.cwd(), "web/src/styles.css"), "utf8");
const checkoutCss = readFileSync(resolve(process.cwd(), "web/src/checkout/checkout-layout.css"), "utf8");
const indexHtml = readFileSync(resolve(process.cwd(), "web/index.html"), "utf8");

describe("official shadcn base-nova sizing parity", () => {
  it("omits mobile text-scale root scaling and coarse-pointer 44px control inflation", () => {
    expect(indexHtml).not.toMatch(/name="text-scale"/i);
    expect(primitivesCss).not.toContain("@media (pointer: coarse)");
    expect(primitivesCss).not.toContain("touch-icon");
    expect(stylesCss).not.toMatch(/min-height:\s*44px/);
    expect(checkoutCss).not.toMatch(/min-height:\s*(44px|2\.75rem)/);
  });

  it("keeps button and icon button sizes aligned to official base-nova tokens", () => {
    render(<>
      <Button variant="outline">筛选</Button>
      <Button size="sm">较小</Button>
      <Button size="lg">较大</Button>
      <Button size="icon-sm" aria-label="关闭">×</Button>
    </>);
    expect(screen.getByRole("button", { name: "筛选" })).toHaveClass("min-h-8");
    expect(screen.getByRole("button", { name: "较小" })).toHaveClass("min-h-7");
    expect(screen.getByRole("button", { name: "较大" })).toHaveClass("min-h-9");
    const icon = screen.getByRole("button", { name: "关闭" });
    expect(icon).toHaveClass("size-7");
    expect(icon).not.toHaveClass("touch-icon");
  });

  it("keeps inputs, input groups, tabs, toggles, and menus at official base-nova heights", async () => {
    const { container } = render(<>
      <Input aria-label="普通输入框" />
      <InputGroup>
        <InputGroupInput aria-label="管理员密码" type="password" />
        <InputGroupAddon align="inline-end">
          <InputGroupButton aria-label="显示密码">显示</InputGroupButton>
          <InputGroupButton size="icon-xs" aria-label="清除输入">×</InputGroupButton>
        </InputGroupAddon>
      </InputGroup>
      <Switch aria-label="接收新订单" />
      <InputGroup>
        <InputGroupTextarea aria-label="备注" rows={4} />
        <InputGroupAddon align="block-end">补充说明</InputGroupAddon>
      </InputGroup>
      <Tabs defaultValue="all">
        <TabsList aria-label="记录类型">
          <TabsTrigger value="all">全部</TabsTrigger>
          <TabsTrigger value="open">待处理</TabsTrigger>
        </TabsList>
      </Tabs>
      <Toggle aria-label="独立开关">切换</Toggle>
      <ToggleGroup spacing={0} variant="outline" aria-label="连体选项" defaultValue={["c"]}>
        <ToggleGroupItem value="c">第三项</ToggleGroupItem>
        <ToggleGroupItem value="d">第四项</ToggleGroupItem>
      </ToggleGroup>
      <DropdownMenu defaultOpen>
        <DropdownMenuTrigger render={<Button variant="outline" />}>显示列</DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuGroup>
            <DropdownMenuItem>普通操作</DropdownMenuItem>
            <DropdownMenuCheckboxItem defaultChecked>实收金额</DropdownMenuCheckboxItem>
          </DropdownMenuGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    </>);

    expect(screen.getByLabelText("普通输入框")).toHaveClass("h-8", "text-base", "md:text-sm");
    expect(container.querySelector('[data-slot="input-group"]')).toHaveClass("h-8");
    const groupedInput = screen.getByLabelText("管理员密码");
    expect(groupedInput).toHaveClass("h-full", "py-0.5");
    expect(groupedInput).not.toHaveClass("h-8");
    const textAction = screen.getByRole("button", { name: "显示密码" });
    expect(textAction).toHaveClass("h-6", "min-h-0", "py-0");
    expect(textAction).not.toHaveClass("min-h-8");
    const iconAction = screen.getByRole("button", { name: "清除输入" });
    expect(iconAction).toHaveClass("size-6", "min-h-0", "p-0");
    expect(iconAction).not.toHaveClass("min-h-8");
    const switchRoot = screen.getByRole("switch", { name: "接收新订单" });
    expect(switchRoot).toHaveClass("after:-inset-x-2", "after:-inset-y-2");
    expect(switchRoot.querySelector('[data-slot="switch-thumb"]')).toHaveClass("aspect-square", "h-full");
    expect(screen.getByRole("tablist")).toHaveClass("p-[3px]", "group-data-horizontal/tabs:min-h-8");
    expect(screen.getByRole("button", { name: "独立开关" })).toHaveClass("min-h-8");
    expect(screen.getByRole("button", { name: "第三项" })).toHaveClass("min-h-8");
    expect(await screen.findByRole("menuitem", { name: "普通操作" })).toHaveClass("py-1", "text-sm");
    expect(await screen.findByRole("menuitemcheckbox", { name: "实收金额" })).toHaveClass("py-1", "text-sm");
  });
});
