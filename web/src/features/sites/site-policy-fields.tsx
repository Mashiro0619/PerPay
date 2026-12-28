import { Fragment, useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { AlertCircleIcon } from "lucide-react";
import { cn } from "cn";
import { accountCollectionStatus, COLLECTION_MODE_LABEL } from "@/lib/labels";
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

function useNumberText(value: number | null | undefined) {
  const [text, setText] = useState(() => String(value ?? ""));
  const focused = useRef(false);

  useEffect(() => {
    if (!focused.current) setText(String(value ?? ""));
  }, [value]);

  return { text, setText, focused };
}

function clamp(value: number, min: number, max: number) {
  return Math.max(min, Math.min(value, max));
}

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
  const { text, setText, focused } = useNumberText(value);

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
        focused.current = true;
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
        focused.current = false;
        const parsed = Number(text);
        const next = !text.trim() || !Number.isFinite(parsed)
          ? fallback
          : clamp(Math.round(parsed), min ?? -Infinity, max ?? Infinity);
        setText(String(next));
        if (value !== next) onCommit(next);
      }}
    />
  );
}

const MINUTE_FIELDS = [
  {
    key: "order_ttl_seconds",
    id: "op-ttl",
    label: "订单有效期（分钟）",
    max: 30,
    description: "1–30 分钟。到期后收银台停止展示付款码。",
  },
  {
    key: "amount_reuse_cooldown_seconds",
    id: "op-cooldown",
    label: "同一金额的复用间隔（分钟）",
    max: 60,
    description: "1–60 分钟。等待期间，该账号不会把同一应付金额分给新订单。",
  },
] as const;

const RETRY_FIELDS = [
  {
    key: "timeout_milliseconds",
    id: "np-timeout",
    max: 30,
    label: "单次请求超时（秒）",
    hint: "1–30 秒。",
  },
  {
    key: "maximum_attempts",
    id: "np-attempts",
    max: 100,
    label: "最大尝试次数",
    hint: "1–100 次，含首次发送。达到上限后停止自动重试。",
  },
  {
    key: "retry_base_seconds",
    id: "np-base",
    max: 3600,
    label: "初始重试间隔（秒）",
    hint: "1–3600 秒。之后逐步延长。",
  },
  {
    key: "retry_maximum_seconds",
    id: "np-max",
    max: 86400,
    label: "最大重试间隔（秒）",
    hint: "1–86400 秒，不能短于初始间隔。",
  },
] as const;

function Presets({
  value, choices, unit, disabled, onSelect,
}: {
  value: number;
  choices: readonly number[];
  unit: string;
  disabled: boolean;
  onSelect: (next: number) => void;
}) {
  return (
    <div className="flex flex-wrap gap-1.5 pt-1">
      {choices.map((choice) => (
        <Button
          key={choice}
          type="button"
          size="xs"
          variant="outline"
          aria-pressed={value === choice}
          disabled={disabled}
          className={cn(
            "tabular-nums",
            value === choice && "border-foreground bg-accent font-medium text-accent-foreground",
          )}
          onClick={() => onSelect(choice)}
        >
          {choice} {unit}
        </Button>
      ))}
    </div>
  );
}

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
  const { text: pendingText, setText: setPendingText, focused: pendingFocused } =
    useNumberText(value.pending_order_limit);

  return (
    <FieldGroup>
      <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
        {MINUTE_FIELDS.map(({ key, id, label, max, description }) => {
          const minutes = clamp(Math.round(value[key] / 60), 1, max);
          const setMinutes = (next: number) => onChange({ ...value, [key]: clamp(next, 1, max) * 60 });
          return (
            <Field key={key}>
              <FieldLabel htmlFor={id}>{label}</FieldLabel>
              <IntegerInput
                id={id}
                min={1}
                max={max}
                value={minutes}
                fallback={minutes}
                disabled={disabled}
                className="tabular-nums"
                onCommit={setMinutes}
              />
              <Presets
                value={value[key] / 60}
                choices={[5, 15, 30]}
                unit="分钟"
                disabled={disabled}
                onSelect={setMinutes}
              />
              <FieldDescription>{description}</FieldDescription>
            </Field>
          );
        })}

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
              pendingFocused.current = true;
            }}
            onChange={(e) => {
              const raw = e.target.value;
              setPendingText(raw);
              const parsed = Number(raw);
              if (!raw.trim()) onChange({ ...value, pending_order_limit: null });
              else if (Number.isInteger(parsed) && parsed >= 1) {
                onChange({ ...value, pending_order_limit: parsed });
              }
            }}
            onBlur={() => {
              pendingFocused.current = false;
              const parsed = Number(pendingText);
              const next = !pendingText.trim()
                ? null
                : Number.isFinite(parsed) && parsed >= 1 ? Math.round(parsed) : value.pending_order_limit;
              setPendingText(String(next ?? ""));
              if (next !== value.pending_order_limit) onChange({ ...value, pending_order_limit: next });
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
            <Presets
              value={value.amount_offset_maximum_cents}
              choices={OFFSET_CENT_PRESETS}
              unit="分"
              disabled={disabled}
              onSelect={(cents) => onChange({ ...value, amount_offset_maximum_cents: cents })}
            />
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

export function SitePolicyFields({
  policy,
  onChange,
  disabled,
  retryReveal = 0,
}: {
  policy: SitePolicy;
  onChange: (next: SitePolicy) => void;
  disabled: boolean;
  retryReveal?: number;
}) {
  const value = policy.notification_delivery;
  const timeoutSec = Math.max(1, Math.min(30, Math.round(value.timeout_milliseconds / 1000)));
  const summaryHint = `超时 ${timeoutSec} 秒 · 最多 ${value.maximum_attempts} 次`;

  return (
    <div className="flex flex-col gap-5">
      <OrderPolicyCard
        value={policy.orders}
        disabled={disabled}
        onChange={orders => onChange({ ...policy, orders })}
      />
      <Disclosure
        key={retryReveal}
        variant="bordered"
        label="回调超时与重试"
        hint={summaryHint}
        defaultOpen={retryReveal > 0}
      >
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          {RETRY_FIELDS.map(({ key, id, label, max, hint }) => {
            const timeout = key === "timeout_milliseconds";
            const current = timeout ? timeoutSec : value[key];
            return (
              <Field key={key}>
                <FieldLabel htmlFor={id}>{label}</FieldLabel>
                <IntegerInput
                  id={id}
                  min={1}
                  max={max}
                  value={current}
                  fallback={current}
                  disabled={disabled}
                  className="tabular-nums"
                  onCommit={(n) => {
                    const input = clamp(n, 1, max);
                    const next = { ...value, [key]: timeout ? input * 1000 : input };
                    onChange({ ...policy, notification_delivery: next });
                  }}
                />
                <FieldDescription>{hint}</FieldDescription>
              </Field>
            );
          })}
        </div>
        {value.retry_maximum_seconds < value.retry_base_seconds && (
          <p className="mt-3 flex items-center gap-1.5 text-xs text-warning-foreground">
            <AlertCircleIcon className="size-3.5 shrink-0" aria-hidden="true" />
            最大重试间隔至少为 {value.retry_base_seconds} 秒。
          </p>
        )}
      </Disclosure>
    </div>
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
    const accounts = selectedMap.has(accountId)
      ? value.accounts.filter((a) => a.account_id !== accountId)
      : [...value.accounts, { account_id: accountId, weight: 1 }];
    onChange({ ...value, accounts });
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

  const accountRows = accounts.map((acc) => {
    const fixed = value.mode === "FIXED";
    const checked = selectedMap.has(acc.id);
    const weight = selectedMap.get(acc.id) ?? 1;
    const share = totalWeight > 0 ? (Math.max(1, weight) / totalWeight) * 100 : null;
    const status = <StatusDot {...accountCollectionStatus(acc)} className="text-xs" />;
    return (
      <div
        key={acc.id}
        className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 transition-colors hover:bg-muted/35"
      >
        <div className="flex min-w-0 items-center gap-3">
          {fixed ? (
            <RadioGroupItem id={`route-${acc.id}`} value={acc.id} disabled={disabled} />
          ) : (
            <Checkbox
              id={`route-${acc.id}`}
              checked={checked}
              disabled={disabled}
              onCheckedChange={() => toggleAccount(acc.id)}
            />
          )}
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
        {fixed ? status : (
          <div className="flex items-center gap-3">
            {status}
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
                {share !== null && (
                  <span className="min-w-10 text-right font-mono text-[11px] text-muted-foreground tabular-nums">
                    {share > 0 && share < 1 ? "<1%" : `${Math.round(share)}%`}
                  </span>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    );
  });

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
          {accountRows}
        </RadioGroup>
      ) : (
        <div className="divide-y divide-border/70 overflow-hidden rounded-lg border bg-card">
          {accountRows}
        </div>
      )}
    </div>
  );
}
