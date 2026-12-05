import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { StickyDirtyBar, useFormSaveShortcut } from "@/components/admin/sticky-dirty-bar";

function ShortcutHarness({ enabled, onSave }: { enabled: boolean; onSave: () => void }) {
  useFormSaveShortcut(enabled, onSave);
  return <div>form</div>;
}

describe("StickyDirtyBar", () => {
  it("renders only when dirty, syncs root data-dirty-bar attribute, and handles actions", () => {
    const onReset = vi.fn();
    const onSave = vi.fn();
    const { rerender, unmount } = render(
      <StickyDirtyBar dirty={false} onReset={onReset} onSave={onSave} />,
    );

    expect(screen.queryByRole("region", { name: "未保存更改操作栏" })).not.toBeInTheDocument();
    expect(document.documentElement.dataset.dirtyBar).toBeUndefined();

    rerender(<StickyDirtyBar dirty onReset={onReset} onSave={onSave} saveLabel="保存配置" />);
    expect(screen.getByRole("region", { name: "未保存更改操作栏" })).toBeInTheDocument();
    expect(document.documentElement.dataset.dirtyBar).toBe("true");

    fireEvent.click(screen.getByRole("button", { name: "撤销" }));
    expect(onReset).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "保存配置" }));
    expect(onSave).toHaveBeenCalledTimes(1);

    rerender(<StickyDirtyBar dirty pending onReset={onReset} onSave={onSave} />);
    expect(screen.getByRole("button", { name: "正在保存…" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "撤销" })).toBeDisabled();

    unmount();
    expect(document.documentElement.dataset.dirtyBar).toBeUndefined();
  });
});

describe("useFormSaveShortcut", () => {
  it("fires on Ctrl+S when enabled and suppresses when an alertdialog is open", () => {
    const onSave = vi.fn();
    const { rerender } = render(
      <div>
        <ShortcutHarness enabled onSave={onSave} />
      </div>,
    );

    fireEvent.keyDown(window, { key: "s", ctrlKey: true });
    expect(onSave).toHaveBeenCalledTimes(1);

    rerender(
      <div>
        <ShortcutHarness enabled onSave={onSave} />
        <div role="alertdialog">确认弹窗</div>
      </div>,
    );
    fireEvent.keyDown(window, { key: "s", ctrlKey: true });
    expect(onSave).toHaveBeenCalledTimes(1);

    rerender(
      <div>
        <ShortcutHarness enabled={false} onSave={onSave} />
      </div>,
    );
    fireEvent.keyDown(window, { key: "s", ctrlKey: true });
    expect(onSave).toHaveBeenCalledTimes(1);
  });
});
