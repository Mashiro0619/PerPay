import type { CheckoutViewState } from "./checkout-view.ts";

export const CHECKOUT_LOCALES = ["auto", "zh-CN", "zh-TW", "en"] as const;
export type CheckoutLocale = (typeof CHECKOUT_LOCALES)[number];

export const RESOLVED_CHECKOUT_LOCALES = ["zh-CN", "zh-TW", "en"] as const;
export type ResolvedCheckoutLocale = (typeof RESOLVED_CHECKOUT_LOCALES)[number];

export const DEFAULT_CHECKOUT_LOCALE: CheckoutLocale = "zh-CN";

export const CHECKOUT_LOCALE_LABELS: Readonly<Record<CheckoutLocale, string>> =
  Object.freeze({
    auto: "跟随买家浏览器",
    "zh-CN": "简体中文",
    "zh-TW": "繁體中文",
    en: "English",
  });

export const RESOLVED_CHECKOUT_LOCALE_LABELS: Readonly<
  Record<ResolvedCheckoutLocale, string>
> = Object.freeze({
  "zh-CN": "简体中文",
  "zh-TW": "繁體中文",
  en: "English",
});

export function isCheckoutLocale(value: unknown): value is CheckoutLocale {
  return (
    typeof value === "string" &&
    (CHECKOUT_LOCALES as readonly string[]).includes(value)
  );
}

export function isResolvedCheckoutLocale(
  value: unknown,
): value is ResolvedCheckoutLocale {
  return (
    typeof value === "string" &&
    (RESOLVED_CHECKOUT_LOCALES as readonly string[]).includes(value)
  );
}

const EXPLICIT_LANGUAGE_TAG_PATTERN = /^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/;

function normalizeLocaleTag(tag: string): string {
  return tag.trim().toLowerCase().replaceAll("_", "-");
}

function isExplicitLanguageTag(tag: string): boolean {
  const normalized = normalizeLocaleTag(tag);
  return normalized.length > 0 && normalized !== "*" && EXPLICIT_LANGUAGE_TAG_PATTERN.test(normalized);
}

function matchLocaleTag(tag: string): ResolvedCheckoutLocale | null {
  const normalized = normalizeLocaleTag(tag);
  if (!normalized || normalized === "*") return null;
  if (
    normalized === "zh-tw" ||
    normalized === "zh-hk" ||
    normalized === "zh-mo" ||
    normalized === "zh-hant" ||
    normalized.startsWith("zh-hant-") ||
    normalized.startsWith("zh-tw-") ||
    normalized.startsWith("zh-hk-") ||
    normalized.startsWith("zh-mo-")
  ) {
    return "zh-TW";
  }
  if (normalized === "zh" || normalized.startsWith("zh-")) {
    return "zh-CN";
  }
  if (normalized === "en" || normalized.startsWith("en-")) {
    return "en";
  }
  return null;
}

/**
 * Parse an HTTP Accept-Language header honoring q-weights and return the best
 * supported checkout locale: matches zh-TW / zh-CN / en first, falls back to
 * en when an explicit non-Chinese/English language is requested, and falls back
 * to zh-CN when the header is missing, wildcard-only, or malformed.
 */
const MAX_ACCEPT_LANGUAGE_LENGTH = 256;
const MAX_ACCEPT_LANGUAGE_ENTRIES = 16;

export function parseAcceptLanguage(
  header: string | null | undefined,
): ResolvedCheckoutLocale {
  if (!header || typeof header !== "string") return "zh-CN";
  const entries = header
    .slice(0, MAX_ACCEPT_LANGUAGE_LENGTH)
    .split(",", MAX_ACCEPT_LANGUAGE_ENTRIES)
    .map((part, index) => {
      const [rawTag = "", ...params] = part.split(";", 4);
      let q = 1;
      for (const param of params) {
        const match = /^\s*q\s*=\s*(.+?)\s*$/i.exec(param);
        if (match?.[1] !== undefined) {
          q = /^(?:0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/.test(match[1])
            ? Number.parseFloat(match[1])
            : 0;
        }
      }
      return { tag: rawTag.trim(), q, index };
    })
    .filter((entry) => entry.tag.length > 0 && entry.q > 0)
    .sort((a, b) => (b.q !== a.q ? b.q - a.q : a.index - b.index));

  let hasExplicitOtherLanguage = false;
  for (const entry of entries) {
    const matched = matchLocaleTag(entry.tag);
    if (matched) return matched;
    if (isExplicitLanguageTag(entry.tag)) {
      hasExplicitOtherLanguage = true;
    }
  }
  return hasExplicitOtherLanguage ? "en" : "zh-CN";
}

export function resolveCheckoutLocale(
  configured: CheckoutLocale | null | undefined,
  acceptLanguageOrLanguages?: string | readonly string[] | null,
): ResolvedCheckoutLocale {
  if (isResolvedCheckoutLocale(configured)) return configured;
  if (configured === "auto") {
    if (Array.isArray(acceptLanguageOrLanguages)) {
      const limit = Math.min(acceptLanguageOrLanguages.length, MAX_ACCEPT_LANGUAGE_ENTRIES);
      let hasExplicitOtherLanguage = false;
      for (let i = 0; i < limit; i += 1) {
        const tag = acceptLanguageOrLanguages[i]!;
        const matched = matchLocaleTag(tag);
        if (matched) return matched;
        if (isExplicitLanguageTag(tag)) {
          hasExplicitOtherLanguage = true;
        }
      }
      return hasExplicitOtherLanguage ? "en" : "zh-CN";
    }
    return parseAcceptLanguage(
      typeof acceptLanguageOrLanguages === "string"
        ? acceptLanguageOrLanguages
        : null,
    );
  }
  return "zh-CN";
}

export interface CheckoutMessages {
  readonly states: Readonly<
    Record<CheckoutViewState, { readonly badge: string; readonly heading: string; readonly detail: string }>
  >;
  readonly pageTitle: (subject: string, systemName: string) => string;
  readonly confirmedTabTitle: (systemName: string) => string;
  readonly loadingHeading: string;
  readonly loadingDescription: string;
  readonly loadingBadge: string;
  readonly suspendedHeading: string;
  readonly suspendedBadge: string;
  readonly suspendedDetail: string;
  readonly suspendedStatusLive: string;
  readonly countdownPrefix: string;
  readonly amountLabels: {
    readonly payable: string;
    readonly paid: string;
    readonly order: string;
  };
  readonly copyAmountAria: (formatted: string) => string;
  readonly copyAmountTitle: string;
  readonly copyAmountSuccess: (formatted: string) => string;
  readonly copyOrderNoAria: (orderNo: string) => string;
  readonly copyOrderNoTitle: string;
  readonly copyOrderNoSuccess: string;
  readonly copyUnsupported: string;
  readonly actions: {
    readonly returnMerchant: string;
    readonly returnMerchantCountdown: (seconds: number) => string;
    readonly stayOnPage: string;
    readonly returnMerchantResolve: string;
    readonly openAlipay: string;
    readonly queryOpen: string;
    readonly reviewPayment: string;
    readonly resumePayment: string;
    readonly queryTerminal: string;
    readonly queryDisputed: string;
    readonly queryClosed: string;
    readonly retryOrder: string;
    readonly reloadPage: string;
  };
  readonly qr: {
    readonly triggerAria: string;
    readonly triggerTitle: string;
    readonly alt: string;
    readonly dialogTitle: string;
    readonly dialogCloseAria: string;
    readonly dialogAlt: string;
    readonly dialogDescription: string;
    readonly zoom: string;
    readonly copy: string;
    readonly copied: string;
    readonly save: string;
    readonly failedTitle: string;
    readonly failedRetry: string;
    readonly saveSuccess: string;
    readonly saveFailed: string;
    readonly copySuccess: string;
    readonly copyFailed: string;
    readonly copyUnsupported: string;
  };
  readonly alipayLaunch: {
    readonly wechatBlocked: string;
    readonly launching: (amount: string) => string;
    readonly launchingCopied: (amount: string) => string;
    readonly launchingFixed: (amount: string) => string;
    readonly unavailable: string;
    readonly unsupported: string;
  };
  readonly fixedAmountBadge: string;
  readonly instructions: {
    readonly desktop: (amount: string) => string;
    readonly desktopFixed: (amount: string) => string;
    readonly mobileLaunch: (amount: string) => string;
    readonly mobileLaunchFixed: (amount: string) => string;
    readonly mobileScan: (amount: string) => string;
    readonly mobileScanFixed: (amount: string) => string;
  };
  readonly summary: {
    readonly regionLabel: string;
    readonly heading: string;
    readonly paymentHeading: string;
    readonly product: string;
    readonly merchantOrderNo: string;
    readonly originalAmount: string;
    readonly adjustment: string;
    readonly actualPayable: string;
    readonly refundFullTitle: string;
    readonly refundPartialTitle: string;
    readonly refundDetail: string;
    readonly highlightsHeading: string;
    readonly faqHeading: string;
    readonly supportQrTrigger: string;
    readonly supportQrTitle: string;
    readonly supportQrHint: string;
    readonly standeeHeader: string;
    readonly standeeFooter: string;
    readonly standeeFooterFixed: string;
    readonly confirmedGuideCta: string;
  };
  readonly helpDefaultLabel: string;
  readonly localeSwitcher: {
    readonly label: string;
    readonly ariaCurrent: (localeLabel: string) => string;
  };
  readonly theme: {
    readonly label: string;
    readonly ariaCurrent: (modeLabel: string) => string;
    readonly light: string;
    readonly dark: string;
    readonly system: string;
  };
  readonly controller: {
    readonly stillChecking: string;
    readonly offline: string;
    readonly online: string;
    readonly checking: string;
    readonly queryIncompleteOrder: string;
    readonly queryIncompleteMissing: string;
    readonly rateLimited: string;
    readonly refreshUnavailable: string;
    readonly queueWaiting: (seconds: number) => string;
    readonly scanning: string;
    readonly reconciling: string;
    readonly notFoundCompleted: string;
    readonly waitingForCoverage: string;
    readonly verificationFailed: string;
    readonly syncing: string;
    readonly queryFailedOrder: string;
    readonly refreshTimeout: string;
  };
  readonly rejection: {
    readonly notFoundTitle: string;
    readonly notFoundDetail: string;
    readonly rateLimitedTitle: string;
    readonly rateLimitedDetail: string;
    readonly reload: string;
  };
  readonly preview: {
    readonly sampleProduct: string;
    readonly unnamed: string;
    readonly expiresSample: string;
  };
}

const MESSAGES: Readonly<Record<ResolvedCheckoutLocale, CheckoutMessages>> = {
  "zh-CN": {
    states: {
      UNPAID: { badge: "待付款", heading: "支付宝付款", detail: "" },
      CONFIRMED: { badge: "已付款", heading: "付款成功", detail: "收款已确认。如商家页面尚未更新，请刷新原订单，勿重复付款。" },
      DISPUTED: {
        badge: "核实中",
        heading: "付款待商家核实",
        detail: "请勿重复付款，联系商家核对付款记录即可。",
      },
      CLOSED: {
        badge: "已关闭",
        heading: "订单已关闭",
        detail: "请勿继续付款。如已扣款，请联系商家核对。",
      },
      EXPIRED: {
        badge: "已过期",
        heading: "付款时间已过",
        detail:
          "如已完成付款，请点击“刷新付款状态”；若仍未确认，请联系商家，勿重复付款。",
      },
      NOT_FOUND: {
        badge: "订单不可用",
        heading: "找不到这个订单",
        detail: "链接已失效或不完整。已付款请联系商家核对，勿重复付款。未付款请向商家获取新链接。",
      },
      RATE_LIMITED: {
        badge: "稍后自动重试",
        heading: "当前访问较多",
        detail: "",
      },
      UNAVAILABLE: {
        badge: "暂不可用",
        heading: "收银台暂不可用",
        detail: "请暂勿付款，页面会自动重试。",
      },
    },
    pageTitle: (subject, systemName) => `${subject} | ${systemName} 收银台`,
    confirmedTabTitle: (systemName) => `✓ 付款成功 | ${systemName}`,
    loadingHeading: "正在加载收银台…",
    loadingDescription:
      "页面正在准备中，请稍候；如长时间未显示二维码，请刷新页面或更换浏览器打开。",
    loadingBadge: "加载中",
    suspendedHeading: "请暂勿付款",
    suspendedBadge: "等待状态确认",
    suspendedDetail: "付款时间已到，正在为您确认订单状态。",
    suspendedStatusLive: "付款时间已到，请暂勿付款。",
    countdownPrefix: "剩余 ",
    amountLabels: {
      payable: "应付金额",
      paid: "实付金额",
      order: "商品原价",
    },
    copyAmountAria: (formatted) => `应付金额 ${formatted}，点击复制`,
    copyAmountTitle: "点击复制应付金额",
    copyAmountSuccess: (formatted) => `已复制应付金额 ${formatted}`,
    copyOrderNoAria: (orderNo) => `商家订单号 ${orderNo}，点击复制`,
    copyOrderNoTitle: "点击复制商家订单号",
    copyOrderNoSuccess: "已复制商家订单号",
    copyUnsupported: "当前浏览器不支持自动复制，请长按手动复制。",
    actions: {
      returnMerchant: "返回商家",
      returnMerchantCountdown: (seconds) => `返回商家 (${seconds}s)`,
      stayOnPage: "留在当前页",
      returnMerchantResolve: "返回商家处理",
      openAlipay: "打开支付宝",
      queryOpen: "我已付款，查询状态",
      reviewPayment: "核对付款结果",
      resumePayment: "还没付款，返回付款码",
      queryTerminal: "刷新付款状态",
      queryDisputed: "刷新核实结果",
      queryClosed: "已付款？刷新确认",
      retryOrder: "重新获取订单",
      reloadPage: "刷新页面",
    },
    qr: {
      triggerAria: "放大付款二维码",
      triggerTitle: "点击放大付款二维码",
      alt: "用于支付此订单的支付宝付款二维码",
      dialogTitle: "付款二维码",
      dialogCloseAria: "关闭二维码",
      dialogAlt: "放大的支付宝付款二维码",
      dialogDescription: "请按此金额付款，勿重复付款。",
      zoom: "放大二维码",
      copy: "复制二维码",
      copied: "已复制",
      save: "保存二维码",
      failedTitle: "二维码加载失败",
      failedRetry: "重新加载二维码",
      saveSuccess: "二维码已开始下载，请保存后用支付宝扫码付款。",
      saveFailed: "二维码图片保存失败，请重试或截图。",
      copySuccess: "已复制二维码图片，可直接粘贴或扫码付款。",
      copyFailed: "复制失败，请保存二维码或截图。",
      copyUnsupported: "浏览器不支持复制图片，请保存二维码或截图。",
    },
    alipayLaunch: {
      wechatBlocked:
        "微信或 QQ 内置浏览器不支持直接唤起支付宝，请点击右上角选择“在浏览器打开”，或保存二维码扫码付款。",
      launching: (amount) =>
        `正在打开支付宝，请严格按 ${amount} 付款；如未自动跳转，请保存二维码后扫码。`,
      launchingCopied: (amount) =>
        `已复制应付金额 ${amount}，正在打开支付宝；如未自动跳转，请保存二维码后扫码。`,
      launchingFixed: (amount) =>
        `正在打开支付宝，确认 ${amount} 后直接付款；如未自动跳转，请保存二维码后扫码。`,
      unavailable: "暂时无法打开支付宝，请保存二维码后扫码付款。",
      unsupported: "此订单不支持直接打开支付宝，请保存二维码后扫码付款。",
    },
    fixedAmountBadge: "已预设金额 · 扫码直付",
    instructions: {
      desktop: (amount) =>
        `打开支付宝「扫一扫」，严格按 ${amount} 付款，切勿修改金额。`,
      desktopFixed: (amount) =>
        `打开支付宝「扫一扫」，已预设金额 ${amount}，核对后直接付款。`,
      mobileLaunch: (amount) =>
        `点「打开支付宝」或扫码，严格按 ${amount} 付款`,
      mobileLaunchFixed: (amount) =>
        `点「打开支付宝」或扫码，已预设 ${amount} 直接付款`,
      mobileScan: (amount) =>
        `保存二维码后用支付宝扫一扫，严格按 ${amount} 付款`,
      mobileScanFixed: (amount) =>
        `保存二维码后用支付宝扫一扫，已预设 ${amount} 直接付款`,
    },
    summary: {
      regionLabel: "订单信息",
      heading: "订单信息",
      paymentHeading: "付款信息",
      product: "商品",
      merchantOrderNo: "商家订单号",
      originalAmount: "商品原价",
      adjustment: "金额调整",
      actualPayable: "实际应付",
      refundFullTitle: "订单已有全额退款记录",
      refundPartialTitle: "订单已有部分退款记录",
      refundDetail: "具体退款金额与到账进度请联系商家确认。",
      highlightsHeading: "权益与须知",
      faqHeading: "常见问题",
      supportQrTrigger: "扫码联系客服",
      supportQrTitle: "联系客服",
      supportQrHint: "扫码添加客服，或先保存二维码。",
      standeeHeader: "支付宝扫一扫付款",
      standeeFooter: "请按页面应付金额准确支付",
      standeeFooterFixed: "已预设应付金额 · 扫码核对直付",
      confirmedGuideCta: "立即前往",
    },
    helpDefaultLabel: "商家帮助",
    localeSwitcher: {
      label: "语言",
      ariaCurrent: (localeLabel) => `语言，当前${localeLabel}`,
    },
    theme: {
      label: "外观",
      ariaCurrent: (modeLabel) => `外观，当前${modeLabel}`,
      light: "浅色",
      dark: "深色",
      system: "跟随系统",
    },
    controller: {
      stillChecking: "仍在查询付款结果，页面会自动更新，请勿重复付款。",
      offline: "网络已断开，恢复连接后会自动刷新订单状态。",
      online: "网络已恢复，正在刷新订单状态…",
      checking: "正在查询付款结果，请勿重复付款。",
      queryIncompleteOrder:
        "本次查询未完成，页面会继续自动刷新，请勿重复付款。",
      queryIncompleteMissing: "暂时无法获取订单，页面会继续自动刷新。",
      rateLimited: "查询过于频繁，请稍候，页面会自动刷新。",
      refreshUnavailable: "订单状态暂时无法刷新，当前显示的是上次获取的结果。",
      queueWaiting: (seconds) =>
        `正在排队查询，约 ${seconds} 秒后再次查账，请勿重复付款。`,
      waitingForCoverage: "账单还没同步，稍后会自动核对，请勿重复付款。",
      scanning: "正在查询付款记录，请勿重复付款。",
      reconciling: "正在确认付款结果，请勿重复付款。",
      notFoundCompleted:
        "暂未查到付款。若支付宝已扣款，请等待自动更新或联系商家核对，勿重复付款。",
      verificationFailed:
        "本次查账失败，付款结果尚不确定。页面会自动刷新，请勿重复付款。",
      syncing: "付款结果同步中，页面会自动刷新，请勿重复付款。",
      queryFailedOrder: "查询暂时失败，页面会继续自动刷新，请勿重复付款。",
      refreshTimeout: "刷新超时，页面会自动重试。",
    },
    rejection: {
      notFoundTitle: "收银台不存在",
      notFoundDetail: "已付款请联系商家核对，勿重复付款。未付款请向商家获取新的付款链接。",
      rateLimitedTitle: "请求过于频繁，请稍后重试",
      rateLimitedDetail: "请稍后重新加载页面。",
      reload: "重新加载页面",
    },
    preview: {
      sampleProduct: "示例商品 · 专业版年度订阅",
      unnamed: "未命名收银台",
      expiresSample: "剩余 04:58",
    },
  },
  "zh-TW": {
    states: {
      UNPAID: { badge: "待付款", heading: "支付寶付款", detail: "" },
      CONFIRMED: { badge: "已付款", heading: "付款成功", detail: "收款已確認。如商家頁面尚未更新，請重新整理原訂單，勿重複付款。" },
      DISPUTED: {
        badge: "核實中",
        heading: "付款待商家核實",
        detail: "請勿重複付款，聯繫商家核對付款紀錄即可。",
      },
      CLOSED: {
        badge: "已關閉",
        heading: "訂單已關閉",
        detail: "請勿繼續付款。如已扣款，請聯繫商家核對。",
      },
      EXPIRED: {
        badge: "已過期",
        heading: "付款時間已過",
        detail:
          "如已完成付款，請點擊「重新整理付款狀態」；若仍未確認，請聯繫商家，勿重複付款。",
      },
      NOT_FOUND: {
        badge: "訂單不可用",
        heading: "找不到這筆訂單",
        detail: "連結已失效或不完整。已付款請聯絡商家核對，勿重複付款。未付款請向商家取得新連結。",
      },
      RATE_LIMITED: {
        badge: "稍後自動重試",
        heading: "目前存取人數較多",
        detail: "",
      },
      UNAVAILABLE: {
        badge: "暫不可用",
        heading: "收銀台暫不可用",
        detail: "請暫勿付款，頁面會自動重試。",
      },
    },
    pageTitle: (subject, systemName) => `${subject} | ${systemName} 收銀台`,
    confirmedTabTitle: (systemName) => `✓ 付款成功 | ${systemName}`,
    loadingHeading: "正在載入收銀台…",
    loadingDescription:
      "頁面正在準備中，請稍候；如長時間未顯示 QR Code，請重新整理頁面或更換瀏覽器開啟。",
    loadingBadge: "載入中",
    suspendedHeading: "請暫勿付款",
    suspendedBadge: "等待狀態確認",
    suspendedDetail: "付款時間已到，正在為您確認訂單狀態。",
    suspendedStatusLive: "付款時間已到，請暫勿付款。",
    countdownPrefix: "剩餘 ",
    amountLabels: {
      payable: "應付金額",
      paid: "實付金額",
      order: "商品原價",
    },
    copyAmountAria: (formatted) => `應付金額 ${formatted}，點擊複製`,
    copyAmountTitle: "點擊複製應付金額",
    copyAmountSuccess: (formatted) => `已複製應付金額 ${formatted}`,
    copyOrderNoAria: (orderNo) => `商家訂單編號 ${orderNo}，點擊複製`,
    copyOrderNoTitle: "點擊複製商家訂單編號",
    copyOrderNoSuccess: "已複製商家訂單編號",
    copyUnsupported: "目前瀏覽器不支援自動複製，請長按手動複製。",
    actions: {
      returnMerchant: "返回商家",
      returnMerchantCountdown: (seconds) => `返回商家 (${seconds}s)`,
      stayOnPage: "留在目前頁面",
      returnMerchantResolve: "返回商家處理",
      openAlipay: "開啟支付寶",
      queryOpen: "我已付款，查詢狀態",
      reviewPayment: "核對付款結果",
      resumePayment: "還沒付款，返回付款碼",
      queryTerminal: "重新整理付款狀態",
      queryDisputed: "重新整理核實結果",
      queryClosed: "已付款？重新整理確認",
      retryOrder: "重新取得訂單",
      reloadPage: "重新整理頁面",
    },
    qr: {
      triggerAria: "放大付款 QR Code",
      triggerTitle: "點擊放大付款 QR Code",
      alt: "用於支付此訂單的支付寶付款 QR Code",
      dialogTitle: "付款 QR Code",
      dialogCloseAria: "關閉 QR Code",
      dialogAlt: "放大的支付寶付款 QR Code",
      dialogDescription: "請按此金額付款，勿重複付款。",
      zoom: "放大 QR Code",
      copy: "複製 QR Code",
      copied: "已複製",
      save: "儲存 QR Code",
      failedTitle: "QR Code 載入失敗",
      failedRetry: "重新載入 QR Code",
      saveSuccess: "QR Code 已開始下載，請儲存後使用支付寶掃碼付款。",
      saveFailed: "QR Code 儲存失敗，請重試或截圖。",
      copySuccess: "已複製 QR Code 圖片，可直接貼上或掃碼付款。",
      copyFailed: "複製失敗，請儲存 QR Code 或截圖。",
      copyUnsupported: "瀏覽器不支援複製圖片，請儲存 QR Code 或截圖。",
    },
    alipayLaunch: {
      wechatBlocked:
        "微信或 QQ 內建瀏覽器不支援直接喚起支付寶，請點擊右上角選擇「在瀏覽器開啟」，或儲存 QR Code 掃碼付款。",
      launching: (amount) =>
        `正在開啟支付寶，請嚴格按 ${amount} 付款；如未自動跳轉，請儲存 QR Code 後掃碼。`,
      launchingCopied: (amount) =>
        `已複製應付金額 ${amount}，正在開啟支付寶；如未自動跳轉，請儲存 QR Code 後掃碼。`,
      launchingFixed: (amount) =>
        `正在開啟支付寶，確認 ${amount} 後直接付款；如未自動跳轉，請儲存 QR Code 後掃碼。`,
      unavailable: "暫時無法開啟支付寶，請儲存 QR Code 後掃碼付款。",
      unsupported: "此訂單不支援直接開啟支付寶，請儲存 QR Code 後掃碼付款。",
    },
    fixedAmountBadge: "已預設金額 · 掃碼直付",
    instructions: {
      desktop: (amount) =>
        `開啟支付寶「掃一掃」，嚴格按 ${amount} 付款，切勿修改金額。`,
      desktopFixed: (amount) =>
        `開啟支付寶「掃一掃」，已預設金額 ${amount}，核對後直接付款。`,
      mobileLaunch: (amount) =>
        `點「開啟支付寶」或掃碼，嚴格按 ${amount} 付款`,
      mobileLaunchFixed: (amount) =>
        `點「開啟支付寶」或掃碼，已預設 ${amount} 直接付款`,
      mobileScan: (amount) =>
        `儲存 QR Code 後用支付寶掃一掃，嚴格按 ${amount} 付款`,
      mobileScanFixed: (amount) =>
        `儲存 QR Code 後用支付寶掃一掃，已預設 ${amount} 直接付款`,
    },
    summary: {
      regionLabel: "訂單資訊",
      heading: "訂單資訊",
      paymentHeading: "付款資訊",
      product: "商品",
      merchantOrderNo: "商家訂單編號",
      originalAmount: "商品原價",
      adjustment: "金額調整",
      actualPayable: "實際應付",
      refundFullTitle: "訂單已有全額退款紀錄",
      refundPartialTitle: "訂單已有部分退款紀錄",
      refundDetail: "具體退款金額與入帳進度請聯繫商家確認。",
      highlightsHeading: "權益與須知",
      faqHeading: "常見問題",
      supportQrTrigger: "掃碼聯繫客服",
      supportQrTitle: "聯繫客服",
      supportQrHint: "掃碼加入客服，或先儲存 QR Code。",
      standeeHeader: "支付寶掃一掃付款",
      standeeFooter: "請按頁面應付金額準確支付",
      standeeFooterFixed: "已預設應付金額 · 掃碼核對直付",
      confirmedGuideCta: "立即前往",
    },
    helpDefaultLabel: "商家協助",
    localeSwitcher: {
      label: "語言",
      ariaCurrent: (localeLabel) => `語言，目前為${localeLabel}`,
    },
    theme: {
      label: "外觀",
      ariaCurrent: (modeLabel) => `外觀，目前為${modeLabel}`,
      light: "淺色",
      dark: "深色",
      system: "跟隨系統",
    },
    controller: {
      stillChecking: "仍在查詢付款結果，頁面會自動更新，請勿重複付款。",
      offline: "網路已中斷，恢復連線後會自動重新整理訂單狀態。",
      online: "網路已恢復，正在重新整理訂單狀態…",
      checking: "正在查詢付款結果，請勿重複付款。",
      queryIncompleteOrder:
        "本次查詢未完成，頁面會繼續自動重新整理，請勿重複付款。",
      queryIncompleteMissing: "暫時無法取得訂單，頁面會繼續自動重新整理。",
      rateLimited: "查詢過於頻繁，請稍候，頁面會自動重新整理。",
      refreshUnavailable: "訂單狀態暫時無法重新整理，目前顯示的是上次取得的結果。",
      queueWaiting: (seconds) =>
        `正在排隊查詢，約 ${seconds} 秒後再次查帳，請勿重複付款。`,
      waitingForCoverage: "帳單還沒同步，稍後會自動核對，請勿重複付款。",
      scanning: "正在查詢付款紀錄，請勿重複付款。",
      reconciling: "正在確認付款結果，請勿重複付款。",
      notFoundCompleted:
        "暫未查到付款。若支付寶已扣款，請等待自動更新或聯繫商家核對，勿重複付款。",
      verificationFailed:
        "本次查帳失敗，付款結果尚不確定。頁面會自動重新整理，請勿重複付款。",
      syncing: "付款結果同步中，頁面會自動重新整理，請勿重複付款。",
      queryFailedOrder: "查詢暫時失敗，頁面會繼續自動重新整理，請勿重複付款。",
      refreshTimeout: "重新整理逾時，頁面會自動重試。",
    },
    rejection: {
      notFoundTitle: "收銀台不存在",
      notFoundDetail: "已付款請聯絡商家核對，勿重複付款。未付款請向商家取得新的付款連結。",
      rateLimitedTitle: "請求過於頻繁，請稍後重試",
      rateLimitedDetail: "請稍後重新載入頁面。",
      reload: "重新載入頁面",
    },
    preview: {
      sampleProduct: "範例商品 · 專業版年度訂閱",
      unnamed: "未命名收銀台",
      expiresSample: "剩餘 04:58",
    },
  },
  en: {
    states: {
      UNPAID: { badge: "Awaiting payment", heading: "Pay with Alipay", detail: "" },
      CONFIRMED: { badge: "Paid", heading: "Payment confirmed", detail: "Payment received. If the merchant hasn’t updated your order yet, refresh it on their site. Do not pay again." },
      DISPUTED: {
        badge: "Under review",
        heading: "Payment under review",
        detail: "Please do not pay again. Contact the merchant to verify your payment.",
      },
      CLOSED: {
        badge: "Closed",
        heading: "Order closed",
        detail: "Do not pay again. If you were charged, contact the merchant.",
      },
      EXPIRED: {
        badge: "Expired",
        heading: "Payment window expired",
        detail:
          "If you already paid, click Refresh payment status. Otherwise contact the merchant and do not pay twice.",
      },
      NOT_FOUND: {
        badge: "Unavailable",
        heading: "Order not found",
        detail: "This link is invalid or expired. If you already paid, contact the merchant and do not pay again. Otherwise, ask for a new link.",
      },
      RATE_LIMITED: {
        badge: "Retrying soon",
        heading: "Too many requests",
        detail: "",
      },
      UNAVAILABLE: {
        badge: "Unavailable",
        heading: "Checkout temporarily unavailable",
        detail: "Do not pay yet. This page will reload automatically.",
      },
    },
    pageTitle: (subject, systemName) => `${subject} | ${systemName} Checkout`,
    confirmedTabTitle: (systemName) => `✓ Payment confirmed | ${systemName}`,
    loadingHeading: "Loading checkout…",
    loadingDescription:
      "Preparing your payment page. If the QR code does not appear, refresh or try another browser.",
    loadingBadge: "Loading",
    suspendedHeading: "Do not pay yet",
    suspendedBadge: "Confirming status",
    suspendedDetail: "Payment window ended. Confirming the latest order status.",
    suspendedStatusLive: "Payment window ended. Do not pay yet.",
    countdownPrefix: "Expires in ",
    amountLabels: {
      payable: "Amount due",
      paid: "Amount paid",
      order: "Original price",
    },
    copyAmountAria: (formatted) => `Amount due ${formatted}, click to copy`,
    copyAmountTitle: "Click to copy payable amount",
    copyAmountSuccess: (formatted) => `Copied payable amount ${formatted}`,
    copyOrderNoAria: (orderNo) => `Merchant order number ${orderNo}, click to copy`,
    copyOrderNoTitle: "Click to copy order number",
    copyOrderNoSuccess: "Copied merchant order number",
    copyUnsupported: "Automatic copy is unavailable in this browser. Please select and copy manually.",
    actions: {
      returnMerchant: "Return to merchant",
      returnMerchantCountdown: (seconds) => `Return to merchant (${seconds}s)`,
      stayOnPage: "Stay on this page",
      returnMerchantResolve: "Return to merchant",
      openAlipay: "Open Alipay",
      queryOpen: "I've paid, check status",
      reviewPayment: "Payment status",
      resumePayment: "Not paid yet? Show QR code",
      queryTerminal: "Refresh payment status",
      queryDisputed: "Refresh review status",
      queryClosed: "Already paid? Refresh",
      retryOrder: "Retry loading order",
      reloadPage: "Refresh page",
    },
    qr: {
      triggerAria: "Enlarge Alipay QR code",
      triggerTitle: "Click to enlarge QR code",
      alt: "Alipay payment QR code for this order",
      dialogTitle: "Payment QR code",
      dialogCloseAria: "Close QR code",
      dialogAlt: "Enlarged Alipay payment QR code",
      dialogDescription: "Pay this exact amount only once.",
      zoom: "Enlarge QR",
      copy: "Copy QR",
      copied: "Copied",
      save: "Save QR",
      failedTitle: "Failed to load QR code",
      failedRetry: "Reload QR code",
      saveSuccess: "QR download started. Scan it from your album in Alipay.",
      saveFailed: "Unable to save QR image. Try again or take a screenshot.",
      copySuccess: "QR image copied to clipboard.",
      copyFailed: "Copy failed. Save the QR code or take a screenshot.",
      copyUnsupported: "Your browser cannot copy images directly. Click Save QR or take a screenshot.",
    },
    alipayLaunch: {
      wechatBlocked:
        "In-app browsers (WeChat/QQ) cannot open Alipay directly. Open in your system browser or save the QR code to scan.",
      launching: (amount) =>
        `Opening Alipay. Pay the exact amount ${amount}, or save the QR code if it doesn't open.`,
      launchingCopied: (amount) =>
        `Copied ${amount} and opening Alipay. Save the QR code if it doesn't open.`,
      launchingFixed: (amount) =>
        `Opening Alipay with ${amount} preset. Confirm and pay, or save the QR code if it doesn't open.`,
      unavailable: "Could not open Alipay. Save the QR code and scan it in Alipay.",
      unsupported: "This order cannot open Alipay directly. Save the QR code and scan it in Alipay.",
    },
    fixedAmountBadge: "Preset amount · scan & pay",
    instructions: {
      desktop: (amount) =>
        `Open Alipay Scan and pay the exact amount ${amount}. Do not alter the amount.`,
      desktopFixed: (amount) =>
        `Open Alipay Scan. Amount ${amount} is preset — verify and pay.`,
      mobileLaunch: (amount) =>
        `Tap "Open Alipay" or scan to pay the exact amount ${amount}.`,
      mobileLaunchFixed: (amount) =>
        `Tap "Open Alipay" or scan to pay preset ${amount}.`,
      mobileScan: (amount) =>
        `Save the QR code and scan in Alipay for the exact amount ${amount}.`,
      mobileScanFixed: (amount) =>
        `Save the QR code and scan in Alipay to pay preset ${amount}.`,
    },
    summary: {
      regionLabel: "Order summary",
      heading: "Order summary",
      paymentHeading: "Payment details",
      product: "Item",
      merchantOrderNo: "Order number",
      originalAmount: "Subtotal",
      adjustment: "Price adjustment",
      actualPayable: "Total due",
      refundFullTitle: "Full refund recorded",
      refundPartialTitle: "Partial refund recorded",
      refundDetail: "Contact the merchant for refund amount and settlement details.",
      highlightsHeading: "Included & Notes",
      faqHeading: "FAQ",
      supportQrTrigger: "Contact support QR",
      supportQrTitle: "Contact Support",
      supportQrHint: "Scan or save the code to contact support.",
      standeeHeader: "Scan with Alipay",
      standeeFooter: "Pay the exact amount shown above",
      standeeFooterFixed: "Amount preset in QR · verify & pay",
      confirmedGuideCta: "Continue",
    },
    helpDefaultLabel: "Merchant help",
    localeSwitcher: {
      label: "Language",
      ariaCurrent: (localeLabel) => `Language, currently ${localeLabel}`,
    },
    theme: {
      label: "Theme",
      ariaCurrent: (modeLabel) => `Theme, currently ${modeLabel}`,
      light: "Light",
      dark: "Dark",
      system: "System",
    },
    controller: {
      stillChecking: "Still checking your payment. This page updates automatically; do not pay again.",
      offline: "You are offline. Order status will refresh automatically once reconnected.",
      online: "Back online. Refreshing order status…",
      checking: "Checking payment status. Do not pay again.",
      queryIncompleteOrder:
        "Status check did not complete. Automatic refresh continues; do not pay again.",
      queryIncompleteMissing: "Unable to load order right now. Retrying automatically.",
      rateLimited: "Checking too frequently. Please wait for automatic refresh.",
      refreshUnavailable: "Unable to refresh order status. Showing the last known result.",
      queueWaiting: (seconds) =>
        `Verification queued. Checking in about ${seconds}s. Do not pay again.`,
      waitingForCoverage: "Waiting for Alipay records. We’ll check automatically. Do not pay again.",
      scanning: "Checking payment records. Do not pay again.",
      reconciling: "Matching payment records to your order. Do not pay again.",
      notFoundCompleted:
        "No matching payment found yet. If Alipay charged you, wait for an update or contact the merchant. Do not pay again.",
      verificationFailed:
        "Unable to check Alipay records. Your payment status is unknown. Automatic refresh continues. Do not pay again.",
      syncing: "Syncing payment status automatically. Do not pay again.",
      queryFailedOrder: "Status check failed. Automatic refresh continues; do not pay again.",
      refreshTimeout: "Refresh timed out. Retrying automatically.",
    },
    rejection: {
      notFoundTitle: "Checkout not found",
      notFoundDetail: "If you already paid, contact the merchant and do not pay again. Otherwise, ask for a new link.",
      rateLimitedTitle: "Too many requests",
      rateLimitedDetail: "Please wait a moment and reload this page.",
      reload: "Reload page",
    },
    preview: {
      sampleProduct: "Pro Annual Subscription",
      unnamed: "Untitled Checkout",
      expiresSample: "Expires in 04:58",
    },
  },
};

export function getCheckoutMessages(
  locale: ResolvedCheckoutLocale,
): CheckoutMessages {
  return MESSAGES[locale];
}
