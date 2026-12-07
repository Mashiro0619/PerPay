import { useEffect, useRef, useState } from "react";
import {
  CheckIcon,
  MonitorIcon,
  MoonIcon,
  RotateCcwIcon,
  SmartphoneIcon,
  SunIcon,
  Trash2Icon,
  UploadIcon,
} from "lucide-react";
import { cn } from "cn";
import type { SitePolicy } from "@/api/client";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { toast } from "@/components/ui/toast";
import { checkoutLogoDataUrl, processCheckoutLogoFile } from "@/lib/logo-png";
import {
  CHECKOUT_AUTO_RETURN_MAX_SECONDS,
  CHECKOUT_AUTO_RETURN_MIN_SECONDS,
  CHECKOUT_AUTO_RETURN_PRESETS,
  CHECKOUT_BRAND_ACCENT_LABELS,
  CHECKOUT_BRAND_ACCENTS,
  CHECKOUT_DESKTOP_LAYOUT_LABELS,
  CHECKOUT_DESKTOP_LAYOUTS,
  CHECKOUT_HELP_LABEL_MAX_LENGTH,
  CHECKOUT_TEXT_MAX_LENGTH,
  DEFAULT_SITE_CHECKOUT_DISPLAY_EXTRAS,
  type CheckoutBrandAccent,
  type CheckoutDesktopLayout,
  type SiteCheckoutDisplay,
} from "../../../../src/shared/checkout-display";
import {
  CHECKOUT_LOCALE_LABELS,
  CHECKOUT_LOCALES,
  type CheckoutLocale,
} from "../../../../src/shared/checkout-i18n";
import {
  CheckoutLivePreview,
  normalizeSiteDisplay,
  type PreviewCheckoutState,
  type PreviewTheme,
  type PreviewViewport,
} from "./checkout-preview";
import { CheckoutTemplateMenu } from "./checkout-template-menu";

const LOCALE_ITEMS = CHECKOUT_LOCALES.map((loc) => ({
  value: loc,
  label: CHECKOUT_LOCALE_LABELS[loc],
}));

const PREVIEW_STATES: ReadonlyArray<{ value: PreviewCheckoutState; label: string }> = [
  { value: "UNPAID", label: "待付款" },
  { value: "CONFIRMED", label: "已确认" },
  { value: "EXPIRED", label: "已过期" },
  { value: "DISPUTED", label: "有争议" },
  { value: "CLOSED", label: "已关闭" },
];

const LAYOUT_OPTIONS: ReadonlyArray<{ value: CheckoutDesktopLayout; label: string }> =
  CHECKOUT_DESKTOP_LAYOUTS.map((l) => ({
    value: l,
    label: CHECKOUT_DESKTOP_LAYOUT_LABELS[l],
  }));

function LayoutWireframe({ layout }: { layout: CheckoutDesktopLayout }) {
  if (layout === "split") {
    return (
      <svg viewBox="0 0 48 30" aria-hidden="true" className="size-full">
        <rect
          x={1}
          y={1}
          width={46}
          height={28}
          rx={3}
          className="fill-background stroke-border"
          strokeWidth={1.2}
        />
        <rect x={1.6} y={1.6} width={22.4} height={26.8} rx={2} className="fill-muted/85" />
        <line x1={24} y1={1} x2={24} y2={29} className="stroke-border" strokeWidth={1} />
        <rect x={5} y={7} width={11} height={2.5} rx={1} className="fill-foreground/45" />
        <rect x={5} y={12} width={14} height={4} rx={1} className="fill-foreground/75" />
        <rect x={5} y={19} width={12} height={1.8} rx={0.9} className="fill-muted-foreground/40" />
        <rect x={30} y={7} width={12} height={12} rx={1.8} className="fill-foreground/75" />
        <rect x={29} y={22} width={14} height={2.6} rx={1.2} className="fill-foreground/40" />
      </svg>
    );
  }
  if (layout === "card") {
    return (
      <svg viewBox="0 0 48 30" aria-hidden="true" className="size-full">
        <rect
          x={1}
          y={1}
          width={46}
          height={28}
          rx={3}
          className="fill-muted/75 stroke-border"
          strokeWidth={1.2}
        />
        <rect
          x={7}
          y={5}
          width={34}
          height={20}
          rx={2.5}
          className="fill-background stroke-border"
          strokeWidth={1}
        />
        <line x1={24} y1={5} x2={24} y2={25} className="stroke-border" strokeWidth={0.9} />
        <rect x={10} y={10} width={9} height={2.2} rx={1} className="fill-foreground/45" />
        <rect x={10} y={14} width={11} height={3.5} rx={1} className="fill-foreground/75" />
        <rect x={28} y={9} width={9} height={9} rx={1.5} className="fill-foreground/75" />
        <rect x={27.5} y={20} width={10} height={2.2} rx={1} className="fill-foreground/40" />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 48 30" aria-hidden="true" className="size-full">
      <rect
        x={1}
        y={1}
        width={46}
        height={28}
        rx={3}
        className="fill-muted/75 stroke-border"
        strokeWidth={1.2}
      />
      <rect
        x={14}
        y={4}
        width={20}
        height={22}
        rx={2.5}
        className="fill-background stroke-border"
        strokeWidth={1}
      />
      <rect x={18} y={7.5} width={12} height={2.6} rx={1} className="fill-foreground/75" />
      <rect x={19.5} y={12} width={9} height={8.5} rx={1.4} className="fill-foreground/75" />
      <rect x={18} y={22.2} width={12} height={2} rx={1} className="fill-foreground/40" />
    </svg>
  );
}

type ToggleKey = keyof Pick<
  SiteCheckoutDisplay,
  | "checkout_show_brand"
  | "checkout_show_product_name"
  | "checkout_show_merchant_order_no"
  | "checkout_show_countdown"
  | "checkout_show_amount_adjustment"
  | "checkout_show_alipay_launch"
  | "checkout_show_theme_toggle"
  | "checkout_show_locale_toggle"
  | "checkout_show_payment_instructions"
  | "checkout_show_expired_detail"
  | "checkout_show_disputed_detail"
  | "checkout_show_closed_detail"
>;

const TOGGLE_GROUPS: ReadonlyArray<{
  heading: string;
  items: ReadonlyArray<{ key: ToggleKey; label: string; hint: string }>;
}> = [
  {
    heading: "顶部与品牌",
    items: [
      { key: "checkout_show_brand", label: "品牌抬头与 Logo", hint: "顶部展示收银台名称与图标" },
      { key: "checkout_show_theme_toggle", label: "主题切换按钮", hint: "允许买家切换浅色/深色" },
      { key: "checkout_show_locale_toggle", label: "语言切换按钮", hint: "允许买家手动切换简/繁/英" },
    ],
  },
  {
    heading: "付款信息",
    items: [
      { key: "checkout_show_product_name", label: "商品名称", hint: "展示订单标题" },
      { key: "checkout_show_merchant_order_no", label: "商户订单号", hint: "方便买家联系客服核对" },
      { key: "checkout_show_countdown", label: "过期倒计时", hint: "待付款页显示剩余有效时间" },
      { key: "checkout_show_amount_adjustment", label: "尾数微调提示", hint: "应付金额与原价不同时说明原因" },
    ],
  },
  {
    heading: "操作与引导",
    items: [
      { key: "checkout_show_alipay_launch", label: "移动端唤起支付宝", hint: "手机端显示一键跳转支付宝按钮" },
      { key: "checkout_show_payment_instructions", label: "扫码付款指引", hint: "二维码下方展示操作说明" },
      { key: "checkout_show_expired_detail", label: "过期页说明文案", hint: "超时后提示勿重复付款" },
      { key: "checkout_show_disputed_detail", label: "争议页说明文案", hint: "金额异常时提示联系商家" },
      { key: "checkout_show_closed_detail", label: "关闭页说明文案", hint: "订单手动关闭后的提示" },
    ],
  },
];

export function CheckoutStudio({
  value,
  onChange,
  disabled = false,
  compact = false,
  siteId,
}: {
  value: SitePolicy["display"];
  onChange: (next: SiteCheckoutDisplay) => void;
  disabled?: boolean;
  compact?: boolean;
  siteId?: string;
}) {
  const display = normalizeSiteDisplay(value);
  const displayRef = useRef(display);
  displayRef.current = display;
  const logoReqRef = useRef(0);
  const fileRef = useRef<HTMLInputElement>(null);
  const [section, setSection] = useState("brand");
  const [viewport, setViewport] = useState<PreviewViewport>(() =>
    typeof window !== "undefined" && window.innerWidth < 640 ? "mobile" : "desktop",
  );
  const [previewTheme, setPreviewTheme] = useState<PreviewTheme>("light");
  const [previewState, setPreviewState] = useState<PreviewCheckoutState>("UNPAID");
  const [uploadingLogo, setUploadingLogo] = useState(false);
  const [autoReturnText, setAutoReturnText] = useState(
    display.checkout_auto_return_seconds === null ? "" : String(display.checkout_auto_return_seconds),
  );
  const autoReturnFocusedRef = useRef(false);

  useEffect(() => {
    if (autoReturnFocusedRef.current) return;
    setAutoReturnText(
      display.checkout_auto_return_seconds === null
        ? ""
        : String(display.checkout_auto_return_seconds),
    );
  }, [display.checkout_auto_return_seconds]);

  const patch = (partial: Partial<SiteCheckoutDisplay>) => {
    onChange({ ...displayRef.current, ...partial });
  };

  const resetDefaults = () => {
    onChange({
      ...DEFAULT_SITE_CHECKOUT_DISPLAY_EXTRAS,
      checkout_name: displayRef.current.checkout_name,
      checkout_help_url: null,
      checkout_show_product_name: true,
    });
    toast.add({
      title: "已恢复默认收银台外观",
      description: "已保留显示名称；保存前可随时点击「放弃」撤回。",
      type: "info",
      timeout: 2400,
    });
  };

  const appendToken = (
    field: "checkout_payment_instructions" | "checkout_adjustment_hint",
    token: "{amount}" | "{offset}",
  ) => {
    const current = displayRef.current[field] ?? "";
    if (current.length + token.length > CHECKOUT_TEXT_MAX_LENGTH) return;
    const next = current ? `${current}${current.endsWith(" ") ? "" : " "}${token}` : token;
    patch({ [field]: next.slice(0, CHECKOUT_TEXT_MAX_LENGTH) });
  };

  const logoSrc = checkoutLogoDataUrl(display.checkout_logo_png_base64);
  const hasHelpUrl = Boolean(display.checkout_help_url?.trim());
  const customizedCopyCount = [
    display.checkout_notice,
    display.checkout_payment_instructions,
    display.checkout_adjustment_hint,
    display.checkout_confirmed_detail,
    display.checkout_expired_detail,
    display.checkout_disputed_detail,
    display.checkout_closed_detail,
  ].filter((t) => Boolean(t?.trim())).length;

  const isAlreadyDefault =
    JSON.stringify({
      ...display,
      checkout_name: "",
    }) ===
    JSON.stringify({
      ...DEFAULT_SITE_CHECKOUT_DISPLAY_EXTRAS,
      checkout_name: "",
      checkout_help_url: null,
      checkout_show_product_name: true,
    });

  const handleLogoFile = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    const reqId = ++logoReqRef.current;
    setUploadingLogo(true);
    try {
      const b64 = await processCheckoutLogoFile(file);
      if (logoReqRef.current !== reqId) return;
      patch({ checkout_logo_png_base64: b64 });
      toast.add({ title: "Logo 已加载，记得保存更改", type: "success" });
    } catch (err) {
      if (logoReqRef.current !== reqId) return;
      toast.add({
        title: "Logo 处理失败",
        description: err instanceof Error ? err.message : undefined,
        type: "error",
      });
    } finally {
      if (logoReqRef.current === reqId) setUploadingLogo(false);
    }
  };

  const renderCounter = (val: string | null | undefined) => {
    const len = val?.length ?? 0;
    return (
      <span
        className={cn(
          "font-mono text-[11px] tabular-nums",
          len >= CHECKOUT_TEXT_MAX_LENGTH ? "text-warning-foreground" : "text-muted-foreground",
        )}
      >
        {len}/{CHECKOUT_TEXT_MAX_LENGTH}
      </span>
    );
  };

  return (
    <div className={cn("grid grid-cols-1 gap-6", !compact && "@4xl/main:grid-cols-12")}>
      {/* Left: Clean 3-tab inspector */}
      <div className={cn("flex min-w-0 flex-col gap-4", !compact && "@4xl/main:col-span-5")}>
        <Tabs value={section} onValueChange={setSection}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <TabsList className="min-w-0 flex-1 basis-[230px]">
              <TabsTrigger value="brand" className="flex-1 whitespace-nowrap">
                品牌与布局
              </TabsTrigger>
              <TabsTrigger value="modules" className="flex-1 whitespace-nowrap">
                模块开关
              </TabsTrigger>
              <TabsTrigger value="copy" className="flex-1 gap-1.5 whitespace-nowrap">
                自定义文案
                {customizedCopyCount > 0 && (
                  <span
                    aria-hidden="true"
                    className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-foreground/10 px-1 font-mono text-[10px] font-medium text-foreground tabular-nums"
                  >
                    {customizedCopyCount}
                  </span>
                )}
              </TabsTrigger>
            </TabsList>
            {!disabled && (
              <div className="ml-auto flex shrink-0 items-center gap-1">
                {siteId && (
                  <CheckoutTemplateMenu
                    currentSiteId={siteId}
                    currentDisplay={display}
                    disabled={disabled}
                    onApply={(next) => onChange(next)}
                  />
                )}
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  disabled={isAlreadyDefault}
                  onClick={resetDefaults}
                  title="恢复默认外观（保留显示名称）"
                  className="shrink-0 text-muted-foreground hover:text-foreground"
                >
                  <RotateCcwIcon data-icon="inline-start" aria-hidden="true" />
                  恢复默认
                </Button>
              </div>
            )}
          </div>

          <TabsContent value="brand" className="pt-3">
            <div className="rounded-lg border bg-card p-5">
              <FieldGroup>
                <Field>
                  <FieldLabel htmlFor="cd-name">收银台显示名称</FieldLabel>
                  <Input
                    id="cd-name"
                    maxLength={40}
                    value={display.checkout_name}
                    disabled={disabled}
                    onChange={(e) => patch({ checkout_name: e.target.value })}
                    placeholder="例如：我的商店"
                  />
                </Field>

                <Field>
                  <FieldLabel>品牌 Logo（可选）</FieldLabel>
                  <div className="flex items-center gap-3">
                    {logoSrc ? (
                      <img
                        src={logoSrc}
                        alt="当前 Logo 预览"
                        className="size-10 rounded-lg border border-border/80 bg-card object-contain p-0.5"
                      />
                    ) : (
                      <div className="flex size-10 items-center justify-center rounded-lg border border-border/80 bg-muted/60 text-xs text-muted-foreground">
                        默认
                      </div>
                    )}
                    <Input
                      ref={fileRef}
                      type="file"
                      accept="image/png,image/jpeg,image/webp"
                      className="hidden"
                      aria-label="上传收银台 Logo"
                      disabled={disabled || uploadingLogo}
                      onChange={(e) => void handleLogoFile(e)}
                    />
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={disabled || uploadingLogo}
                      onClick={() => fileRef.current?.click()}
                    >
                      {uploadingLogo ? (
                        <Spinner data-icon="inline-start" aria-hidden="true" />
                      ) : (
                        <UploadIcon data-icon="inline-start" aria-hidden="true" />
                      )}
                      {uploadingLogo ? "处理中…" : logoSrc ? "更换" : "上传图片"}
                    </Button>
                    {logoSrc && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        disabled={disabled}
                        aria-label="移除 Logo"
                        onClick={() => patch({ checkout_logo_png_base64: null })}
                      >
                        <Trash2Icon aria-hidden="true" />
                      </Button>
                    )}
                  </div>
                  <FieldDescription>自动压缩为 16–256px 静态 PNG（≤ 24 KB）。</FieldDescription>
                </Field>

                <Field>
                  <FieldLabel>桌面端布局</FieldLabel>
                  <ToggleGroup
                    value={[display.checkout_desktop_layout]}
                    onValueChange={(vals) => {
                      const next = vals[0];
                      if (next && CHECKOUT_DESKTOP_LAYOUTS.includes(next as CheckoutDesktopLayout)) {
                        patch({ checkout_desktop_layout: next as CheckoutDesktopLayout });
                      }
                    }}
                    variant="outline"
                    spacing={2}
                    disabled={disabled}
                    aria-label="桌面端收银台布局"
                    className="grid w-full grid-cols-3 gap-2"
                  >
                    {LAYOUT_OPTIONS.map((opt) => {
                      const active = display.checkout_desktop_layout === opt.value;
                      return (
                        <ToggleGroupItem
                          key={opt.value}
                          value={opt.value}
                          className={cn(
                            "flex h-auto flex-col items-center gap-1.5 rounded-lg border px-2 py-2.5 text-xs font-normal transition-colors",
                            active && "border-foreground bg-accent font-medium text-accent-foreground",
                          )}
                        >
                          <span className="block h-8 w-12 shrink-0">
                            <LayoutWireframe layout={opt.value} />
                          </span>
                          <span className="truncate">{opt.label}</span>
                        </ToggleGroupItem>
                      );
                    })}
                  </ToggleGroup>
                </Field>

                <Field>
                  <FieldLabel>品牌强调色</FieldLabel>
                  <div className="flex flex-wrap gap-1.5">
                    {CHECKOUT_BRAND_ACCENTS.map((acc) => {
                      const active = display.checkout_brand_accent === acc;
                      return (
                        <Button
                          key={acc}
                          type="button"
                          size="xs"
                          variant="outline"
                          aria-pressed={active}
                          disabled={disabled}
                          onClick={() =>
                            patch({ checkout_brand_accent: acc as CheckoutBrandAccent })
                          }
                          className={cn(
                            "h-7 gap-1.5 rounded-full pr-2.5 pl-1.5 transition-colors",
                            active &&
                              "border-foreground bg-accent font-medium text-accent-foreground ring-1 ring-foreground/15",
                          )}
                        >
                          <span
                            aria-hidden="true"
                            data-accent-swatch={acc}
                            className="inline-flex size-3.5 items-center justify-center rounded-full ring-1 ring-foreground/15 ring-inset"
                          >
                            {active && acc !== "default" && (
                              <CheckIcon className="size-2.5 stroke-[2.8] text-white" />
                            )}
                          </span>
                          {CHECKOUT_BRAND_ACCENT_LABELS[acc]}
                        </Button>
                      );
                    })}
                  </div>
                </Field>

                <Field>
                  <FieldLabel htmlFor="cd-locale">默认语言</FieldLabel>
                  <Select
                    items={LOCALE_ITEMS}
                    value={display.checkout_locale}
                    disabled={disabled}
                    onValueChange={(v) => {
                      if (typeof v === "string") {
                        patch({ checkout_locale: v as CheckoutLocale });
                      }
                    }}
                  >
                    <SelectTrigger id="cd-locale" className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent align="start" alignItemWithTrigger={false}>
                      <SelectGroup>
                        {LOCALE_ITEMS.map((item) => (
                          <SelectItem key={item.value} value={item.value}>
                            {item.label}
                          </SelectItem>
                        ))}
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                </Field>

                <Field>
                  <FieldLabel htmlFor="cd-auto-return">付款成功后自动回跳（秒）</FieldLabel>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      aria-pressed={display.checkout_auto_return_seconds === null}
                      disabled={disabled}
                      className={cn(
                        "h-8",
                        display.checkout_auto_return_seconds === null &&
                          "border-foreground bg-accent font-medium text-accent-foreground",
                      )}
                      onClick={() => patch({ checkout_auto_return_seconds: null })}
                    >
                      不自动跳转
                    </Button>
                    {CHECKOUT_AUTO_RETURN_PRESETS.map((sec) => {
                      const active = display.checkout_auto_return_seconds === sec;
                      return (
                        <Button
                          key={sec}
                          type="button"
                          size="sm"
                          variant="outline"
                          aria-pressed={active}
                          disabled={disabled}
                          className={cn(
                            "h-8 tabular-nums",
                            active &&
                              "border-foreground bg-accent font-medium text-accent-foreground",
                          )}
                          onClick={() => patch({ checkout_auto_return_seconds: sec })}
                        >
                          {sec} 秒
                        </Button>
                      );
                    })}
                    <Input
                      id="cd-auto-return"
                      type="number"
                      min={CHECKOUT_AUTO_RETURN_MIN_SECONDS}
                      max={CHECKOUT_AUTO_RETURN_MAX_SECONDS}
                      step={1}
                      value={autoReturnText}
                      disabled={disabled}
                      placeholder="3–30"
                      className="h-8 w-20 font-mono text-xs tabular-nums"
                      onFocus={() => {
                        autoReturnFocusedRef.current = true;
                      }}
                      onChange={(e) => {
                        const raw = e.target.value;
                        setAutoReturnText(raw);
                        const trimmed = raw.trim();
                        if (!trimmed) {
                          patch({ checkout_auto_return_seconds: null });
                          return;
                        }
                        const n = Number(trimmed);
                        if (
                          Number.isInteger(n) &&
                          n >= CHECKOUT_AUTO_RETURN_MIN_SECONDS &&
                          n <= CHECKOUT_AUTO_RETURN_MAX_SECONDS
                        ) {
                          patch({ checkout_auto_return_seconds: n });
                        }
                      }}
                      onBlur={() => {
                        autoReturnFocusedRef.current = false;
                        const trimmed = autoReturnText.trim();
                        if (!trimmed) {
                          setAutoReturnText("");
                          patch({ checkout_auto_return_seconds: null });
                          return;
                        }
                        const n = Number(trimmed);
                        if (!Number.isFinite(n)) {
                          setAutoReturnText(
                            display.checkout_auto_return_seconds === null
                              ? ""
                              : String(display.checkout_auto_return_seconds),
                          );
                          return;
                        }
                        const clamped = Math.max(
                          CHECKOUT_AUTO_RETURN_MIN_SECONDS,
                          Math.min(CHECKOUT_AUTO_RETURN_MAX_SECONDS, Math.round(n)),
                        );
                        setAutoReturnText(String(clamped));
                        patch({ checkout_auto_return_seconds: clamped });
                      }}
                    />
                  </div>
                </Field>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <Field>
                    <FieldLabel htmlFor="cd-help-url">帮助链接（可选）</FieldLabel>
                    <Input
                      id="cd-help-url"
                      type="url"
                      value={display.checkout_help_url ?? ""}
                      disabled={disabled}
                      onChange={(e) => patch({ checkout_help_url: e.target.value || null })}
                      onBlur={(e) => patch({ checkout_help_url: e.target.value.trim() || null })}
                      placeholder="https://example.com/help"
                    />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="cd-help-label">链接文字</FieldLabel>
                    <Input
                      id="cd-help-label"
                      maxLength={CHECKOUT_HELP_LABEL_MAX_LENGTH}
                      value={display.checkout_help_label ?? ""}
                      disabled={disabled || !hasHelpUrl}
                      onChange={(e) => patch({ checkout_help_label: e.target.value || null })}
                      placeholder="商家帮助"
                    />
                    {!hasHelpUrl && (
                      <FieldDescription>填写帮助链接后生效。</FieldDescription>
                    )}
                  </Field>
                </div>
              </FieldGroup>
            </div>
          </TabsContent>

          <TabsContent value="modules" className="pt-3">
            <div className="flex flex-col gap-3">
              {TOGGLE_GROUPS.map((group) => {
                const enabledCount = group.items.filter((i) => Boolean(display[i.key])).length;
                return (
                  <div key={group.heading} className="overflow-hidden rounded-lg border bg-card">
                    <div className="flex items-center justify-between gap-2 border-b border-border/70 bg-muted/40 px-4 py-2 text-xs font-medium text-muted-foreground">
                      <span>{group.heading}</span>
                      <span className="font-mono text-[11px] tabular-nums">
                        {enabledCount}/{group.items.length}
                      </span>
                    </div>
                    <div className="divide-y divide-border/70 px-4">
                      {group.items.map((item) => (
                        <Field
                          key={item.key}
                          orientation="horizontal"
                          className="items-center justify-between gap-4 py-3"
                        >
                          <div className="flex min-w-0 flex-col gap-0.5">
                            <FieldLabel htmlFor={`cd-${item.key}`} className="text-sm font-medium">
                              {item.label}
                            </FieldLabel>
                            <span className="text-xs text-muted-foreground">{item.hint}</span>
                          </div>
                          <Switch
                            id={`cd-${item.key}`}
                            checked={Boolean(display[item.key])}
                            disabled={disabled}
                            onCheckedChange={(checked) =>
                              patch({ [item.key]: Boolean(checked) } as Partial<SiteCheckoutDisplay>)
                            }
                          />
                        </Field>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          </TabsContent>

          <TabsContent value="copy" className="pt-3">
            <div className="rounded-lg border bg-card p-5">
              <FieldGroup>
                <Field>
                  <div className="flex items-center justify-between gap-2">
                    <FieldLabel htmlFor="cd-notice">顶部公告（可选）</FieldLabel>
                    {renderCounter(display.checkout_notice)}
                  </div>
                  <Textarea
                    id="cd-notice"
                    rows={2}
                    maxLength={CHECKOUT_TEXT_MAX_LENGTH}
                    value={display.checkout_notice ?? ""}
                    disabled={disabled}
                    placeholder="例如：付款后 10 秒内自动发货，请勿关闭页面"
                    onFocus={() => setPreviewState("UNPAID")}
                    onChange={(e) => patch({ checkout_notice: e.target.value || null })}
                  />
                </Field>
                <Field>
                  <div className="flex items-center justify-between gap-2">
                    <FieldLabel htmlFor="cd-instructions">扫码指引</FieldLabel>
                    {renderCounter(display.checkout_payment_instructions)}
                  </div>
                  <Textarea
                    id="cd-instructions"
                    rows={2}
                    maxLength={CHECKOUT_TEXT_MAX_LENGTH}
                    value={display.checkout_payment_instructions ?? ""}
                    disabled={disabled || !display.checkout_show_payment_instructions}
                    placeholder="留空使用默认文案，支持 {amount} 占位符"
                    onFocus={() => setPreviewState("UNPAID")}
                    onChange={(e) =>
                      patch({ checkout_payment_instructions: e.target.value || null })
                    }
                  />
                  {!display.checkout_show_payment_instructions ? (
                    <FieldDescription>已在「模块开关」中隐藏扫码付款指引。</FieldDescription>
                  ) : !disabled ? (
                    <div className="flex items-center gap-1.5 pt-0.5 text-[11px] text-muted-foreground">
                      <span>插入占位符：</span>
                      <Button
                        type="button"
                        variant="outline"
                        size="xs"
                        className="h-5 px-1.5 font-mono text-[10.5px]"
                        onClick={() => appendToken("checkout_payment_instructions", "{amount}")}
                      >
                        {"{amount}"}
                      </Button>
                    </div>
                  ) : null}
                </Field>
                <Field>
                  <div className="flex items-center justify-between gap-2">
                    <FieldLabel htmlFor="cd-adjust">尾数微调说明</FieldLabel>
                    {renderCounter(display.checkout_adjustment_hint)}
                  </div>
                  <Input
                    id="cd-adjust"
                    maxLength={CHECKOUT_TEXT_MAX_LENGTH}
                    value={display.checkout_adjustment_hint ?? ""}
                    disabled={disabled || !display.checkout_show_amount_adjustment}
                    placeholder="支持 {amount} 与 {offset} 占位符"
                    onFocus={() => setPreviewState("UNPAID")}
                    onChange={(e) => patch({ checkout_adjustment_hint: e.target.value || null })}
                  />
                  {!display.checkout_show_amount_adjustment ? (
                    <FieldDescription>已在「模块开关」中隐藏尾数微调提示。</FieldDescription>
                  ) : !disabled ? (
                    <div className="flex items-center gap-1.5 pt-0.5 text-[11px] text-muted-foreground">
                      <span>插入占位符：</span>
                      <Button
                        type="button"
                        variant="outline"
                        size="xs"
                        className="h-5 px-1.5 font-mono text-[10.5px]"
                        onClick={() => appendToken("checkout_adjustment_hint", "{amount}")}
                      >
                        {"{amount}"}
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        size="xs"
                        className="h-5 px-1.5 font-mono text-[10.5px]"
                        onClick={() => appendToken("checkout_adjustment_hint", "{offset}")}
                      >
                        {"{offset}"}
                      </Button>
                    </div>
                  ) : null}
                </Field>
                <Field>
                  <div className="flex items-center justify-between gap-2">
                    <FieldLabel htmlFor="cd-confirmed">付款成功提示</FieldLabel>
                    {renderCounter(display.checkout_confirmed_detail)}
                  </div>
                  <Input
                    id="cd-confirmed"
                    maxLength={CHECKOUT_TEXT_MAX_LENGTH}
                    value={display.checkout_confirmed_detail ?? ""}
                    disabled={disabled}
                    placeholder="留空使用默认文案"
                    onFocus={() => setPreviewState("CONFIRMED")}
                    onChange={(e) => patch({ checkout_confirmed_detail: e.target.value || null })}
                  />
                </Field>
                <Field>
                  <div className="flex items-center justify-between gap-2">
                    <FieldLabel htmlFor="cd-expired">订单过期提示</FieldLabel>
                    {renderCounter(display.checkout_expired_detail)}
                  </div>
                  <Input
                    id="cd-expired"
                    maxLength={CHECKOUT_TEXT_MAX_LENGTH}
                    value={display.checkout_expired_detail ?? ""}
                    disabled={disabled || !display.checkout_show_expired_detail}
                    placeholder="留空使用默认文案"
                    onFocus={() => setPreviewState("EXPIRED")}
                    onChange={(e) => patch({ checkout_expired_detail: e.target.value || null })}
                  />
                  {!display.checkout_show_expired_detail && (
                    <FieldDescription>已在「模块开关」中隐藏过期页说明文案。</FieldDescription>
                  )}
                </Field>
                <Field>
                  <div className="flex items-center justify-between gap-2">
                    <FieldLabel htmlFor="cd-disputed">付款争议提示</FieldLabel>
                    {renderCounter(display.checkout_disputed_detail)}
                  </div>
                  <Input
                    id="cd-disputed"
                    maxLength={CHECKOUT_TEXT_MAX_LENGTH}
                    value={display.checkout_disputed_detail ?? ""}
                    disabled={disabled || !display.checkout_show_disputed_detail}
                    placeholder="留空使用默认文案"
                    onFocus={() => setPreviewState("DISPUTED")}
                    onChange={(e) => patch({ checkout_disputed_detail: e.target.value || null })}
                  />
                  {!display.checkout_show_disputed_detail && (
                    <FieldDescription>已在「模块开关」中隐藏争议页说明文案。</FieldDescription>
                  )}
                </Field>
                <Field>
                  <div className="flex items-center justify-between gap-2">
                    <FieldLabel htmlFor="cd-closed">订单关闭提示</FieldLabel>
                    {renderCounter(display.checkout_closed_detail)}
                  </div>
                  <Input
                    id="cd-closed"
                    maxLength={CHECKOUT_TEXT_MAX_LENGTH}
                    value={display.checkout_closed_detail ?? ""}
                    disabled={disabled || !display.checkout_show_closed_detail}
                    placeholder="留空使用默认文案"
                    onFocus={() => setPreviewState("CLOSED")}
                    onChange={(e) => patch({ checkout_closed_detail: e.target.value || null })}
                  />
                  {!display.checkout_show_closed_detail && (
                    <FieldDescription>已在「模块开关」中隐藏关闭页说明文案。</FieldDescription>
                  )}
                </Field>
              </FieldGroup>
            </div>
          </TabsContent>
        </Tabs>
      </div>

      {/* Right: Sticky real-time preview stage (self-start directly on grid child so track spans full height) */}
      <div
        className={cn(
          "order-first min-w-0 self-start",
          !compact &&
            "@4xl/main:sticky @4xl/main:top-[calc(var(--header-height)+1rem)] @4xl/main:order-none @4xl/main:col-span-7",
        )}
      >
        <div className="overflow-hidden rounded-lg border bg-card">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/75 bg-muted/20 px-4 py-2.5">
            <span className="text-xs font-medium text-muted-foreground">实时预览</span>
            <div className="flex flex-wrap items-center gap-1.5">
              <Select
                items={PREVIEW_STATES as { value: string; label: string }[]}
                value={previewState}
                onValueChange={(v) => {
                  if (typeof v === "string") setPreviewState(v as PreviewCheckoutState);
                }}
              >
                <SelectTrigger size="sm" aria-label="预览订单状态" className="bg-background text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent align="end" alignItemWithTrigger={false}>
                  <SelectGroup>
                    {PREVIEW_STATES.map((s) => (
                      <SelectItem key={s.value} value={s.value}>
                        {s.label}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
              <ToggleGroup
                value={[viewport]}
                onValueChange={(vals) => {
                  const next = vals[0];
                  if (next === "desktop" || next === "mobile") setViewport(next);
                }}
                variant="outline"
                size="sm"
                spacing={0}
                aria-label="切换预览设备"
              >
                <ToggleGroupItem value="desktop" aria-label="桌面端预览">
                  <MonitorIcon className="size-3.5" aria-hidden="true" />
                </ToggleGroupItem>
                <ToggleGroupItem value="mobile" aria-label="手机端预览">
                  <SmartphoneIcon className="size-3.5" aria-hidden="true" />
                </ToggleGroupItem>
              </ToggleGroup>
              <ToggleGroup
                value={[previewTheme]}
                onValueChange={(vals) => {
                  const next = vals[0];
                  if (next === "light" || next === "dark") setPreviewTheme(next);
                }}
                variant="outline"
                size="sm"
                spacing={0}
                aria-label="切换预览明暗"
              >
                <ToggleGroupItem value="light" aria-label="浅色预览">
                  <SunIcon className="size-3.5" aria-hidden="true" />
                </ToggleGroupItem>
                <ToggleGroupItem value="dark" aria-label="深色预览">
                  <MoonIcon className="size-3.5" aria-hidden="true" />
                </ToggleGroupItem>
              </ToggleGroup>
            </div>
          </div>
          <div className="admin-stage-dots flex min-h-[380px] items-center overflow-x-auto bg-muted/35 p-3 sm:min-h-[450px] sm:p-6">
            <CheckoutLivePreview
              display={display}
              viewport={viewport}
              theme={previewTheme}
              state={previewState}
            />
          </div>
        </div>
      </div>
    </div>
  );
}
