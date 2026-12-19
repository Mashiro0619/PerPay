import { Fragment, useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { AlertCircleIcon } from "lucide-react";
import { cn } from "cn";
import { accountCollectionStatus } from "@/lib/labels";
import type { AlipayAccount, SiteCollection, SitePolicy } from "@/api/client";
import { Disclosure } from "@/components/disclosure";
import { StatusDot } from "@/components/status-badge";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Switch } from "@/components/ui/switch";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { amountCandidates } from "../../../../src/shared/amount-allocation";
import { money, shortId } from "@/lib/format";
import { COLLECTION_MODE_LABEL } from "@/lib/labels";

/** Controlled integer input that permits temporary empty text during backspace without snapping to 0/1. */
export function IntegerInput({
  id,
  value,
  min,
  max,
  fallback,
  disabled,
  ariaLabel,
  "aria-label": ariaLabelProp,
  className,
  onCommit,
}: {
  id?: string;
  value: number;
  min?: number;
  max?: number;
  fallback: number;
  disabled?: boolean;
  ariaLabel?: string;
  "aria-label"?: string;
  className?: string;
  onCommit: (next: number) => void;
}) {
  const [text, setText] = useState(String(value));
  const focusedRef = useRef(false);

  useEffect(() => {
    if (focusedRef.current) return;
    setText(String(value));
  }, [value]);

  const clampValue = (n: number): number => {
    let next = Math.round(n);
    if (min !== undefined && next < min) next = min;
    if (max !== undefined && next > max) next = max;
    return next;
  };

  return (
    <Input
      id={id}
      type="number"
      min={min}
      max={max}
      value={text}
      disabled={disabled}
      aria-label={ariaLabel ?? ariaLabelProp}
      className={className}
      onFocus={() => {
        focusedRef.current = true;
      }}
      onChange={(e) => {
        const raw = e.target.value;
        setText(raw);
        if (raw.trim() === "") return;
        const parsed = Number(raw);
        if (Number.isFinite(parsed)) {
          onCommit(Math.round(parsed));
        }
      }}
      onBlur={() => {
        focusedRef.current = false;
        const trimmed = text.trim();
        const parsed = Number(trimmed);
        if (trimmed === "" || !Number.isFinite(parsed)) {
          setText(String(fallback));
          if (value !== fallback) onCommit(fallback);
        } else {
          const clamped = clampValue(parsed);
          setText(String(clamped));
          if (clamped !== value) onCommit(clamped);
        }
      }}
    />
  );
}

const TTL_MINUTE_PRESETS = [5, 15, 30] as const;
const COOLDOWN_MINUTE_PRESETS = [5, 15, 30] as const;
const AMOUNT_OFFSET_MODE_OPTIONS = [
  { value: "INCREASE", label: "加价" },
  { value: "DECREASE", label: "减价" },
  { value: "BIDIRECTIONAL", label: "双向" },
] as const;

const OFFSET_CENT_PRESETS = [5, 10, 20, 50] as const;

const MODE_OPTIONS: ReadonlyArray<{ value: SiteCollection["mode"]; label: string }> = [
  { value: "FIXED", label: COLLECTION_MODE_LABEL.FIXED ?? "固定账号" },
  { value: "RANDOM", label: COLLECTION_MODE_LABEL.RANDOM ?? "随机分配" },
  { value: "WEIGHTED", label: COLLECTION_MODE_LABEL.WEIGHTED ?? "按权重分配" },
];

/**
 * Human-unit order & amount deduplication policy fields.
 * Converts seconds <-> minutes transparently while persisting exact backend seconds.
 */
export function OrderPolicyCard({
  value,
  onChange,
  disabled = false,
}: {
  value: SitePolicy["orders"];
  onChange: (next: SitePolicy["orders"]) => void;
  disabled?: boolean;
}) {
  const allowZero = Boolean(value.allow_zero_amount_offset);
  const mode = value.amount_offset_mode ?? "INCREASE";
  const minOffset = allowZero ? 0 : 1;
  const onlyOriginalPrice = allowZero && value.amount_offset_maximum_cents === 0;
  const offsetBadgeText = onlyOriginalPrice
    ? "仅原价"
    : (mode === "DECREASE" ? "−" : mode === "BIDIRECTIONAL" ? "±" : "+") +
      money(value.amount_offset_maximum_cents);
  const exampleCandidates = amountCandidates(8000, mode, value.amount_offset_maximum_cents, allowZero).slice(0, 4);
  const ttlMinutes = Math.max(1, Math.min(30, Math.round(value.order_ttl_seconds / 60)));
  const cooldownMinutes = Math.max(
    1,
    Math.min(60, Math.round(value.amount_reuse_cooldown_seconds / 60)),
  );
  const [pendingText, setPendingText] = useState(
    value.pending_order_limit === null || value.pending_order_limit === undefined
      ? ""
      : String(value.pending_order_limit),
  );
  const pendingFocusedRef = useRef(false);

  useEffect(() => {
    if (pendingFocusedRef.current) return;
    setPendingText(
      value.pending_order_limit === null || value.pending_order_limit === undefined
        ? ""
        : String(value.pending_order_limit),
    );
  }, [value.pending_order_limit]);

  return (
    <FieldGroup>
      <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
        <Field>
          <FieldLabel htmlFor="op-ttl">订单有效期（分钟）</FieldLabel>
          <IntegerInput
            id="op-ttl"
            min={1}
            max={30}
            value={ttlMinutes}
            fallback={ttlMinutes}
            disabled={disabled}
            className="tabular-nums"
            onCommit={(m) =>
              onChange({
                ...value,
                order_ttl_seconds: Math.max(60, Math.min(1800, m * 60)),
              })
            }
          />
          <div className="flex flex-wrap gap-1.5 pt-1">
            {TTL_MINUTE_PRESETS.map((m) => {
              const active = value.order_ttl_seconds === m * 60;
              return (
                <Button
                  key={m}
                  type="button"
                  size="xs"
                  variant="outline"
                  aria-pressed={active}
                  disabled={disabled}
                  className={cn(
                    "tabular-nums",
                    active && "border-foreground bg-accent font-medium text-accent-foreground",
                  )}
                  onClick={() => onChange({ ...value, order_ttl_seconds: m * 60 })}
                >
                  {m} 分钟
                </Button>
              );
            })}
          </div>
          <FieldDescription>1–30 分钟。到期后收银台停止展示付款码。</FieldDescription>
        </Field>

        <Field>
          <FieldLabel htmlFor="op-cooldown">同一金额的复用间隔（分钟）</FieldLabel>
          <IntegerInput
            id="op-cooldown"
            min={1}
            max={60}
            value={cooldownMinutes}
            fallback={cooldownMinutes}
            disabled={disabled}
            className="tabular-nums"
            onCommit={(m) =>
              onChange({
                ...value,
                amount_reuse_cooldown_seconds: Math.max(60, Math.min(3600, m * 60)),
              })
            }
          />
          <div className="flex flex-wrap gap-1.5 pt-1">
            {COOLDOWN_MINUTE_PRESETS.map((m) => {
              const active = value.amount_reuse_cooldown_seconds === m * 60;
              return (
                <Button
                  key={m}
                  type="button"
                  size="xs"
                  variant="outline"
                  aria-pressed={active}
                  disabled={disabled}
                  className={cn(
                    "tabular-nums",
                    active && "border-foreground bg-accent font-medium text-accent-foreground",
                  )}
                  onClick={() =>
                    onChange({ ...value, amount_reuse_cooldown_seconds: m * 60 })
                  }
                >
                  {m} 分钟
                </Button>
              );
            })}
          </div>
          <FieldDescription>1–60 分钟。等待期间，该账号不会把同一应付金额分给新订单。</FieldDescription>
        </Field>

        <Field>
          <FieldLabel htmlFor="op-pending-limit">待付款订单数上限（可选）</FieldLabel>
          <Input
            id="op-pending-limit"
            type="number"
            min={1}
            step={1}
            value={pendingText}
            disabled={disabled}
            placeholder="不限制"
            className="tabular-nums"
            onFocus={() => {
              pendingFocusedRef.current = true;
            }}
            onChange={(e) => {
              const raw = e.target.value;
              setPendingText(raw);
              const trimmed = raw.trim();
              if (!trimmed) {
                onChange({ ...value, pending_order_limit: null });
                return;
              }
              const parsed = Number(trimmed);
              if (Number.isInteger(parsed) && parsed >= 1) {
                onChange({ ...value, pending_order_limit: parsed });
              }
            }}
            onBlur={() => {
              pendingFocusedRef.current = false;
              const trimmed = pendingText.trim();
              if (!trimmed) {
                setPendingText("");
                if (value.pending_order_limit !== null) {
                  onChange({ ...value, pending_order_limit: null });
                }
                return;
              }
              const parsed = Number(trimmed);
              if (!Number.isFinite(parsed) || parsed < 1) {
                const next = value.pending_order_limit;
                setPendingText(next === null || next === undefined ? "" : String(next));
              } else {
                const clamped = Math.max(1, Math.round(parsed));
                setPendingText(String(clamped));
                if (clamped !== value.pending_order_limit) {
                  onChange({ ...value, pending_order_limit: clamped });
                }
              }
            }}
          />
        </Field>
      </div>

      <div className="flex flex-col gap-4 border-t pt-5">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field>
            <FieldLabel id="op-offset-mode-label">调价方式</FieldLabel>
            <ToggleGroup
              variant="outline"
              spacing={0}
              value={[mode]}
              disabled={disabled}
              aria-labelledby="op-offset-mode-label"
              className="w-full"
              onValueChange={(next) => {
                const picked = next[0];
                if (
                  picked === "INCREASE" ||
                  picked === "DECREASE" ||
                  picked === "BIDIRECTIONAL"
                ) {
                  onChange({ ...value, amount_offset_mode: picked });
                }
              }}
            >
              {AMOUNT_OFFSET_MODE_OPTIONS.map((opt) => (
                <ToggleGroupItem key={opt.value} value={opt.value} className="min-w-0 flex-1">
                  {opt.label}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
            {mode === "BIDIRECTIONAL" && !onlyOriginalPrice && (
              <FieldDescription>优先选离原价最近的金额，相差一样时先加价。</FieldDescription>
            )}
          </Field>

          <Field>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <FieldLabel htmlFor="op-max-offset">调价上限（分）</FieldLabel>
              <Badge variant="secondary" className="font-mono tabular-nums">
                {offsetBadgeText}
              </Badge>
            </div>
            <IntegerInput
              id="op-max-offset"
              min={minOffset}
              max={99}
              value={value.amount_offset_maximum_cents}
              fallback={Math.max(minOffset, Math.min(99, value.amount_offset_maximum_cents))}
              disabled={disabled}
              className="tabular-nums"
              onCommit={(n) =>
                onChange({
                  ...value,
                  amount_offset_maximum_cents: Math.max(minOffset, Math.min(99, n)),
                })
              }
            />
            <div className="flex flex-wrap gap-1.5 pt-1">
              {OFFSET_CENT_PRESETS.map((cents) => {
                const active = value.amount_offset_maximum_cents === cents;
                return (
                  <Button
                    key={cents}
                    type="button"
                    size="xs"
                    variant="outline"
                    aria-pressed={active}
                    disabled={disabled}
                    className={cn(
                      "tabular-nums",
                      active && "border-foreground bg-accent font-medium text-accent-foreground",
                    )}
                    onClick={() => onChange({ ...value, amount_offset_maximum_cents: cents })}
                  >
                    {cents} 分
                  </Button>
                );
              })}
            </div>
            {allowZero && !onlyOriginalPrice && <FieldDescription>设为 0 时只按原价收款。</FieldDescription>}
          </Field>
        </div>

        <Field
          orientation="horizontal"
          className="items-center justify-between gap-4 border-t pt-3.5"
        >
          <div className="flex min-w-0 flex-col gap-0.5">
            <FieldLabel htmlFor="op-allow-zero">优先按原价收款</FieldLabel>
            <FieldDescription>
              {!allowZero
                ? "每笔新订单都调价。"
                : onlyOriginalPrice
                  ? "只收原价，金额被占用或冷却时需等待。"
                  : "原价被占用或仍在冷却时才调价。"}
            </FieldDescription>
          </div>
          <Switch
            id="op-allow-zero"
            checked={allowZero}
            disabled={disabled}
            className="shrink-0"
            onCheckedChange={(checked) => {
              const nextAllow = Boolean(checked);
              onChange({
                ...value,
                allow_zero_amount_offset: nextAllow,
                amount_offset_maximum_cents:
                  !nextAllow && value.amount_offset_maximum_cents < 1
                    ? 1
                    : value.amount_offset_maximum_cents,
              });
            }}
          />
        </Field>

        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg bg-muted/50 px-3 py-2.5 text-xs" aria-live="polite">
          <span className="text-muted-foreground">原价 ¥80.00 时的应付示例</span>
          <span className="min-w-0 tabular-nums">
            {exampleCandidates.map((amount, index) => (
              <Fragment key={amount}>{index > 0 && <>、<wbr /></>}{money(amount)}</Fragment>
            ))}
          </span>
        </div>
      </div>
    </FieldGroup>
  );
}

/**
 * Progressive-disclosure webhook retry & backoff tuning.
 * Folded by default so everyday merchants aren't greeted by raw ms/backoff knobs.
 */
export function NotificationPolicyCard({
  value,
  onChange,
  disabled = false,
  defaultOpen = false,
}: {
  value: SitePolicy["notification_delivery"];
  onChange: (next: SitePolicy["notification_delivery"]) => void;
  disabled?: boolean;
  defaultOpen?: boolean;
}) {
  const timeoutSec = Math.max(1, Math.min(30, Math.round(value.timeout_milliseconds / 1000)));
  const summaryHint = `超时 ${timeoutSec} 秒 · 最多 ${value.maximum_attempts} 次`;

  return (
    <Disclosure
      variant="bordered"
      label="回调超时与重试"
      hint={summaryHint}
      defaultOpen={defaultOpen}
    >
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Field>
          <FieldLabel htmlFor="np-timeout">单次请求超时（秒）</FieldLabel>
          <IntegerInput
            id="np-timeout"
            min={1}
            max={30}
            value={timeoutSec}
            fallback={timeoutSec}
            disabled={disabled}
            className="tabular-nums"
            onCommit={(s) =>
              onChange({
                ...value,
                timeout_milliseconds: Math.max(1000, Math.min(30000, s * 1000)),
              })
            }
          />
          <FieldDescription>1–30 秒。</FieldDescription>
        </Field>

        <Field>
          <FieldLabel htmlFor="np-attempts">最大尝试次数</FieldLabel>
          <IntegerInput
            id="np-attempts"
            min={1}
            max={100}
            value={value.maximum_attempts}
            fallback={value.maximum_attempts}
            disabled={disabled}
            className="tabular-nums"
            onCommit={(n) => onChange({ ...value, maximum_attempts: Math.max(1, Math.min(100, n)) })}
          />
          <FieldDescription>1–100 次，含首次发送。达到上限后停止自动重试。</FieldDescription>
        </Field>

        <Field>
          <FieldLabel htmlFor="np-base">初始重试间隔（秒）</FieldLabel>
          <IntegerInput
            id="np-base"
            min={1}
            max={3600}
            value={value.retry_base_seconds}
            fallback={value.retry_base_seconds}
            disabled={disabled}
            className="tabular-nums"
            onCommit={(n) =>
              onChange({ ...value, retry_base_seconds: Math.max(1, Math.min(3600, n)) })
            }
          />
          <FieldDescription>1–3600 秒。之后逐步延长。</FieldDescription>
        </Field>

        <Field>
          <FieldLabel htmlFor="np-max">最大重试间隔（秒）</FieldLabel>
          <IntegerInput
            id="np-max"
            min={1}
            max={86400}
            value={value.retry_maximum_seconds}
            fallback={value.retry_maximum_seconds}
            disabled={disabled}
            className="tabular-nums"
            onCommit={(n) =>
              onChange({ ...value, retry_maximum_seconds: Math.max(1, Math.min(86400, n)) })
            }
          />
          <FieldDescription>1–86400 秒，不能短于初始间隔。</FieldDescription>
        </Field>
      </div>
      {value.retry_maximum_seconds < value.retry_base_seconds && (
        <p className="mt-3 flex items-center gap-1.5 text-xs text-warning-foreground">
          <AlertCircleIcon className="size-3.5 shrink-0" aria-hidden="true" />
          最大重试间隔至少为 {value.retry_base_seconds} 秒。
        </p>
      )}
    </Disclosure>
  );
}

export function CollectionRoutingCard({
  value,
  accounts,
  onChange,
  disabled = false,
}: {
  value: SiteCollection;
  accounts: readonly AlipayAccount[];
  onChange: (next: SiteCollection) => void;
  disabled?: boolean;
}) {
  const selectedMap = new Map(value.accounts.map((a) => [a.account_id, a.weight ?? 1]));
  const totalWeight =
    value.mode === "WEIGHTED"
      ? value.accounts.reduce((sum, a) => sum + Math.max(1, a.weight ?? 1), 0)
      : 0;

  const switchMode = (nextMode: SiteCollection["mode"]) => {
    if (nextMode === "FIXED") {
      const first =
        value.accounts[0] ?? (accounts[0] ? { account_id: accounts[0].id, weight: 1 } : undefined);
      onChange({
        mode: "FIXED",
        accounts: first ? [{ account_id: first.account_id, weight: 1 }] : [],
      });
      return;
    }
    onChange({
      mode: nextMode,
      accounts: value.accounts.map((a) => ({ account_id: a.account_id, weight: a.weight ?? 1 })),
    });
  };

  const toggleAccount = (accountId: string) => {
    if (value.mode === "FIXED") {
      onChange({ mode: "FIXED", accounts: [{ account_id: accountId, weight: 1 }] });
      return;
    }
    if (selectedMap.has(accountId)) {
      onChange({
        ...value,
        accounts: value.accounts.filter((a) => a.account_id !== accountId),
      });
    } else {
      onChange({
        ...value,
        accounts: [...value.accounts, { account_id: accountId, weight: 1 }],
      });
    }
  };

  const setWeight = (accountId: string, weight: number) => {
    const safeWeight = Number.isFinite(weight)
      ? Math.min(1_000_000, Math.max(1, Math.trunc(weight)))
      : 1;
    onChange({
      ...value,
      accounts: value.accounts.map((a) =>
        a.account_id === accountId ? { ...a, weight: safeWeight } : a,
      ),
    });
  };

  const canBalance = accounts.length >= 2;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1.5">
        <span className="text-xs font-medium text-muted-foreground">分配策略</span>
        <div>
          <ToggleGroup
            value={[value.mode]}
            onValueChange={(vals) => {
              const next = vals[0];
              if (next === "FIXED" || next === "RANDOM" || next === "WEIGHTED") {
                if (!canBalance && next !== "FIXED") return;
                switchMode(next);
              }
            }}
            variant="outline"
            size="sm"
            spacing={0}
            disabled={disabled}
            aria-label="收款账号分配策略"
            className="max-w-full"
          >
            {MODE_OPTIONS.map((opt) => (
              <ToggleGroupItem
                key={opt.value}
                value={opt.value}
                disabled={disabled || (!canBalance && opt.value !== "FIXED")}
                className="h-auto min-h-7 min-w-0 shrink whitespace-normal"
              >
                {opt.label}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </div>
        {accounts.length === 0 ? null : !canBalance ? (
          <p className="text-xs text-muted-foreground">
            再添加一个收款账号即可使用随机或按权重分配。
          </p>
        ) : value.mode !== "FIXED" && value.accounts.length < 2 ? (
          <p className="text-xs text-muted-foreground">
            已选 {value.accounts.length} 个账号，至少选 2 个才能分流。
          </p>
        ) : null}
      </div>

      {accounts.length === 0 ? (
        <p className="rounded-lg border border-dashed bg-muted/20 p-4 text-xs text-muted-foreground">
          请先到{" "}
          <Link to="/accounts" className="font-medium text-foreground underline underline-offset-4">
            收款账号
          </Link>{" "}
          添加支付宝账号并配置密钥。
        </p>
      ) : value.mode === "FIXED" ? (
        <RadioGroup
          value={value.accounts[0]?.account_id ?? ""}
          onValueChange={(nextId) => {
            if (typeof nextId === "string" && nextId) toggleAccount(nextId);
          }}
          disabled={disabled}
          aria-label="选择固定收款账号"
          className="gap-0 divide-y divide-border/70 overflow-hidden rounded-lg border bg-card"
        >
          {accounts.map((acc) => (
            <div
              key={acc.id}
              className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 transition-colors hover:bg-muted/35"
            >
              <div className="flex min-w-0 items-center gap-3">
                <RadioGroupItem id={`route-${acc.id}`} value={acc.id} disabled={disabled} />
                <div className="flex min-w-0 flex-col">
                  <FieldLabel
                    htmlFor={`route-${acc.id}`}
                    className="cursor-pointer truncate text-sm font-medium"
                  >
                    {acc.name}
                  </FieldLabel>
                  <span
                    title={acc.app_id ?? acc.id}
                    className="truncate font-mono text-xs text-muted-foreground"
                  >
                    {acc.app_id ?? shortId(acc.id)}
                  </span>
                </div>
              </div>
              <StatusDot {...accountCollectionStatus(acc)} className="text-xs" />
            </div>
          ))}
        </RadioGroup>
      ) : (
        <div className="divide-y divide-border/70 overflow-hidden rounded-lg border bg-card">
          {accounts.map((acc) => {
            const checked = selectedMap.has(acc.id);
            const weight = selectedMap.get(acc.id) ?? 1;
            return (
              <div
                key={acc.id}
                className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 transition-colors hover:bg-muted/35"
              >
                <div className="flex min-w-0 items-center gap-3">
                  <Checkbox
                    id={`route-${acc.id}`}
                    checked={checked}
                    disabled={disabled}
                    onCheckedChange={() => toggleAccount(acc.id)}
                  />
                  <div className="flex min-w-0 flex-col">
                    <FieldLabel
                      htmlFor={`route-${acc.id}`}
                      className="cursor-pointer truncate text-sm font-medium"
                    >
                      {acc.name}
                    </FieldLabel>
                    <span
                      title={acc.app_id ?? acc.id}
                      className="truncate font-mono text-xs text-muted-foreground"
                    >
                      {acc.app_id ?? shortId(acc.id)}
                    </span>
                  </div>
                </div>
                <div className="flex items-center gap-3">
                  <StatusDot {...accountCollectionStatus(acc)} className="text-xs" />
                  {value.mode === "WEIGHTED" && checked && (
                    <div className="flex items-center gap-1.5">
                      <span className="text-xs text-muted-foreground">权重</span>
                      <IntegerInput
                        min={1}
                        max={1_000_000}
                        value={weight}
                        fallback={weight}
                        disabled={disabled}
                        ariaLabel={`${acc.name} 权重`}
                        className="h-7 w-20 text-xs tabular-nums"
                        onCommit={(n) => setWeight(acc.id, n)}
                      />
                      {totalWeight > 0 && (
                        <span className="min-w-10 text-right font-mono text-[11px] text-muted-foreground tabular-nums">
                          {(() => {
                            const pct = (Math.max(1, weight) / totalWeight) * 100;
                            return pct > 0 && pct < 1 ? "<1%" : `${Math.round(pct)}%`;
                          })()}
                        </span>
                      )}
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
