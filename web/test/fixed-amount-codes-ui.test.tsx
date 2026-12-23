import { QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, queryClient, type AlipayAccount } from "../src/api/client";
import * as alipayLaunch from "../src/checkout/alipay-launch";
import { CheckoutApp } from "../src/checkout/CheckoutApp";
import { AccountsPage } from "../src/pages/accounts-page";
import { AccountDetailPage } from "../src/pages/account-detail-page";
import type { ResolvedCheckoutLocale } from "../../src/shared/checkout-i18n";
import type { CheckoutInitial, CheckoutViewOrder } from "../../src/shared/checkout-view";
import { alipayAccount as baseAccount } from "./fixtures";

const mockAuth = vi.hoisted(() => ({ demoReadOnly: false }));
const mockDecodeQrImage = vi.hoisted(() =>
  vi.fn<(file: File, signal: AbortSignal) => Promise<string>>(),
);

vi.mock("../src/qr-image", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/qr-image")>();
  return { ...actual, decodeQrImage: mockDecodeQrImage };
});

const mockWorkspace = vi.hoisted(() => ({
  status: {
    ledger: { in_flight: false, manual_scan: null as null | Record<string, unknown> },
    webhook: {
      pending_deliveries: 0,
      queued_deliveries: 0,
      leased_deliveries: 0,
      retry_wait_deliveries: 0,
      dead_letters: 0,
    },
    reconciliation: { pending_orders: 0, unpaid_orders: 0 },
  },
}));

vi.mock("../src/context/auth", () => ({
  useAuth: () => ({ demoReadOnly: mockAuth.demoReadOnly }),
}));

vi.mock("../src/context/workspace", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/context/workspace")>();
  return {
    ...actual,
    useWorkspace: () => ({ status: mockWorkspace.status }),
  };
});

vi.mock("../src/context/drafts", () => ({
  useDraftNavigation: () => ({ allowNextNavigation: vi.fn() }),
  useRegisterDraft: () => undefined,
}));

afterEach(() => {
  mockAuth.demoReadOnly = false;
  vi.useRealTimers();
});

// ---------------------------------------------------------------------------
// CheckoutApp: fixed-amount code guidance, locale copy and standee footer
// ---------------------------------------------------------------------------

const checkoutEpoch = Date.UTC(2026, 9, 27, 2);
const fixedAmountDisplay = "¥9.90";

function makeCheckoutInitial(options: {
  locale?: ResolvedCheckoutLocale;
  fixedAmount?: boolean;
  withLaunch?: boolean;
  standee?: boolean;
} = {}): CheckoutInitial {
  const {
    locale = "zh-CN",
    fixedAmount,
    withLaunch = true,
    standee = true,
  } = options;
  const order: CheckoutViewOrder = {
    display: {
      name: "星河商店",
      help_url: null,
      show_product_name: true,
      show_merchant_order_no: true,
      show_countdown: true,
      show_amount_adjustment: true,
      show_alipay_launch: withLaunch,
      show_theme_toggle: false,
      qr_frame_style: standee ? "standee" : "minimal",
    },
    merchant_order_no: "FIXED-AMOUNT-990",
    product_name: "固定金额测试商品",
    requested_amount_cents: 990,
    currency: "CNY",
    return_url: null,
    payment_instructions: {
      payable_amount_cents: 990,
      currency: "CNY",
      ...(withLaunch ? { collection_code_payload: "https://qr.alipay.com/fixed-990" } : {}),
      ...(fixedAmount === undefined ? {} : { fixed_amount_code: fixedAmount }),
    },
    checkout: {
      status: "OPEN",
      expires_at: new Date(checkoutEpoch + 60_000).toISOString(),
      closed_at: null,
    },
    payment: { status: "UNPAID", basis: "NONE", received_amount_cents: null },
    refund: { status: "NONE" },
  };
  return {
    serverTime: checkoutEpoch,
    apiUrl: "/api/public/v1/checkouts/pct1_fixed_amount",
    qrUrl: "/api/public/v1/checkouts/pct1_fixed_amount/qr.svg",
    qrAvailable: true,
    alipayLaunchAvailable: withLaunch,
    initialError: null,
    resolvedLocale: locale,
    checkout: order,
  };
}

const checkoutCopyCases: ReadonlyArray<{
  locale: ResolvedCheckoutLocale;
  fixedBadge: string;
  fixedDesktop: string;
  fixedMobileLaunch: string;
  fixedMobileScan: string;
  fixedStandeeFooter: string;
  generalDesktop: string;
  generalMobileLaunch: string;
  generalMobileScan: string;
  generalStandeeFooter: string;
}> = [
  {
    locale: "zh-CN",
    fixedBadge: "已预设金额 · 扫码直付",
    fixedDesktop: `打开支付宝「扫一扫」，已预设金额 ${fixedAmountDisplay}，核对后直接付款。`,
    fixedMobileLaunch: `点「打开支付宝」或扫码，已预设 ${fixedAmountDisplay} 直接付款`,
    fixedMobileScan: `保存二维码后用支付宝扫一扫，已预设 ${fixedAmountDisplay} 直接付款`,
    fixedStandeeFooter: "已预设应付金额 · 扫码核对直付",
    generalDesktop: `打开支付宝「扫一扫」，严格按 ${fixedAmountDisplay} 付款，切勿修改金额。`,
    generalMobileLaunch: `点「打开支付宝」或扫码，严格按 ${fixedAmountDisplay} 付款`,
    generalMobileScan: `保存二维码后用支付宝扫一扫，严格按 ${fixedAmountDisplay} 付款`,
    generalStandeeFooter: "请按页面应付金额准确支付",
  },
  {
    locale: "zh-TW",
    fixedBadge: "已預設金額 · 掃碼直付",
    fixedDesktop: `開啟支付寶「掃一掃」，已預設金額 ${fixedAmountDisplay}，核對後直接付款。`,
    fixedMobileLaunch: `點「開啟支付寶」或掃碼，已預設 ${fixedAmountDisplay} 直接付款`,
    fixedMobileScan: `儲存 QR Code 後用支付寶掃一掃，已預設 ${fixedAmountDisplay} 直接付款`,
    fixedStandeeFooter: "已預設應付金額 · 掃碼核對直付",
    generalDesktop: `開啟支付寶「掃一掃」，嚴格按 ${fixedAmountDisplay} 付款，切勿修改金額。`,
    generalMobileLaunch: `點「開啟支付寶」或掃碼，嚴格按 ${fixedAmountDisplay} 付款`,
    generalMobileScan: `儲存 QR Code 後用支付寶掃一掃，嚴格按 ${fixedAmountDisplay} 付款`,
    generalStandeeFooter: "請按頁面應付金額準確支付",
  },
  {
    locale: "en",
    fixedBadge: "Preset amount · scan & pay",
    fixedDesktop: `Open Alipay Scan. Amount ${fixedAmountDisplay} is preset — verify and pay.`,
    fixedMobileLaunch: `Tap "Open Alipay" or scan to pay preset ${fixedAmountDisplay}.`,
    fixedMobileScan: `Save the QR code and scan in Alipay to pay preset ${fixedAmountDisplay}.`,
    fixedStandeeFooter: "Amount preset in QR · verify & pay",
    generalDesktop: `Open Alipay Scan and pay the exact amount ${fixedAmountDisplay}. Do not alter the amount.`,
    generalMobileLaunch: `Tap "Open Alipay" or scan to pay the exact amount ${fixedAmountDisplay}.`,
    generalMobileScan: `Save the QR code and scan in Alipay for the exact amount ${fixedAmountDisplay}.`,
    generalStandeeFooter: "Pay the exact amount shown above",
  },
];

describe("CheckoutApp fixed-amount code presentation", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(checkoutEpoch);
    vi.stubGlobal("innerWidth", 320);
    vi.spyOn(document, "hidden", "get").mockReturnValue(false);
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(JSON.stringify({ data: makeCheckoutInitial().checkout }), {
          headers: { "content-type": "application/json" },
        }),
      ),
    );
  });

  it.each(checkoutCopyCases)(
    "shows the preset-amount badge, fixed guidance and standee footer in $locale when fixed_amount_code is true",
    (copy) => {
      render(<CheckoutApp initial={makeCheckoutInitial({ locale: copy.locale, fixedAmount: true })} />);

      const badge = document.querySelector("[data-checkout-fixed-amount-badge]");
      expect(badge).not.toBeNull();
      expect(badge).toHaveTextContent(copy.fixedBadge);

      const instructions = document.querySelector("[data-checkout-payment-instructions]");
      expect(instructions).not.toBeNull();
      expect(instructions).toHaveTextContent(copy.fixedDesktop);
      expect(instructions).toHaveTextContent(copy.fixedMobileLaunch);
      expect(instructions).not.toHaveTextContent(copy.generalDesktop);
      expect(instructions).not.toHaveTextContent(copy.generalMobileLaunch);

      const standeeFooter = document.querySelector(".checkout-qr-standee-foot");
      expect(standeeFooter).not.toBeNull();
      expect(standeeFooter).toHaveTextContent(copy.fixedStandeeFooter);
      expect(standeeFooter).not.toHaveTextContent(copy.generalStandeeFooter);
    },
  );

  it.each(checkoutCopyCases)(
    "uses the fixed-amount mobile scan guidance in $locale when direct Alipay launch is unavailable",
    (copy) => {
      render(
        <CheckoutApp
          initial={makeCheckoutInitial({
            locale: copy.locale,
            fixedAmount: true,
            withLaunch: false,
          })}
        />,
      );

      expect(document.querySelector("[data-checkout-fixed-amount-badge]")).toHaveTextContent(
        copy.fixedBadge,
      );
      const instructions = document.querySelector("[data-checkout-payment-instructions]");
      expect(instructions).not.toBeNull();
      expect(instructions).toHaveTextContent(copy.fixedMobileScan);
      expect(instructions).toHaveTextContent(copy.fixedDesktop);
      expect(instructions).not.toHaveTextContent(copy.generalMobileScan);
      expect(document.querySelector(".checkout-qr-standee-foot")).toHaveTextContent(
        copy.fixedStandeeFooter,
      );
    },
  );

  it.each([false, undefined] as const)(
    "keeps the general-code guidance and hides the fixed-amount badge when fixed_amount_code is %s",
    (fixedAmount) => {
      const copy = checkoutCopyCases[0]!;
      render(
        <CheckoutApp
          initial={makeCheckoutInitial({ locale: copy.locale, fixedAmount, standee: true })}
        />,
      );

      expect(document.querySelector("[data-checkout-fixed-amount-badge]")).toBeNull();
      const instructions = document.querySelector("[data-checkout-payment-instructions]");
      expect(instructions).not.toBeNull();
      expect(instructions).toHaveTextContent(copy.generalDesktop);
      expect(instructions).toHaveTextContent(copy.generalMobileLaunch);
      expect(instructions).not.toHaveTextContent(copy.fixedDesktop);
      expect(instructions).not.toHaveTextContent(copy.fixedMobileLaunch);

      const standeeFooter = document.querySelector(".checkout-qr-standee-foot");
      expect(standeeFooter).not.toBeNull();
      expect(standeeFooter).toHaveTextContent(copy.generalStandeeFooter);
      expect(standeeFooter).not.toHaveTextContent(copy.fixedStandeeFooter);
    },
  );

  it("does not copy to clipboard and shows the preset-amount hint for a deferred fixed-amount launch", async () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    const navigateSpy = vi
      .spyOn(alipayLaunch, "navigateToAlipayScheme")
      .mockImplementation(() => undefined);

    const initial = makeCheckoutInitial({ fixedAmount: true });
    initial.checkout!.payment_instructions = {
      payable_amount_cents: 990,
      currency: "CNY",
      fixed_amount_code: true,
    };
    let finishFetch!: (response: Response) => void;
    vi.stubGlobal(
      "fetch",
      vi.fn(
        () =>
          new Promise<Response>((resolve) => {
            finishFetch = resolve;
          }),
      ),
    );

    render(<CheckoutApp initial={initial} />);
    const launch = screen.getByRole("button", { name: "打开支付宝" });
    await act(async () => {
      launch.click();
      await Promise.resolve();
    });
    expect(writeText).not.toHaveBeenCalled();
    expect(launch).toBeDisabled();

    const latest = makeCheckoutInitial({ fixedAmount: true }).checkout!;
    await act(async () => {
      finishFetch(
        new Response(JSON.stringify({ data: latest }), {
          headers: { "content-type": "application/json" },
        }),
      );
      for (let index = 0; index < 8; index += 1) await Promise.resolve();
    });

    expect(navigateSpy).toHaveBeenCalled();
    expect(writeText).not.toHaveBeenCalled();
    expect(document.querySelector("[data-checkout-action-feedback]")).toHaveTextContent(
      "正在打开支付宝，确认 ¥9.90 后直接付款；如未自动跳转，请保存二维码后扫码。",
    );
  });
});

// ---------------------------------------------------------------------------
// AccountDetailPage: fixed-amount codes management
// ---------------------------------------------------------------------------

function makeAccount(overrides: Partial<AlipayAccount> = {}): AlipayAccount {
  return {
    ...baseAccount,
    id: "acc_fixed_codes",
    revision: 1,
    name: "固定金额测试账号",
    code_payload: "https://qr.alipay.com/general-main",
    fixed_amount_codes: [],
    configured: true,
    application_public_key: "synthetic-application-public-key",
    application_key_fingerprint: "b".repeat(64),
    ...overrides,
  };
}

function mockAccountRead(account: AlipayAccount) {
  vi.spyOn(api, "getAlipayAccount").mockResolvedValue({
    data: { data: account },
    error: undefined,
    response: Response.json({}),
  } as never);
}

function renderAccountDetail(accountId: string) {
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[`/accounts/${accountId}`]}>
        <Routes>
          <Route path="/accounts/:accountId" element={<AccountDetailPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

function getDirtyBar() {
  return document.querySelector<HTMLElement>('[data-slot="dirty-bar"]');
}

function expectDirtyBarOpen() {
  expect(getDirtyBar()).not.toBeNull();
  expect(getDirtyBar()).toHaveAttribute("data-state", "open");
  expect(getDirtyBar()).not.toHaveAttribute("aria-hidden", "true");
}

async function waitForDirtyBarHidden() {
  await waitFor(() => {
    expect(getDirtyBar()).toBeNull();
  });
}

async function addFixedRow(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: "添加固额码" }));
}

describe("AccountDetailPage fixed-amount codes", () => {
  it("loads existing fixed_amount_codes sorted by amount ascending", async () => {
    const account = makeAccount({
      fixed_amount_codes: [
        { amount_cents: 5000, code_payload: "https://qr.alipay.com/fixed-5000" },
        { amount_cents: 990, code_payload: "https://qr.alipay.com/fixed-990" },
      ],
    });
    mockAccountRead(account);

    renderAccountDetail(account.id);

    await screen.findByLabelText("备注名称");
    await waitFor(() => {
      expect(document.querySelectorAll("[data-fixed-amount-code-row]")).toHaveLength(2);
    });

    expect(screen.getByText("已配置 2 / 100 个")).toBeVisible();
    expect(screen.getByLabelText("第 1 个固定金额（元）")).toHaveValue("9.90");
    expect(screen.getByLabelText("第 1 个固额收款码链接")).toHaveValue(
      "https://qr.alipay.com/fixed-990",
    );
    expect(screen.getByLabelText("第 2 个固定金额（元）")).toHaveValue("50.00");
    expect(screen.getByLabelText("第 2 个固额收款码链接")).toHaveValue(
      "https://qr.alipay.com/fixed-5000",
    );
    expect(getDirtyBar()).toBeNull();
  });

  it("marks add/edit/delete as dirty and submits a canonically sorted fixed_amount_codes array on save", async () => {
    const user = userEvent.setup();
    const existingCodes = [
      { amount_cents: 2000, code_payload: "https://qr.alipay.com/fixed-2000" },
      { amount_cents: 5000, code_payload: "https://qr.alipay.com/fixed-5000" },
    ];
    const account = makeAccount({ fixed_amount_codes: existingCodes });
    mockAccountRead(account);

    const updateSpy = vi.spyOn(api, "updateAlipayAccount").mockImplementation(async (args) => {
      const body = args?.body as {
        name: string;
        enabled: boolean;
        code_payload: string | null;
        fixed_amount_codes?: Array<{ amount_cents: number; code_payload: string }>;
        platform_public_key?: string | null;
      };
      return {
        data: {
          data: makeAccount({
            revision: 2,
            name: body.name,
            enabled: body.enabled,
            code_payload: body.code_payload,
            fixed_amount_codes: body.fixed_amount_codes ?? [],
            platform_public_key: body.platform_public_key ?? null,
          }),
        },
        error: undefined,
        response: Response.json({}),
      } as never;
    });

    renderAccountDetail(account.id);
    await screen.findByLabelText("备注名称");
    await waitFor(() => {
      expect(document.querySelectorAll("[data-fixed-amount-code-row]")).toHaveLength(2);
    });

    // Delete triggers the DirtyBar.
    await user.click(screen.getByRole("button", { name: "移除第 2 个固定金额收款码" }));
    expect(document.querySelectorAll("[data-fixed-amount-code-row]")).toHaveLength(1);
    expectDirtyBarOpen();

    // Reset restores the loaded rows and clears dirty state.
    await user.click(screen.getByRole("button", { name: /^放弃$/ }));
    await waitForDirtyBarHidden();
    await waitFor(() => {
      expect(document.querySelectorAll("[data-fixed-amount-code-row]")).toHaveLength(2);
    });

    // Edit triggers the DirtyBar.
    const firstAmount = screen.getByLabelText("第 1 个固定金额（元）");
    await user.clear(firstAmount);
    await user.type(firstAmount, "12.30");
    expectDirtyBarOpen();

    // Add a third row with a smaller amount than the existing rows; submission must sort.
    await addFixedRow(user);
    expect(document.querySelectorAll("[data-fixed-amount-code-row]")).toHaveLength(3);
    expectDirtyBarOpen();
    const thirdAmount = screen.getByLabelText("第 3 个固定金额（元）");
    await user.type(thirdAmount, "5.00");
    const thirdPayload = screen.getByLabelText("第 3 个固额收款码链接");
    await user.type(thirdPayload, "https://qr.alipay.com/fixed-500");

    // Confirm the rows are still in draft order (unsorted) before saving.
    expect(screen.getByLabelText("第 1 个固定金额（元）")).toHaveValue("12.30");
    expect(screen.getByLabelText("第 2 个固定金额（元）")).toHaveValue("50.00");
    expect(screen.getByLabelText("第 3 个固定金额（元）")).toHaveValue("5.00");

    await user.click(screen.getByRole("button", { name: /保存更改/ }));

    await waitFor(() => expect(updateSpy).toHaveBeenCalledOnce());
    const [request] = updateSpy.mock.calls[0]!;
    expect(request.path).toEqual({ accountId: account.id });
    expect(request.body.revision).toBe(1);
    expect(request.body.name).toBe("固定金额测试账号");
    expect(request.body.code_payload).toBe("https://qr.alipay.com/general-main");
    expect(request.body.fixed_amount_codes).toEqual([
      { amount_cents: 500, code_payload: "https://qr.alipay.com/fixed-500" },
      { amount_cents: 1230, code_payload: "https://qr.alipay.com/fixed-2000" },
      { amount_cents: 5000, code_payload: "https://qr.alipay.com/fixed-5000" },
    ]);

    // Save success re-syncs from the returned account and dismisses the DirtyBar.
    await waitForDirtyBarHidden();
    expect(screen.getByText("已配置 3 / 100 个")).toBeVisible();
  });

  it.each([
    {
      name: "duplicate amounts",
      generalPayload: "https://qr.alipay.com/general-main",
      rows: [
        { amount: "8.80", payload: "https://qr.alipay.com/fixed-a" },
        { amount: "8.80", payload: "https://qr.alipay.com/fixed-b" },
      ],
      expectedError: "同一金额只能配置一个固定金额收款码。",
    },
    {
      name: "duplicate collection codes",
      generalPayload: "https://qr.alipay.com/general-main",
      rows: [
        { amount: "8.80", payload: "https://qr.alipay.com/fixed-shared" },
        { amount: "9.90", payload: "https://qr.alipay.com/fixed-shared?from=duplicate" },
      ],
      expectedError: "同一账号内不能重复使用同一个支付宝收款码。",
    },
    {
      name: "reusing the general collection code",
      generalPayload: "https://qr.alipay.com/general-main",
      rows: [
        { amount: "8.80", payload: "https://qr.alipay.com/general-main?from=fixed" },
      ],
      expectedError: "固定金额收款码不能与通用收款码使用同一个支付宝收款码。",
    },
  ])(
    "blocks saving and sends no request for $name",
    async ({ generalPayload, rows, expectedError }) => {
      const user = userEvent.setup();
      const account = makeAccount({ code_payload: generalPayload });
      mockAccountRead(account);
      const updateSpy = vi.spyOn(api, "updateAlipayAccount");

      renderAccountDetail(account.id);
      await screen.findByLabelText("备注名称");

      for (let index = 0; index < rows.length; index += 1) {
        await addFixedRow(user);
      }
      for (let index = 0; index < rows.length; index += 1) {
        const row = rows[index]!;
        await user.type(screen.getByLabelText(`第 ${index + 1} 个固定金额（元）`), row.amount);
        await user.type(
          screen.getByLabelText(`第 ${index + 1} 个固额收款码链接`),
          row.payload,
        );
      }

      await user.click(await screen.findByRole("button", { name: /保存更改/ }));

      const errors = await screen.findAllByText(expectedError);
      expect(errors.length).toBeGreaterThan(0);
      expect(updateSpy).not.toHaveBeenCalled();
      expect(document.querySelector("#ac-fixed-codes [data-slot='field-error']")).toHaveTextContent(
        expectedError,
      );
    },
  );

  it("shows a server-side 422 fields.fixed_amount_codes error in the fixed-amount section", async () => {
    const user = userEvent.setup();
    const account = makeAccount({ fixed_amount_codes: [] });
    mockAccountRead(account);
    const serverMessage = "固定金额收款码已用于“线下门店”。请更换收款码或收款账号。";
    const updateSpy = vi.spyOn(api, "updateAlipayAccount").mockResolvedValue({
      data: undefined,
      error: {
        error: {
          code: "settings_validation_failed",
          message: serverMessage,
          request_id: "test-422",
          fields: { fixed_amount_codes: serverMessage },
        },
      },
      response: new Response(null, { status: 422 }),
    } as never);

    renderAccountDetail(account.id);
    await screen.findByLabelText("备注名称");

    await addFixedRow(user);
    await user.type(screen.getByLabelText("第 1 个固定金额（元）"), "9.90");
    await user.type(
      screen.getByLabelText("第 1 个固额收款码链接"),
      "https://qr.alipay.com/fixed-990",
    );
    await user.click(await screen.findByRole("button", { name: /保存更改/ }));

    await waitFor(() => expect(updateSpy).toHaveBeenCalledOnce());
    const fixedSection = document.querySelector<HTMLElement>("#ac-fixed-codes");
    expect(fixedSection).not.toBeNull();
    const error = await within(fixedSection!).findByText(serverMessage);
    expect(error).toHaveAttribute("role", "alert");
    expect(error).toHaveAttribute("data-slot", "field-error");
    expect(screen.getAllByText(serverMessage).length).toBeGreaterThan(0);
  });

  it("hides add/delete/recognize controls and disables inputs in demoReadOnly mode", async () => {
    mockAuth.demoReadOnly = true;
    const account = makeAccount({
      fixed_amount_codes: [
        { amount_cents: 990, code_payload: "https://qr.alipay.com/fixed-990" },
      ],
    });
    mockAccountRead(account);

    renderAccountDetail(account.id);
    await screen.findByLabelText("备注名称");
    await waitFor(() => {
      expect(document.querySelectorAll("[data-fixed-amount-code-row]")).toHaveLength(1);
    });

    expect(screen.getByLabelText("第 1 个固定金额（元）")).toHaveValue("9.90");
    expect(screen.getByLabelText("第 1 个固定金额（元）")).toBeDisabled();
    expect(screen.getByLabelText("第 1 个固额收款码链接")).toBeDisabled();
    expect(screen.getByLabelText("备注名称")).toBeDisabled();
    expect(screen.getByLabelText("收款码链接")).toBeDisabled();

    expect(screen.queryByRole("button", { name: "添加固额码" })).toBeNull();
    expect(screen.queryByRole("button", { name: /从图片添加/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /移除第 1 个固定金额收款码/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /从图片识别第 1 个固额码/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /保存更改/ })).toBeNull();
  });
});

describe("AccountDetailPage fixed-amount code recognition safeguards", () => {
  beforeEach(() => {
    mockDecodeQrImage.mockReset();
  });

  function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((res) => {
      resolve = res;
    });
    return { promise, resolve };
  }

  it("disables save/add/edit during batch recognition and aborts pending recognition on reset", async () => {
    const user = userEvent.setup();
    const account = makeAccount({
      fixed_amount_codes: [
        { amount_cents: 990, code_payload: "https://qr.alipay.com/fixed-990" },
      ],
    });
    mockAccountRead(account);
    const pending = deferred<string>();
    const signals: AbortSignal[] = [];
    mockDecodeQrImage.mockImplementation((_file, signal) => {
      signals.push(signal);
      return pending.promise;
    });

    renderAccountDetail(account.id);
    await screen.findByLabelText("备注名称");
    await waitFor(() => {
      expect(document.querySelectorAll("[data-fixed-amount-code-row]")).toHaveLength(1);
    });

    const firstAmount = screen.getByLabelText("第 1 个固定金额（元）");
    await user.clear(firstAmount);
    await user.type(firstAmount, "12.30");
    expectDirtyBarOpen();
    expect(screen.getByRole("button", { name: /保存更改/ })).toBeEnabled();

    const batchInput = screen.getByLabelText("批量上传固定金额收款码图片") as HTMLInputElement;
    fireEvent.change(batchInput, {
      target: {
        files: [
          new File(["image"], "batch-1.png", { type: "image/png" }),
          new File(["image"], "batch-2.png", { type: "image/png" }),
        ],
      },
    });
    await waitFor(() => expect(signals).toHaveLength(1));

    expect(screen.getByRole("button", { name: /保存更改/ })).toBeDisabled();
    expect(screen.getByRole("button", { name: "添加固额码" })).toBeDisabled();
    expect(screen.getByLabelText("第 1 个固定金额（元）")).toBeDisabled();
    expect(screen.getByLabelText("第 1 个固额收款码链接")).toBeDisabled();
    expect(screen.getByRole("button", { name: "移除第 1 个固定金额收款码" })).toBeDisabled();

    await user.click(screen.getByRole("button", { name: /^放弃$/ }));
    expect(signals[0]?.aborted).toBe(true);
    await waitForDirtyBarHidden();
    expect(screen.getByLabelText("第 1 个固定金额（元）")).toHaveValue("9.90");
    expect(document.querySelectorAll("[data-fixed-amount-code-row]")).toHaveLength(1);

    await act(async () => {
      pending.resolve("https://qr.alipay.com/batch-late-result");
      await Promise.resolve();
    });
    expect(document.querySelectorAll("[data-fixed-amount-code-row]")).toHaveLength(1);
    expect(screen.getByLabelText("第 1 个固定金额（元）")).toHaveValue("9.90");
    expect(screen.getByLabelText("第 1 个固额收款码链接")).toHaveValue(
      "https://qr.alipay.com/fixed-990",
    );
  });

  it("disables only the target row while recognizing a single fixed-code image", async () => {
    const user = userEvent.setup();
    const account = makeAccount({
      fixed_amount_codes: [
        { amount_cents: 990, code_payload: "https://qr.alipay.com/fixed-990" },
        { amount_cents: 5000, code_payload: "https://qr.alipay.com/fixed-5000" },
      ],
    });
    mockAccountRead(account);
    const pending = deferred<string>();
    mockDecodeQrImage.mockImplementation(() => pending.promise);

    renderAccountDetail(account.id);
    await screen.findByLabelText("备注名称");
    await waitFor(() => {
      expect(document.querySelectorAll("[data-fixed-amount-code-row]")).toHaveLength(2);
    });

    await user.click(screen.getByRole("button", { name: "从图片识别第 1 个固额码" }));
    const rowFileInput = screen.getByLabelText("上传单条固定金额收款码图片") as HTMLInputElement;
    fireEvent.change(rowFileInput, {
      target: {
        files: [new File(["image"], "recognized.png", { type: "image/png" })],
      },
    });
    await waitFor(() => expect(mockDecodeQrImage).toHaveBeenCalled());

    expect(screen.getByLabelText("第 1 个固定金额（元）")).toBeDisabled();
    expect(screen.getByLabelText("第 1 个固额收款码链接")).toBeDisabled();
    expect(screen.getByRole("button", { name: "移除第 1 个固定金额收款码" })).toBeDisabled();
    expect(screen.getByLabelText("第 2 个固定金额（元）")).toBeEnabled();
    expect(screen.getByLabelText("第 2 个固额收款码链接")).toBeEnabled();
    expect(screen.getByRole("button", { name: "移除第 2 个固定金额收款码" })).toBeEnabled();

    await act(async () => {
      pending.resolve("https://qr.alipay.com/fixed-recognized");
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(screen.getByLabelText("第 1 个固额收款码链接")).toHaveValue(
        "https://qr.alipay.com/fixed-recognized",
      );
    });
    expect(screen.getByLabelText("第 1 个固定金额（元）")).toBeEnabled();
    expect(screen.getByLabelText("第 1 个固定金额（元）")).toHaveValue("9.90");
  });

  it("never guesses fixed amounts from uploaded image filenames and focuses the amount input for manual entry", async () => {
    const user = userEvent.setup();
    const account = makeAccount({ fixed_amount_codes: [] });
    mockAccountRead(account);
    mockDecodeQrImage
      .mockResolvedValueOnce("https://qr.alipay.com/uploaded-one")
      .mockResolvedValueOnce("https://qr.alipay.com/uploaded-two")
      .mockResolvedValueOnce("https://qr.alipay.com/uploaded-three");

    renderAccountDetail(account.id);
    await screen.findByLabelText("备注名称");

    const batchInput = screen.getByLabelText("批量上传固定金额收款码图片") as HTMLInputElement;
    fireEvent.change(batchInput, {
      target: {
        files: [
          new File(["image-1"], "9.90.png", { type: "image/png" }),
          new File(["image-2"], "¥1000000.png", { type: "image/png" }),
        ],
      },
    });

    await waitFor(() => {
      expect(document.querySelectorAll("[data-fixed-amount-code-row]")).toHaveLength(2);
    });

    const firstAmount = screen.getByLabelText("第 1 个固定金额（元）");
    const secondAmount = screen.getByLabelText("第 2 个固定金额（元）");
    expect(firstAmount).toHaveValue("");
    expect(secondAmount).toHaveValue("");
    expect(screen.getByLabelText("第 1 个固额收款码链接")).toHaveValue(
      "https://qr.alipay.com/uploaded-one",
    );
    expect(screen.getByLabelText("第 2 个固额收款码链接")).toHaveValue(
      "https://qr.alipay.com/uploaded-two",
    );
    await waitFor(() => {
      expect(firstAmount).toHaveFocus();
    });

    // Single-row upload on an empty row also leaves amount blank and focuses it.
    await addFixedRow(user);
    await user.click(screen.getByRole("button", { name: "从图片识别第 3 个固额码" }));
    const rowFileInput = screen.getByLabelText("上传单条固定金额收款码图片") as HTMLInputElement;
    fireEvent.change(rowFileInput, {
      target: {
        files: [new File(["image-3"], "50元.png", { type: "image/png" })],
      },
    });

    await waitFor(() => {
      expect(screen.getByLabelText("第 3 个固额收款码链接")).toHaveValue(
        "https://qr.alipay.com/uploaded-three",
      );
    });
    const thirdAmount = screen.getByLabelText("第 3 个固定金额（元）");
    expect(thirdAmount).toHaveValue("");
    await waitFor(() => {
      expect(thirdAmount).toHaveFocus();
    });
  });
});

// ---------------------------------------------------------------------------
// AccountsPage: fixed-amount code count badge
// ---------------------------------------------------------------------------

describe("AccountsPage fixed-amount code badge", () => {
  it("shows the fixed-amount code count badge only for accounts with fixed codes", async () => {
    const withCodes = makeAccount({
      id: "acc_with_fixed",
      name: "有固额码的账号",
      fixed_amount_codes: [
        { amount_cents: 990, code_payload: "https://qr.alipay.com/fixed-990" },
        { amount_cents: 1230, code_payload: "https://qr.alipay.com/fixed-1230" },
        { amount_cents: 5000, code_payload: "https://qr.alipay.com/fixed-5000" },
      ],
    });
    const withoutCodes = makeAccount({
      id: "acc_without_fixed",
      name: "无固额码的账号",
      fixed_amount_codes: [],
    });
    queryClient.setQueryData(["alipay-accounts"], {
      data: [withCodes, withoutCodes],
    });

    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <AccountsPage />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    await screen.findByText("有固额码的账号");
    expect(screen.getByText("3 个固额码")).toBeVisible();
    expect(screen.getAllByText(/\d+ 个固额码/)).toHaveLength(1);
    expect(screen.queryByText("0 个固额码")).toBeNull();
  });
});
