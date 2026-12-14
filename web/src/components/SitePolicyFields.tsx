import { useEffect, useRef, useState } from "react";
import { ChevronDown, RotateCcw } from "lucide-react";
import {
  Collapsible,
  CollapsibleTrigger,
  CollapsibleContent,
} from "@/components/ui/collapsible";
import { Button } from "@/components/ui/button";
import { useId } from "react";
import type { SitePolicy } from "@/api/client";
import { integerUnits, siteTimeoutError, siteTimeoutSeconds } from "@/lib/site-timeout";
import {
  CHECKOUT_HELP_LABEL_MAX_LENGTH,
  CHECKOUT_TEXT_MAX_LENGTH,
  DEFAULT_CHECKOUT_BRAND_ACCENT,
  DEFAULT_CHECKOUT_COPY,
  DEFAULT_CHECKOUT_DESKTOP_LAYOUT,
  DEFAULT_CHECKOUT_HELP_LABEL,
  isCheckoutBrandAccent,
} from "../../../src/shared/checkout-display";
import {
  DEFAULT_CHECKOUT_LOCALE,
  isCheckoutLocale,
} from "../../../src/shared/checkout-i18n";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import {
  CheckoutDisplayPreview,
  type CheckoutPreviewState,
  type CheckoutPreviewViewport,
} from "@/components/CheckoutDisplayPreview";
import { CheckoutDesktopLayoutPicker } from "@/components/CheckoutDesktopLayoutPicker";
import { CheckoutAutoReturnField } from "@/components/CheckoutAutoReturnField";
import { CheckoutBrandAccentPicker } from "@/components/CheckoutBrandAccentPicker";
import { CheckoutLocalePicker } from "@/components/CheckoutLocalePicker";
import { CheckoutLogoUpload } from "@/components/CheckoutLogoUpload";
import { cn } from "@/lib/utils";

type SiteDisplayToggleKey =
  | "checkout_show_brand"
  | "checkout_show_product_name"
  | "checkout_show_merchant_order_no"
  | "checkout_show_countdown"
  | "checkout_show_amount_adjustment"
  | "checkout_show_alipay_launch"
  | "checkout_show_locale_toggle"
  | "checkout_show_theme_toggle";

type SiteDisplayCopyToggleKey =
  | "checkout_show_payment_instructions"
  | "checkout_show_expired_detail"
  | "checkout_show_disputed_detail"
  | "checkout_show_closed_detail";

type SiteDisplayCopyKey =
  | "checkout_payment_instructions"
  | "checkout_adjustment_hint"
  | "checkout_notice"
  | "checkout_confirmed_detail"
  | "checkout_expired_detail"
  | "checkout_disputed_detail"
  | "checkout_closed_detail";

const SITE_DISPLAY_COPY_TOGGLE_SUFFIXES = [
  ".checkout_show_payment_instructions",
  ".checkout_show_expired_detail",
  ".checkout_show_disputed_detail",
  ".checkout_show_closed_detail",
] as const;

const SITE_DISPLAY_TOGGLES: ReadonlyArray<{
  readonly key: SiteDisplayToggleKey;
  readonly label: string;
  readonly description: string;
  readonly defaultChecked?: boolean;
}> = [
  {
    key: "checkout_show_brand",
    label: "显示顶部品牌与名称",
    description: "在收银台左上角展示商户 Logo 与收银台名称；关闭时浏览器标题仍保留收银台名称。",
  },
  {
    key: "checkout_show_product_name",
    label: "显示商品名称",
    description: "在订单信息区展示下单传入的商品名称。",
  },
  {
    key: "checkout_show_merchant_order_no",
    label: "显示商家订单号",
    description: "在订单信息区展示商家订单号，点击即可复制。",
  },
  {
    key: "checkout_show_countdown",
    label: "显示剩余支付倒计时",
    description: "在待付款页右上角展示剩余支付时间标签。",
  },
  {
    key: "checkout_show_amount_adjustment",
    label: "显示金额微调明细",
    description: "在订单信息区展示原价与自动核对微调拆解（关闭时同时隐藏微调提示文案）；应付金额始终保留以防付错。",
  },
  {
    key: "checkout_show_alipay_launch",
    label: "显示“打开支付宝”按钮",
    description: "在手机端待付款页展示免扫码一键跳转支付宝按钮。",
  },
  {
    key: "checkout_show_locale_toggle",
    label: "显示顶部语言切换",
    description: "在收银台右上角展示语言切换菜单，允许买家手动切换简体中文、繁體中文或 English（默认关闭）。",
    defaultChecked: false,
  },
  {
    key: "checkout_show_theme_toggle",
    label: "显示顶部外观切换",
    description: "在收银台右上角展示浅色/深色外观切换按钮。",
  },
];

const SITE_DISPLAY_COPY_FIELDS: ReadonlyArray<{
  readonly key: SiteDisplayCopyKey;
  readonly label: string;
  readonly placeholder: string;
  readonly hint?: string;
  readonly optionalToggle?: boolean;
  readonly toggleKey?: SiteDisplayCopyToggleKey;
}> = [
  {
    key: "checkout_payment_instructions",
    label: "待付款指引文案",
    placeholder: DEFAULT_CHECKOUT_COPY.paymentInstructionsDesktop,
    hint: "支持 {amount} 代表实付金额；留空按设备自动使用系统默认指引。",
    toggleKey: "checkout_show_payment_instructions",
  },
  {
    key: "checkout_adjustment_hint",
    label: "金额微调提示文案",
    placeholder: "选填，例如：为自动核对已微调 {offset}，请按此金额付款",
    hint: "选填，支持 {offset} 代表微调金额（如 ¥0.01）；留空不额外展示（订单信息区已展示微调）。",
  },
  {
    key: "checkout_notice",
    label: "收银台自定义公告",
    placeholder: "选填，例如：付款后 1 分钟内自动发货，如有疑问请联系客服。",
    hint: "选填；填写后展示在订单信息区底部，留空不展示。",
  },
  {
    key: "checkout_confirmed_detail",
    label: "付款成功说明",
    placeholder: "选填，例如：权益已自动生效，请点击返回商家查看。",
    hint: "默认关闭无文案；开启后可在付款成功页展示自定义说明。",
    optionalToggle: true,
  },
  {
    key: "checkout_expired_detail",
    label: "付款时间已过说明",
    placeholder: DEFAULT_CHECKOUT_COPY.expiredDetail,
    hint: "留空使用系统默认说明。",
    toggleKey: "checkout_show_expired_detail",
  },
  {
    key: "checkout_disputed_detail",
    label: "付款待商家核实说明",
    placeholder: DEFAULT_CHECKOUT_COPY.disputedDetail,
    hint: "留空使用系统默认说明。",
    toggleKey: "checkout_show_disputed_detail",
  },
  {
    key: "checkout_closed_detail",
    label: "订单已关闭说明",
    placeholder: DEFAULT_CHECKOUT_COPY.closedDetail,
    hint: "留空使用系统默认说明。",
    toggleKey: "checkout_show_closed_detail",
  },
];

export function SitePolicyFields({
  value,
  onChange,
  errors = {},
  section,
  expandedNotificationPolicy = false,
  disabled = false,
  secondsDraft,
  onSecondsDraftChange,
  timeoutSubmitted = false,
  onLogoProcessingChange,
  logoResetToken = 0,
}: {
  section?: string | undefined;
  expandedNotificationPolicy?: boolean;
  disabled?: boolean;
  value: SitePolicy;
  onChange: (value: SitePolicy) => void;
  errors?: Readonly<Record<string, string>>;
  secondsDraft?: string;
  onSecondsDraftChange?: (raw: string) => void;
  timeoutSubmitted?: boolean;
  onLogoProcessingChange?: (processing: boolean) => void;
  logoResetToken?: number;
}) {
  const limitId = useId();
  const zeroOffsetId = useId();
  const offsetDirectionId = useId();
  const timeoutId = useId();
  const displayId = useId();
  const hasCustomCheckoutCopy = Boolean(
    value.display.checkout_help_label ||
      SITE_DISPLAY_COPY_FIELDS.some(
        (item) =>
          Boolean(value.display[item.key]) ||
          Boolean(item.toggleKey && value.display[item.toggleKey] === false),
      ),
  );
  const timeoutRaw = secondsDraft ?? siteTimeoutSeconds(value.notification_delivery.timeout_milliseconds);
  const [timeoutTouched, setTimeoutTouched] = useState(false);
  const clientTimeoutError = siteTimeoutError(timeoutRaw);
  const serverTimeoutError =
    errors["configuration.policy.notification_delivery.timeout_milliseconds"] ??
    errors["policy.notification_delivery.timeout_milliseconds"];
  const timeoutError =
    (timeoutTouched || timeoutSubmitted ? clientTimeoutError : undefined) ??
    serverTimeoutError;
  const [advanced, setAdvanced] = useState(false);
  const [displaySubTab, setDisplaySubTab] = useState<
    "basic" | "modules" | "copy" | "preview"
  >("basic");
  const [previewState, setPreviewState] =
    useState<CheckoutPreviewState>("UNPAID");
  const [previewViewport, setPreviewViewport] =
    useState<CheckoutPreviewViewport>("desktop");
  const [confirmedDetailEnabled, setConfirmedDetailEnabled] = useState(() =>
    Boolean(value.display.checkout_confirmed_detail),
  );
  const localConfirmedEditRef = useRef(false);
  useEffect(() => {
    if (value.display.checkout_confirmed_detail) {
      localConfirmedEditRef.current = false;
      setConfirmedDetailEnabled(true);
    } else if (localConfirmedEditRef.current) {
      localConfirmedEditRef.current = false;
    } else {
      setConfirmedDetailEnabled(false);
    }
  }, [value.display.checkout_confirmed_detail]);
  const notificationPolicyOpen = expandedNotificationPolicy || advanced;
  const content = useRef<HTMLDivElement>(null);
  const displayContentRef = useRef<HTMLFieldSetElement>(null);
  const failedAdvanced = Object.keys(errors).some((key) =>
    key.includes("notification_delivery."),
  );
  const hasDisplayError = Object.keys(errors).some((key) =>
    key.includes("display."),
  );
  useEffect(() => {
    const displayErrorKey = Object.keys(errors).find((key) =>
      key.includes("display."),
    );
    if (!displayErrorKey) return;
    if (
      displayErrorKey.endsWith(".checkout_name") ||
      displayErrorKey.endsWith(".checkout_logo_png_base64") ||
      displayErrorKey.endsWith(".checkout_brand_accent") ||
      displayErrorKey.endsWith(".checkout_locale") ||
      displayErrorKey.endsWith(".checkout_help_url") ||
      displayErrorKey.endsWith(".checkout_desktop_layout")
    ) {
      setDisplaySubTab("basic");
    } else if (
      SITE_DISPLAY_COPY_TOGGLE_SUFFIXES.some((suffix) =>
        displayErrorKey.endsWith(suffix),
      )
    ) {
      setDisplaySubTab("copy");
    } else if (
      displayErrorKey.includes("checkout_show_") ||
      displayErrorKey.endsWith(".checkout_auto_return_seconds")
    ) {
      setDisplaySubTab("modules");
    } else {
      setDisplaySubTab("copy");
    }
  }, [errors]);
  useEffect(() => {
    if (!hasDisplayError) return;
    const frame = requestAnimationFrame(() => {
      displayContentRef.current
        ?.querySelector<HTMLElement>('[aria-invalid="true"]')
        ?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [displaySubTab, errors, hasDisplayError]);
  useEffect(() => {
    if (failedAdvanced || (timeoutSubmitted && clientTimeoutError)) setAdvanced(true);
  }, [errors, failedAdvanced, timeoutSubmitted, clientTimeoutError]);
  useEffect(() => {
    if (notificationPolicyOpen && (failedAdvanced || (timeoutSubmitted && clientTimeoutError)))
      content.current
        ?.querySelector<HTMLElement>('[aria-invalid="true"]')
        ?.focus();
  }, [notificationPolicyOpen, failedAdvanced, errors, timeoutSubmitted, clientTimeoutError]);
  const valueRef = useRef(value);
  valueRef.current = value;
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const error = (path: string) =>
    errors["configuration.policy." + path] ?? errors["policy." + path];
  const change = (edit: (next: SitePolicy) => void) => {
    if (disabled) return;
    const next = structuredClone(valueRef.current);
    edit(next);
    valueRef.current = next;
    onChangeRef.current(next);
  };
  return (
    <FieldGroup>
      {(!section || section === "orders") && (
        <FieldSet className="settings-fields" disabled={disabled}>
          <FieldLegend className={section ? "sr-only" : undefined}>订单设置</FieldLegend>
          <Field data-invalid={!!error("orders.amount_offset_direction")}>
            <FieldLabel htmlFor={offsetDirectionId}>金额微调方向</FieldLabel>
            <Select
              items={[{ value: "INCREASE", label: "加价" }, { value: "DECREASE", label: "降价" }]}
              value={value.orders.amount_offset_direction ?? "INCREASE"}
              disabled={disabled}
              onValueChange={(direction) => {
                if (direction === "INCREASE" || direction === "DECREASE") {
                  change((p) => { p.orders.amount_offset_direction = direction; });
                }
              }}
            >
              <SelectTrigger id={offsetDirectionId} aria-describedby={offsetDirectionId + "-hint"} aria-invalid={!!error("orders.amount_offset_direction")} className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="INCREASE">加价</SelectItem>
                <SelectItem value="DECREASE">降价</SelectItem>
              </SelectContent>
            </Select>
            <FieldDescription id={offsetDirectionId + "-hint"}>仅对新订单生效。默认加价；降价时应付金额至少为 1 分。</FieldDescription>
            <FieldError>{error("orders.amount_offset_direction")}</FieldError>
          </Field>
          <Field orientation="horizontal" className="col-span-full settings-toggle-card" data-disabled={disabled}>
            <FieldContent>
              <FieldLabel htmlFor={zeroOffsetId}>允许原价起</FieldLabel>
              <FieldDescription id={zeroOffsetId + "-hint"}>
                开启后优先尝试原价；未开启或原价已被占用时，按所选方向从 1 分起微调。
              </FieldDescription>
            </FieldContent>
            <Switch
              id={zeroOffsetId}
              aria-describedby={zeroOffsetId + "-hint"}
              disabled={disabled}
              checked={Boolean(value.orders.allow_zero_amount_offset)}
              onCheckedChange={(checked) =>
                change((p) => {
                  p.orders.allow_zero_amount_offset = checked;
                  if (!checked && p.orders.amount_offset_maximum_cents < 1) {
                    p.orders.amount_offset_maximum_cents = 1;
                  }
                })
              }
            />
          </Field>
          <NumberField
            label="收银台有效期（秒）"
            error={error("orders.order_ttl_seconds")}
            value={value.orders.order_ttl_seconds}
            min={60}
            max={1800}
            onChange={(n) =>
              change((p) => {
                p.orders.order_ttl_seconds = n;
              })
            }
          />
          <NumberField
            label="最大微调金额（分）"
            hint={value.orders.allow_zero_amount_offset
              ? "支持 0～99 分；设为 0 时只按原价收款，同一应付金额同时只允许 1 笔待付款。"
              : "从 1 分开始按所选方向微调，尝试到此处设定的上限（1～99 分）。"}
            error={error("orders.amount_offset_maximum_cents")}
            value={value.orders.amount_offset_maximum_cents}
            min={value.orders.allow_zero_amount_offset ? 0 : 1}
            max={99}
            onChange={(n) =>
              change((p) => {
                p.orders.amount_offset_maximum_cents = n;
              })
            }
          />
          <NumberField
            label="同金额冷却时长（秒）"
            hint="收银台关闭后，需等待此时长才允许新订单再次分配相同应付金额；过期订单从原到期时间起算，仅对新订单生效。"
            error={error("orders.amount_reuse_cooldown_seconds")}
            value={value.orders.amount_reuse_cooldown_seconds}
            min={60}
            max={3600}
            onChange={(n) =>
              change((p) => {
                p.orders.amount_reuse_cooldown_seconds = n;
              })
            }
          />

            <Field data-invalid={!!error("orders.pending_order_limit")}>
            <FieldLabel htmlFor={limitId}>待付款订单上限（笔）</FieldLabel>
            <Input
              id={limitId}
              name="pending_order_limit"
              aria-invalid={!!error("orders.pending_order_limit")}
              aria-describedby={
                [limitId + "-hint", error("orders.pending_order_limit") ? limitId + "-error" : ""]
                  .filter(Boolean)
                  .join(" ")
              }
              type="number"
              min={1}
              step={1}
              value={value.orders.pending_order_limit ?? ""}
              onChange={(e) =>
                change((p) => {
                  p.orders.pending_order_limit =
                    e.target.value === "" ? null : Number(e.target.value);
                })
              }
            />
            <FieldDescription id={limitId + "-hint"}>单个网站同时允许处于待付款状态的订单总数上限，留空表示不限。</FieldDescription>
            {error("orders.pending_order_limit") && (
              <FieldError id={limitId + "-error"}>
                {error("orders.pending_order_limit")}
              </FieldError>
            )}
          </Field>
        </FieldSet>
      )}
      {(!section || section === "display") && (
        <FieldSet ref={displayContentRef} disabled={disabled} className="gap-4">
          <FieldLegend className={section ? "sr-only" : undefined}>收银台展示</FieldLegend>
          <Tabs
            value={displaySubTab}
            onValueChange={(next) => {
              if (
                next === "basic" ||
                next === "modules" ||
                next === "copy" ||
                next === "preview"
              ) {
                setDisplaySubTab(next);
              }
            }}
          >
            <TabsList
              aria-label="收银台展示子分组"
              className="grid w-full grid-cols-4"
              activateOnFocus={false}
            >
              <TabsTrigger value="basic">基础</TabsTrigger>
              <TabsTrigger value="modules">模块</TabsTrigger>
              <TabsTrigger value="copy">文案</TabsTrigger>
              <TabsTrigger value="preview">预览</TabsTrigger>
            </TabsList>

            <TabsContent value="basic" className="pt-3">
              <div className="flex flex-col gap-4">
                <SiteTextField
                  label="收银台名称"
                  fullWidth
                  required
                  maxLength={40}
                  error={error("display.checkout_name")}
                  value={value.display.checkout_name}
                  onChange={(text) =>
                    change((p) => {
                      p.display.checkout_name = text;
                    })
                  }
                />
                <SiteTextField
                  label="帮助链接"
                  type="url"
                  placeholder="https://help.example.com"
                  error={error("display.checkout_help_url")}
                  value={value.display.checkout_help_url ?? ""}
                  onChange={(text) =>
                    change((p) => {
                      p.display.checkout_help_url = text.trim() === "" ? null : text;
                    })
                  }
                />
                <CheckoutDesktopLayoutPicker
                  value={
                    value.display.checkout_desktop_layout ??
                    DEFAULT_CHECKOUT_DESKTOP_LAYOUT
                  }
                  disabled={disabled}
                  error={error("display.checkout_desktop_layout")}
                  onChange={(layout) =>
                    change((p) => {
                      p.display.checkout_desktop_layout = layout;
                    })
                  }
                />
                <CheckoutLogoUpload
                  value={value.display.checkout_logo_png_base64 ?? null}
                  disabled={disabled}
                  error={error("display.checkout_logo_png_base64")}
                  resetToken={logoResetToken}
                  onProcessingChange={onLogoProcessingChange}
                  onChange={(logo) =>
                    change((p) => {
                      p.display.checkout_logo_png_base64 = logo;
                    })
                  }
                />
                <CheckoutBrandAccentPicker
                  value={
                    isCheckoutBrandAccent(value.display.checkout_brand_accent)
                      ? value.display.checkout_brand_accent
                      : DEFAULT_CHECKOUT_BRAND_ACCENT
                  }
                  disabled={disabled}
                  error={error("display.checkout_brand_accent")}
                  onChange={(accent) =>
                    change((p) => {
                      p.display.checkout_brand_accent = accent;
                    })
                  }
                />
                <CheckoutLocalePicker
                  value={
                    isCheckoutLocale(value.display.checkout_locale)
                      ? value.display.checkout_locale
                      : DEFAULT_CHECKOUT_LOCALE
                  }
                  disabled={disabled}
                  error={error("display.checkout_locale")}
                  onChange={(locale) =>
                    change((p) => {
                      p.display.checkout_locale = locale;
                    })
                  }
                />
              </div>
            </TabsContent>

            <TabsContent value="modules" className="pt-3">
              <Field orientation="vertical" className="gap-2" data-disabled={disabled}>
                <span id={displayId + "-modules-label"} className="sr-only">
                  收银台显示模块
                </span>
                <FieldContent className="min-w-0">
                  <div
                    role="group"
                    aria-labelledby={displayId + "-modules-label"}
                    className="settings-display-sections"
                    data-site-display-toggles
                  >
                    {SITE_DISPLAY_TOGGLES.map((item) => {
                      const checked = value.display[item.key] ?? (item.defaultChecked ?? true);
                      const switchId = `${displayId}-${item.key}`;
                      const hintId = `${switchId}-hint`;
                      return (
                        <div
                          key={item.key}
                          className="settings-display-section-row"
                          data-checked={checked || undefined}
                        >
                          <div className="settings-display-section-copy">
                            <FieldLabel htmlFor={switchId} className="settings-display-section-label">
                              {item.label}
                            </FieldLabel>
                            <FieldDescription id={hintId} className="settings-display-section-desc">
                              {item.description}
                            </FieldDescription>
                          </div>
                          <Switch
                            id={switchId}
                            disabled={disabled}
                            checked={checked}
                            aria-describedby={hintId}
                            onCheckedChange={(nextChecked) =>
                              change((p) => {
                                p.display[item.key] = nextChecked;
                              })
                            }
                          />
                        </div>
                      );
                    })}
                    <CheckoutAutoReturnField
                      value={value.display.checkout_auto_return_seconds ?? null}
                      disabled={disabled}
                      error={error("display.checkout_auto_return_seconds")}
                      onChange={(nextSeconds) =>
                        change((p) => {
                          p.display.checkout_auto_return_seconds = nextSeconds;
                        })
                      }
                    />
                  </div>
                </FieldContent>
              </Field>
            </TabsContent>

            <TabsContent value="copy" className="pt-3">
              <div className="flex flex-col gap-4" data-site-display-copy>
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <p className="text-xs text-muted-foreground">
                    有系统默认内容的字段留空即使用默认文案；选填项留空则不展示，可随时恢复默认。
                  </p>
                  {hasCustomCheckoutCopy && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={disabled}
                      onClick={() => {
                        setConfirmedDetailEnabled(false);
                        change((p) => {
                          p.display.checkout_help_label = null;
                          for (const item of SITE_DISPLAY_COPY_FIELDS) {
                            p.display[item.key] = null;
                            if (item.toggleKey) p.display[item.toggleKey] = true;
                          }
                        });
                      }}
                    >
                      <RotateCcw aria-hidden="true" data-icon="inline-start" />
                      恢复全部默认文案
                    </Button>
                  )}
                </div>
                <OptionalCopyField
                  id={displayId + "-help-label"}
                  label="帮助链接文案"
                  placeholder={`默认：${DEFAULT_CHECKOUT_HELP_LABEL}`}
                  hint="仅在配置帮助链接后展示；留空使用“商家帮助”。"
                  maxLength={CHECKOUT_HELP_LABEL_MAX_LENGTH}
                  value={value.display.checkout_help_label ?? ""}
                  error={error("display.checkout_help_label")}
                  disabled={disabled}
                  multiline={false}
                  onChange={(text) =>
                    change((p) => {
                      p.display.checkout_help_label = text === "" ? null : text;
                    })
                  }
                />
                {SITE_DISPLAY_COPY_FIELDS.map((item) => {
                  const currentValue = value.display[item.key] ?? "";
                  const adjustmentDependencyOff =
                    item.key === "checkout_adjustment_hint" &&
                    value.display.checkout_show_amount_adjustment === false;
                  const optionalOpen =
                    confirmedDetailEnabled || currentValue.length > 0;
                  return (
                    <OptionalCopyField
                      key={item.key}
                      id={`${displayId}-${item.key}`}
                      label={item.label}
                      placeholder={item.placeholder}
                      hint={
                        adjustmentDependencyOff
                          ? "“显示金额微调明细”已关闭，开启后该提示才会在收银台展示。"
                          : item.hint
                      }
                      maxLength={CHECKOUT_TEXT_MAX_LENGTH}
                      value={currentValue}
                      error={
                        error(`display.${item.key}`) ??
                        (item.toggleKey
                          ? error(`display.${item.toggleKey}`)
                          : undefined)
                      }
                      disabled={disabled}
                      disabledLabel={item.optionalToggle ? "默认关闭" : "已关闭"}
                      enabled={
                        item.optionalToggle
                          ? optionalOpen
                          : item.toggleKey
                            ? value.display[item.toggleKey] !== false
                            : undefined
                      }
                      onEnabledChange={
                        item.optionalToggle
                          ? (checked) => {
                              setConfirmedDetailEnabled(checked);
                              if (!checked) {
                                change((p) => {
                                  p.display[item.key] = null;
                                });
                              }
                            }
                          : item.toggleKey
                            ? (checked) =>
                                change((p) => {
                                  p.display[item.toggleKey!] = checked;
                                })
                            : undefined
                      }
                      onChange={(text) => {
                        if (item.optionalToggle) {
                          localConfirmedEditRef.current = true;
                        }
                        change((p) => {
                          p.display[item.key] = text === "" ? null : text;
                        });
                      }}
                    />
                  );
                })}
              </div>
            </TabsContent>

            <TabsContent value="preview" className="pt-3">
              <CheckoutDisplayPreview
                display={value.display}
                orderPolicy={value.orders}
                previewState={previewState}
                onPreviewStateChange={setPreviewState}
                viewport={previewViewport}
                onViewportChange={setPreviewViewport}
                compact
              />
            </TabsContent>
          </Tabs>
        </FieldSet>
      )}
      {(!section || section === "integration") && (
        <Collapsible
          open={notificationPolicyOpen}
          onOpenChange={setAdvanced}
          onInvalidCapture={(event) => {
            const target = event.target as HTMLInputElement;
            if (!isFirstInvalidControl(target)) return;
            setAdvanced(true);
            requestAnimationFrame(() => target.focus());
          }}
        >
          {!expandedNotificationPolicy && (
            <CollapsibleTrigger
              render={<Button type="button" variant="outline" size="sm" />}
            >
              通知超时与重试设置
              <ChevronDown
                data-icon="inline-end"
                className={cn("transition-transform motion-reduce:transition-none", notificationPolicyOpen && "rotate-180")}
                aria-hidden="true"
              />
            </CollapsibleTrigger>
          )}
          <CollapsibleContent ref={content} keepMounted>
            <FieldSet className={cn("settings-fields", !expandedNotificationPolicy && "pt-4")} disabled={disabled}>
              <FieldLegend className="sr-only">通知发送设置</FieldLegend>
              <Field data-invalid={!!timeoutError}>
                <FieldLabel htmlFor={timeoutId}>通知超时（秒）</FieldLabel>
                <Input
                  id={timeoutId}
                  name="timeout_seconds"
                  data-site-timeout-input
                  aria-invalid={!!timeoutError}
                  aria-describedby={timeoutError ? timeoutId + "-error" : undefined}
                  type="number"
                  inputMode="decimal"
                  min={1}
                  max={30}
                  step={0.001}
                  required
                  value={timeoutRaw}
                  onBlur={() => setTimeoutTouched(true)}
                  onInvalid={(event) => {
                    event.preventDefault();
                    setTimeoutTouched(true);
                    if (notificationPolicyOpen && isFirstInvalidControl(event.currentTarget)) {
                      event.currentTarget.focus();
                    }
                  }}
                  onChange={(event) => {
                    if (disabled) return;
                    const raw = event.target.value;
                    onSecondsDraftChange?.(raw);
                    if (siteTimeoutError(raw)) return;
                    setTimeoutTouched(false);
                    const milliseconds = integerUnits(raw, 1000)!;
                    change((p) => {
                      p.notification_delivery.timeout_milliseconds = milliseconds;
                    });
                  }}
                />
                {timeoutError && <FieldError id={timeoutId + "-error"}>{timeoutError}</FieldError>}
              </Field>
              <NumberField
                label="最多发送次数（次）"
                hint="包含首次发送在内的最大尝试总次数；全部失败后将停止自动重试。"
                error={error("notification_delivery.maximum_attempts")}
                value={value.notification_delivery.maximum_attempts}
                min={1}
                max={100}
                onChange={(n) =>
                  change((p) => {
                    p.notification_delivery.maximum_attempts = n;
                  })
                }
              />
              <NumberField
                label="首次重试间隔（秒）"
                error={error("notification_delivery.retry_base_seconds")}
                value={value.notification_delivery.retry_base_seconds}
                min={1}
                max={3600}
                onChange={(n) =>
                  change((p) => {
                    p.notification_delivery.retry_base_seconds = n;
                  })
                }
              />
              <NumberField
                label="最大重试间隔（秒）"
                error={error("notification_delivery.retry_maximum_seconds")}
                value={value.notification_delivery.retry_maximum_seconds}
                min={1}
                max={86400}
                onChange={(n) =>
                  change((p) => {
                    p.notification_delivery.retry_maximum_seconds = n;
                  })
                }
              />
            </FieldSet>
          </CollapsibleContent>
        </Collapsible>
      )}
    </FieldGroup>
  );
}
function NumberField({
  label,
  value,
  min,
  max,
  onChange,
  error,
  hint,
}: {
  hint?: string;
  label: string;
  value: number;
  min: number;
  max: number;
  onChange: (value: number) => void;
  error?: string | undefined;
}) {
  const errorId = useId(),
    inputId = errorId + "-input";
  const [requiredChecked, setRequiredChecked] = useState(false);
  const fieldError = error || (requiredChecked && !Number.isFinite(value) ? `请输入${label}。` : undefined);
  return (
    <Field data-invalid={!!fieldError}>
      <FieldLabel htmlFor={inputId}>{label}</FieldLabel>
      <Input
        id={inputId}
        aria-describedby={
          [hint && errorId + "-hint", fieldError && errorId]
            .filter(Boolean)
            .join(" ") || undefined
        }
        aria-invalid={!!fieldError}
        required
        type="number"
        min={min}
        max={max}
        step={1}
        value={Number.isFinite(value) ? value : ""}
        onInvalid={(event) => {
          if (!event.currentTarget.validity.valueMissing) return;
          event.preventDefault();
          setRequiredChecked(true);
          if (isFirstInvalidControl(event.currentTarget)) event.currentTarget.focus();
        }}
        onChange={(e) =>
          onChange(e.target.value === "" ? Number.NaN : Number(e.target.value))
        }
      />
      {hint && (
        <FieldDescription id={errorId + "-hint"}>{hint}</FieldDescription>
      )}
      {fieldError && <FieldError id={errorId}>{fieldError}</FieldError>}
    </Field>
  );
}

export function SiteTextField({
  label,
  value,
  onChange,
  error,
  required,
  maxLength,
  type = "text",
  placeholder,
  fullWidth = false,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  error?: string | undefined;
  required?: boolean;
  maxLength?: number;
  type?: "text" | "url";
  placeholder?: string;
  fullWidth?: boolean;
}) {
  const id = useId(),
    errorId = id + "-error";
  const [requiredChecked, setRequiredChecked] = useState(false);
  const missingRequired = !!required && value.trim().length === 0;
  const fieldError = error || (requiredChecked && missingRequired ? `请输入${label}。` : undefined);
  return (
    <Field
      className={cn(type === "text" && !fullWidth && "max-w-md")}
      data-invalid={!!fieldError}
    >
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <Input
        id={id}
        aria-invalid={!!fieldError}
        aria-describedby={fieldError ? errorId : undefined}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        type={type}
        autoCorrect={type === "url" ? "off" : undefined}
        autoCapitalize={type === "url" ? "none" : undefined}
        spellCheck={type === "url" ? false : undefined}
        required={required}
        pattern={required ? ".*\\S.*" : undefined}
        onInvalid={(event) => {
          if (!missingRequired) return;
          event.preventDefault();
          setRequiredChecked(true);
          if (isFirstInvalidControl(event.currentTarget)) event.currentTarget.focus();
        }}
        maxLength={maxLength}
        placeholder={placeholder}
      />
      {fieldError && <FieldError id={errorId}>{fieldError}</FieldError>}
    </Field>
  );
}

function OptionalCopyField({
  id,
  label,
  value,
  onChange,
  placeholder,
  hint,
  error,
  maxLength,
  disabled,
  multiline = true,
  disabledLabel = "已关闭",
  enabled,
  onEnabledChange,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  hint?: string | undefined;
  error?: string | undefined;
  maxLength: number;
  disabled?: boolean;
  multiline?: boolean;
  disabledLabel?: string;
  enabled?: boolean | undefined;
  onEnabledChange?: ((enabled: boolean) => void) | undefined;
}) {
  const errorId = id + "-error";
  const hintId = id + "-hint";
  const isEnabled = enabled ?? true;
  const description = !isEnabled
    ? disabledLabel === "默认关闭"
      ? hint
      : "已关闭，收银台不展示此文案。"
    : hint;
  const describedBy =
    [description && hintId, error && errorId].filter(Boolean).join(" ") ||
    undefined;
  return (
    <Field data-invalid={!!error} data-disabled={disabled}>
      <div className="flex items-center justify-between gap-2">
        <FieldLabel htmlFor={isEnabled ? id : `${id}-toggle`}>{label}</FieldLabel>
        <div className="flex items-center gap-2">
          {isEnabled && value.length > 0 && (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              aria-label={"恢复默认：" + label}
              className="h-auto px-1.5 py-0.5 text-xs text-muted-foreground hover:text-foreground"
              disabled={disabled}
              onClick={() => onChange("")}
            >
              恢复默认
            </Button>
          )}
          {onEnabledChange && (
            <>
              <span className="text-xs text-muted-foreground">
                {isEnabled ? "已开启" : disabledLabel}
              </span>
              <Switch
                id={`${id}-toggle`}
                aria-label={`显示${label}`}
                aria-invalid={!isEnabled && !!error ? true : undefined}
                aria-describedby={!isEnabled ? describedBy : undefined}
                disabled={disabled}
                checked={isEnabled}
                onCheckedChange={onEnabledChange}
              />
            </>
          )}
        </div>
      </div>
      {isEnabled &&
        (multiline ? (
          <Textarea
            id={id}
            aria-invalid={!!error}
            aria-describedby={describedBy}
            rows={2}
            maxLength={maxLength}
            placeholder={placeholder}
            value={value}
            disabled={disabled}
            onChange={(event) => onChange(event.target.value)}
          />
        ) : (
          <Input
            id={id}
            aria-invalid={!!error}
            aria-describedby={describedBy}
            maxLength={maxLength}
            placeholder={placeholder}
            value={value}
            disabled={disabled}
            onChange={(event) => onChange(event.target.value)}
          />
        ))}
      {description && <FieldDescription id={hintId}>{description}</FieldDescription>}
      {error && <FieldError id={errorId}>{error}</FieldError>}
    </Field>
  );
}

function isFirstInvalidControl(input: HTMLInputElement): boolean {
  const first = input.form?.querySelector("input:invalid, select:invalid, textarea:invalid");
  return !first || first === input;
}
