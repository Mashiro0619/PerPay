import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { OfficialUpdate } from "../src/api/client";
import { OfficialRelease } from "../src/features/system/official-release";

function release(version: string): OfficialUpdate {
  return {
    status: "update_available",
    current_version: "1.2.0",
    latest_version: version,
    release_url: `https://github.com/Mashiro0619/PerPay/releases/tag/v${version}`,
    published_at: "2026-10-01T00:00:00Z",
    checked_at: "2026-10-02T00:00:00Z",
  };
}

describe("official release notices", () => {
  it("shows explicit warnings before opening the command, even for the same major", async () => {
    const user = userEvent.setup();
    const update = { ...release("1.3.0"), breaking_changes: "旧格式已移除", upgrade_notes: "请先导出配置" };
    const { container, rerender } = render(<OfficialRelease release={update} canUpgrade />);
    expect(screen.getByText(update.breaking_changes)).toBeVisible();
    expect(screen.getByText(update.upgrade_notes)).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Docker 升级命令" }));
    expect(screen.queryByRole("button", { name: "复制" })).toBeNull();
    await user.click(screen.getByRole("checkbox", { name: /我已核对/ }));
    expect(screen.getByRole("button", { name: "复制" })).toBeVisible();
    const script = container.querySelector('[data-slot="code-block-content"]');
    expect(script).toHaveTextContent("version='1.3.0'");
    expect(script).not.toHaveTextContent(update.upgrade_notes);

    rerender(<OfficialRelease release={release("2.0.1")} canUpgrade />);
    expect(screen.getByText("跨主版本升级，可能不兼容")).toBeVisible();
    expect(screen.queryByText(update.breaking_changes)).toBeNull();
    await user.click(screen.getByRole("button", { name: "Docker 升级命令" }));
    expect(screen.getByRole("checkbox", { name: /我已核对/ })).not.toBeChecked();
    expect(container.querySelector('[data-slot="code-block-content"]')).toBeNull();
  });

  it("keeps ordinary updates simple and hides commands for stale results or invalid links", async () => {
    const user = userEvent.setup();
    const update = { ...release("1.2.1"), release_notes: "修复图表显示" };
    const { rerender } = render(<OfficialRelease release={update} canUpgrade />);
    await user.click(screen.getByRole("button", { name: "本次更新内容" }));
    expect(screen.getByText(update.release_notes)).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Docker 升级命令" }));
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.getByRole("button", { name: "复制" })).toBeVisible();
    rerender(<OfficialRelease release={update} canUpgrade={false} />);
    expect(screen.queryByRole("button", { name: "Docker 升级命令" })).toBeNull();
    rerender(<OfficialRelease release={{ ...update, release_url: "https://example.org/" }} canUpgrade />);
    expect(screen.getByRole("alert")).toHaveTextContent("版本信息无效");
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });
});
