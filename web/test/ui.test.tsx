import { StrictMode } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { describe, expect, it, vi } from "vitest";
import {
  queryClient,
  type AdminWorkItem,
  type WebhookAttemptOutcome,
} from "../src/api/client";
import { label } from "../src/lib/labels";
import { Alert, AlertDescription, AlertTitle } from "../src/components/ui/alert";
import { Button } from "../src/components/ui/button";
import { ButtonGroup } from "../src/components/ui/button-group";
import {
  CodeBlock,
  CodeBlockActions,
  CodeBlockContent,
  CodeBlockCopyButton,
  CodeBlockHeader,
  CodeBlockTitle,
} from "../src/components/ui/code-block";
import { Input } from "../src/components/ui/input";
import {
  Item,
  ItemContent,
  ItemGroup,
  ItemSeparator,
  ItemTitle,
} from "../src/components/ui/item";
import {
  Field,
  FieldLabel,
  FieldDescription,
  FieldError,
} from "../src/components/ui/field";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  DialogClose,
} from "../src/components/ui/dialog";
import { ReasonDialog } from "../src/components/ReasonDialog";
import { CopyValue } from "../src/components/copy-value";
import { WorkItemsTable } from "../src/components/work-items-table";
function DialogHarness() {
  return (
    <Dialog>
      <DialogTrigger render={<Button />}>打开确认</DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>确认操作</DialogTitle>
        </DialogHeader>
        <DialogClose render={<Button variant="outline" />}>取消</DialogClose>
      </DialogContent>
    </Dialog>
  );
}
describe("official field and dialog composition", () => {
  it("associates a field with its hint and error without nesting its auxiliary button in the label", () => {
    render(
      <Field data-invalid>
        <FieldLabel htmlFor="example-password">密码</FieldLabel>
        <Input
          id="example-password"
          aria-invalid
          aria-describedby="example-hint example-error"
        />
        <Button>显示</Button>
        <FieldDescription id="example-hint">至少 6 个字符</FieldDescription>
        <FieldError id="example-error">密码过短</FieldError>
      </Field>,
    );
    expect(
      screen.getByRole("textbox", { name: "密码" }),
    ).toHaveAccessibleDescription("至少 6 个字符 密码过短");
    expect(
      screen.getByRole("button", { name: "显示" }).closest("label"),
    ).toBeNull();
  });
  it("restores trigger focus on cancel in Strict Mode", async () => {
    const user = userEvent.setup();
    render(
      <StrictMode>
        <DialogHarness />
      </StrictMode>,
    );
    const trigger = screen.getByRole("button", { name: "打开确认" });
    await user.click(trigger);
    expect(
      await screen.findByRole("dialog", { name: "确认操作" }),
    ).toBeVisible();
    await user.click(screen.getByRole("button", { name: "取消" }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
    await waitFor(() => expect(trigger).toHaveFocus());
  });
  it("supports Escape using Base UI instead of a native dialog cancel event", async () => {
    const user = userEvent.setup();
    render(<DialogHarness />);
    const trigger = screen.getByRole("button", { name: "打开确认" });
    await user.click(trigger);
    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
    expect(trigger).toHaveFocus();
  });
  it("keeps a financial confirmation open and prevents another submit while pending", async () => {
    const close = vi.fn();
    const execute = vi.fn(() => new Promise<void>(() => {}));
    const user = userEvent.setup();
    render(
      <QueryClientProvider client={queryClient}>
        <ReasonDialog
          title="正在确认"
          description="确认后保存"
          action="确认"
          execute={execute}
          onClose={close}
          onSuccess={vi.fn()}
        />
      </QueryClientProvider>,
    );
    await user.type(screen.getByLabelText("操作理由"), "已核对");
    await user.click(screen.getByRole("button", { name: /^确认$/ }));
    await user.keyboard("{Escape}");
    expect(close).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog")).toBeVisible();
    expect(screen.getByRole("button", { name: /^确认$/ })).toBeDisabled();
    fireEvent.submit(screen.getByLabelText("操作理由").closest("form")!);
    expect(execute).toHaveBeenCalledOnce();
  });
});
const workItem: AdminWorkItem = {
  type: "FINANCIAL_EXCEPTION",
  status: "OPEN",
  exception_type: "UNMATCHED_CREDIT",
  candidate_id: null,
  resource_id: "00000000-0000-4000-8000-000000000001",
  provider_account_key: "synthetic-account",
  order_id: null,
  ledger_entry_id: null,
  created_at: "2026-09-06T12:00:00Z",
  actionable_at: "2026-09-06T12:00:00Z",
  ignored_at: null,
  ignored_by: null,
  ended: false,
  detail_url:
    "/api/admin/v1/reconciliation/exceptions/00000000-0000-4000-8000-000000000001",
};
describe("work item table", () => {
  it.each([
    ["RETRY_WAIT", "warning"],
    ["DEAD_LETTER", "destructive"],
  ] as const)("distinguishes notification retries from terminal failures (%s)", (status, tone) => {
    const notification: AdminWorkItem = {
      ...workItem,
      type: "NOTIFICATION_FAILURE",
      status,
      event_type: "PAYMENT_CONFIRMED",
      attempt_count: 1,
      next_attempt_at: status === "RETRY_WAIT" ? workItem.created_at : null,
      last_error_code: null,
      dead_lettered_at: status === "DEAD_LETTER" ? workItem.created_at : null,
      updated_at: workItem.created_at,
    };
    render(<MemoryRouter><WorkItemsTable items={[notification]} /></MemoryRouter>);
    expect(screen.getByText("通知失败")).toHaveAttribute("data-variant", tone);
    expect(screen.getByRole("link")).toHaveAttribute("href", "/notifications/" + notification.resource_id);
  });
  it("keeps a real link to the original financial record", () => {
    render(
      <MemoryRouter>
        <WorkItemsTable items={[workItem]} />
      </MemoryRouter>,
    );
    expect(screen.getByRole("table")).toBeVisible();
    expect(
      screen.getByRole("link", { name: "收入尚未匹配订单" }),
    ).toHaveAttribute(
      "href",
      "/reconciliation/exceptions/" + workItem.resource_id,
    );
  });
  it("uses the official lightweight empty state", () => {
    render(<WorkItemsTable items={[]} />);
    expect(
      screen.getByRole("heading", { name: "暂无待处理提醒" }),
    ).toBeVisible();
  });
});
const attemptLabels: Record<WebhookAttemptOutcome, string> = {
  STARTED: "发送已开始",
  ACKNOWLEDGED: "通知已确认",
  RETRYABLE_FAILURE: "发送失败（可重试错误）",
  PERMANENT_FAILURE: "发送失败（不可重试错误）",
  OUTCOME_UNKNOWN: "发送结果未知",
};

describe("notification attempt labels", () => {
  it.each(Object.entries(attemptLabels))(
    "explains %s in Chinese",
    (outcome, expected) => {
      expect(label(outcome)).toBe(expected);
    },
  );
});

const syntheticPem =
  "-----BEGIN PRIVATE KEY-----\r\n" +
  "synthetic-content-not-a-real-key".repeat(12) +
  "\r\n-----END PRIVATE KEY-----\r\n";
describe("copyable secret content", () => {
  it.each([true, false])(
    "uses a selectable readonly control and copies exact bytes (secret=%s)",
    async (secret) => {
      const user = userEvent.setup();
      const copy = vi
        .spyOn(navigator.clipboard, "writeText")
        .mockResolvedValue();
      render(
        <CopyValue value={syntheticPem} label="复制测试密钥" secret={secret} />,
      );
      const content = screen.getByRole("textbox", {
        name: secret ? "密钥内容" : "可复制内容",
      });
      expect(content).toHaveAttribute("readonly");
      expect(content).toHaveValue(syntheticPem.replaceAll("\r\n", "\n"));
      expect(within(content).queryByRole("button")).not.toBeInTheDocument();
      await user.click(screen.getByRole("button", { name: "复制测试密钥" }));
      expect(copy).toHaveBeenCalledExactlyOnceWith(syntheticPem);
      expect(screen.getByRole("status")).toHaveTextContent("已复制");
    },
  );
  it("keeps a short value selectable when clipboard access fails", async () => {
    const user = userEvent.setup();
    vi.spyOn(navigator.clipboard, "writeText").mockRejectedValue(
      new Error("unavailable"),
    );
    render(<CopyValue value="short-identifier" label="复制编号" />);
    await user.click(screen.getByRole("button", { name: "复制编号" }));
    await waitFor(() =>
      expect(screen.getByRole("status")).toHaveTextContent(
        "复制失败，请选中文本手动复制。",
      ),
    );
    expect(screen.getByText("short-identifier")).toBeVisible();
  });
});

describe("official shadcn alignment contracts", () => {
  it("reserves default role=alert for destructive Alert while keeping static semantic variants non-assertive", () => {
    render(
      <>
        <Alert variant="destructive"><AlertTitle>请求失败</AlertTitle></Alert>
        <Alert variant="danger"><AlertDescription>静态危险提示</AlertDescription></Alert>
        <Alert variant="warning"><AlertDescription>静态提醒</AlertDescription></Alert>
        <Alert variant="success"><AlertDescription>静态成功提示</AlertDescription></Alert>
      </>,
    );
    const alerts = screen.getAllByRole("alert");
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toHaveTextContent("请求失败");
  });

  it("assigns listitem only inside ItemGroup and keeps ItemSeparator decorative", () => {
    render(
      <>
        <ItemGroup aria-label="示例列表">
          <Item><ItemContent><ItemTitle>第一项</ItemTitle></ItemContent></Item>
          <ItemSeparator />
          <Item><ItemContent><ItemTitle>第二项</ItemTitle></ItemContent></Item>
        </ItemGroup>
        <Item data-testid="standalone-item"><ItemContent><ItemTitle>独立项</ItemTitle></ItemContent></Item>
      </>,
    );
    const list = screen.getByRole("list", { name: "示例列表" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(2);
    expect(within(list).queryByRole("separator")).not.toBeInTheDocument();
    expect(screen.getByTestId("standalone-item")).not.toHaveAttribute("role", "listitem");
  });

  it("renders CodeBlock without inline styles by default and reports clipboard success and failure", async () => {
    const user = userEvent.setup();
    const writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValueOnce().mockRejectedValueOnce(new Error("denied"));
    render(
      <CodeBlock size="sm">
        <CodeBlockHeader>
          <CodeBlockTitle>JSON</CodeBlockTitle>
          <CodeBlockActions>
            <CodeBlockCopyButton value='{"ok":true}' label="复制示例 JSON" />
          </CodeBlockActions>
        </CodeBlockHeader>
        <CodeBlockContent wrap aria-label="示例 JSON" role="region">
          {'{"ok":true}'}
        </CodeBlockContent>
      </CodeBlock>,
    );
    const region = screen.getByRole("region", { name: "示例 JSON" });
    expect(region).not.toHaveAttribute("style");

    const copyButton = screen.getByRole("button", { name: "复制示例 JSON" });
    await user.click(copyButton);
    expect(writeText).toHaveBeenCalledWith('{"ok":true}');
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("已复制"));

    await user.click(screen.getByRole("button", { name: "已复制" }));
    await waitFor(() =>
      expect(screen.getByRole("status")).toHaveTextContent("复制失败，请选中文本手动复制。"),
    );
  });

  it("groups adjacent actions inside ButtonGroup with role=group", () => {
    render(
      <ButtonGroup aria-label="记录操作">
        <Button variant="outline" size="sm">查看</Button>
        <Button variant="outline" size="sm">更换</Button>
      </ButtonGroup>,
    );
    const group = screen.getByRole("group", { name: "记录操作" });
    expect(within(group).getAllByRole("button")).toHaveLength(2);
  });
});
