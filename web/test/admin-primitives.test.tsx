import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { TooltipProvider } from "@/components/ui/tooltip";
import { MetaRow, shouldIgnoreRowClick } from "@/components/admin/page-shell";
import {
  DeliveryStatusPill,
  OrderStatusPill,
  StatusPill,
  WorkItemTypePill,
} from "@/components/admin/status-pill";

describe("admin status pills", () => {
  it("prevents StatusPill from shrinking or wrapping", () => {
    render(<StatusPill tone="success">接单中</StatusPill>);
    const pill = screen.getByText("接单中").closest('[data-slot="badge"]');
    expect(pill).toHaveClass("shrink-0", "whitespace-nowrap");
  });

  it("localizes OrderStatusPill states including CLOSED and refund mark", () => {
    const { rerender } = render(
      <OrderStatusPill paymentStatus="UNPAID" checkoutStatus="CLOSED" />,
    );
    expect(screen.getByText("已关闭")).toBeInTheDocument();
    expect(screen.queryByText("CLOSED")).not.toBeInTheDocument();

    rerender(
      <OrderStatusPill paymentStatus="CONFIRMED" checkoutStatus="CLOSED" refundMarked />,
    );
    expect(screen.getByText("已确认收款")).toBeInTheDocument();
    expect(screen.getByText("已标退款")).toBeInTheDocument();

    rerender(<OrderStatusPill paymentStatus="DISPUTED" checkoutStatus="CLOSED" />);
    expect(screen.getByText("人工核对中")).toBeInTheDocument();

    rerender(<OrderStatusPill paymentStatus="UNPAID" checkoutStatus="OPEN" />);
    expect(screen.getByText("待买家付款")).toBeInTheDocument();

    rerender(<OrderStatusPill paymentStatus="UNPAID" checkoutStatus="EXPIRED" />);
    expect(screen.getByText("超时未付")).toBeInTheDocument();
  });

  it("renders DeliveryStatusPill and WorkItemTypePill labels", () => {
    render(
      <div>
        <DeliveryStatusPill status="ACKNOWLEDGED" />
        <DeliveryStatusPill status="DEAD_LETTER" />
        <DeliveryStatusPill status="RETRY_WAIT" confirmationRevoked />
        <WorkItemTypePill type="FINANCIAL_EXCEPTION" />
        <WorkItemTypePill type="LEDGER_CONFLICT" />
        <WorkItemTypePill type="NOTIFICATION_FAILURE" />
      </div>,
    );
    expect(screen.getByText("已送达")).toBeInTheDocument();
    expect(screen.getByText("死信失败")).toBeInTheDocument();
    expect(screen.getByText("原收款已撤销")).toBeInTheDocument();
    expect(screen.getByText("账务异常")).toBeInTheDocument();
    expect(screen.getByText("账本冲突")).toBeInTheDocument();
    expect(screen.getByText("回调失败")).toBeInTheDocument();
  });
});

describe("MetaRow", () => {
  it("supports single-line mono truncation with copy action and stacked multiline prose", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });

    render(
      <TooltipProvider>
        <MetaRow
          label="订单号"
          value="702b5839-d705-4d38-8147-b5fd64737052"
          mono
          copyValue="702b5839-d705-4d38-8147-b5fd64737052"
        />
        <MetaRow
          label="订单备注"
          value="授权可用于两台个人设备；付款后请在订单页下载安装包。"
          multiline
        />
      </TooltipProvider>,
    );

    const copyButton = screen.getByRole("button", {
      name: /702b5839-d705-4d38-8147-b5fd64737052.*复制订单号/,
    });
    expect(copyButton).toHaveTextContent("702b5839-d705-4d38-8147-b5fd64737052");
    const copyIcon = copyButton.querySelector("svg");
    expect(copyIcon).not.toBeNull();
    expect(copyIcon).toHaveAttribute("aria-hidden", "true");
    fireEvent.click(copyButton);
    expect(writeText).toHaveBeenCalledWith("702b5839-d705-4d38-8147-b5fd64737052");

    const note = screen.getByText("授权可用于两台个人设备；付款后请在订单页下载安装包。");
    expect(note).toHaveClass("text-left");
  });
});

describe("shouldIgnoreRowClick", () => {
  it("ignores clicks on interactive descendants and modifier keys, allows plain cell clicks", () => {
    const rowHandler = vi.fn();
    render(
      <table>
        <tbody>
          <tr
            onClick={(event) => {
              if (!shouldIgnoreRowClick(event)) rowHandler();
            }}
          >
            <td>
              <span>普通文本</span>
              <a href="/orders/1" onClick={(e) => e.preventDefault()}>
                订单链接
              </a>
              <button type="button">操作</button>
              <div role="checkbox" aria-checked="false">
                勾选
              </div>
            </td>
          </tr>
        </tbody>
      </table>,
    );

    fireEvent.click(screen.getByText("订单链接"));
    fireEvent.click(screen.getByRole("button", { name: "操作" }));
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(screen.getByText("普通文本"), { ctrlKey: true });
    fireEvent.click(screen.getByText("普通文本"), { metaKey: true });
    expect(rowHandler).not.toHaveBeenCalled();

    fireEvent.click(screen.getByText("普通文本"));
    expect(rowHandler).toHaveBeenCalledTimes(1);
  });
});
