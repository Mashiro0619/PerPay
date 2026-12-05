import { useId } from "react";
import { useQuery } from "@tanstack/react-query";
import { Scale, Shuffle, Target } from "lucide-react";
import {
  accountChoiceLabel,
  accountState,
  alipayAccountsQuery,
  type AlipayAccount,
  type SiteCollection,
} from "@/lib/alipay-accounts";
import { cn } from "@/lib/utils";
import { Link } from "@/navigation";
import { StatusPill } from "@/components/admin/status-pill";
import { ErrorNotice, Loading } from "@/components/request-state";
import { buttonVariants } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
  FieldTitle,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Slider } from "@/components/ui/slider";

const MODES = [
  {
    value: "FIXED",
    label: "指定单一账号",
    description: "所有新订单固定分配到同一个支付宝收款号。",
    icon: Target,
  },
  {
    value: "RANDOM",
    label: "多号随机均分",
    description: "在已勾选的可用账号间等概率轮询分配，分散并发金额槽位。",
    icon: Shuffle,
  },
  {
    value: "WEIGHTED",
    label: "按权重比例分配",
    description: "为每个收款号设置流量权重（1–100），主力号承接更多订单。",
    icon: Scale,
  },
] as const;

function collectionAvailability(account: AlipayAccount): {
  label: string;
  tone: "success" | "warning" | "neutral";
} {
  if (
    account.environment !== "PRODUCTION" ||
    !account.enabled ||
    !account.configured
  ) {
    return { label: accountState(account), tone: "neutral" };
  }
  if (!account.health) return { label: "状态核实中", tone: "warning" };
  return account.health.collection_ready
    ? { label: "查账与收款就绪", tone: "success" }
    : { label: "暂不可收款", tone: "warning" };
}

export function SiteCollectionFields({
  value,
  onChange,
  disabled,
  error,
  hideHeading = false,
}: {
  value: SiteCollection;
  onChange: (value: SiteCollection) => void;
  disabled?: boolean;
  error?: string | undefined;
  hideHeading?: boolean;
}) {
  const accounts = useQuery(alipayAccountsQuery);

  return (
    <FieldSet disabled={disabled}>
      {hideHeading ? (
        <FieldLegend className="sr-only">收款账号分配</FieldLegend>
      ) : (
        <>
          <FieldLegend>收款账号与分配策略</FieldLegend>
          <FieldDescription>
            每笔新订单按此规则选择收款码；已生成的在途订单不受后续修改影响。
          </FieldDescription>
        </>
      )}

      {accounts.isError && (
        <ErrorNotice
          error={accounts.error}
          retry={() => void accounts.refetch()}
          retainedData={value.accounts.length > 0 || Boolean(accounts.data)}
        />
      )}

      {accounts.isPending && value.accounts.length === 0 ? (
        <Loading label="正在读取收款账号…" />
      ) : accounts.data ? (
        <CollectionChoices
          accounts={accounts.data.data}
          value={value}
          onChange={onChange}
          disabled={disabled}
          error={error}
        />
      ) : null}
    </FieldSet>
  );
}

export function CollectionChoices({
  accounts,
  value,
  onChange,
  disabled,
  error,
}: {
  accounts: readonly AlipayAccount[];
  value: SiteCollection;
  onChange: (value: SiteCollection) => void;
  disabled?: boolean;
  error?: string | undefined;
}) {
  const id = useId();
  const production = accounts.filter((a) => a.environment === "PRODUCTION");
  const eligible = production.filter((a) => a.enabled && a.configured);
  const eligibleIds = new Set(eligible.map((a) => a.id));
  const selectedIds = new Set(value.accounts.map((a) => a.account_id));
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const boundInactive = value.accounts
    .filter((entry) => !eligibleIds.has(entry.account_id))
    .map((entry) => byId.get(entry.account_id))
    .filter((acc): acc is AlipayAccount => Boolean(acc));
  const missingBoundIds = value.accounts
    .filter((entry) => !byId.has(entry.account_id))
    .map((entry) => entry.account_id);
  const displayAccounts = [...eligible, ...boundInactive];
  const singleOnly =
    eligible.length === 1 &&
    boundInactive.length === 0 &&
    missingBoundIds.length === 0;

  if (eligible.length === 0 && boundInactive.length === 0 && missingBoundIds.length === 0) {
    return (
      <div className="rounded-xl border border-dashed p-5 text-sm">
        <p className="font-medium text-foreground">暂无可用的支付宝收款账号</p>
        <p className="mt-1 text-xs text-muted-foreground">
          请先前往收款渠道完成应用密钥与收款码配置，并开启接收新订单。
        </p>
        <Link
          global
          to="/settings/accounts"
          className={cn(buttonVariants({ variant: "outline", size: "sm" }), "mt-3")}
        >
          前往配置收款渠道
        </Link>
      </div>
    );
  }

  function changeMode(nextMode: SiteCollection["mode"]) {
    if (nextMode === "FIXED") {
      const first =
        value.accounts[0]?.account_id ?? eligible[0]?.id ?? displayAccounts[0]?.id ?? "";
      onChange({
        mode: "FIXED",
        accounts: first ? [{ account_id: first, weight: 1 }] : [],
      });
      return;
    }
    const current =
      value.accounts.length > 0
        ? value.accounts
        : eligible.slice(0, 1).map((a) => ({ account_id: a.id, weight: 1 }));
    onChange({ mode: nextMode, accounts: current });
  }

  const fixedOptions = [
    ...displayAccounts.map((acc) => {
      const inactive = !eligibleIds.has(acc.id);
      const baseLabel = accountChoiceLabel(acc, accounts);
      return {
        value: acc.id,
        label: inactive ? `${baseLabel}（${accountState(acc)}）` : baseLabel,
      };
    }),
    ...missingBoundIds.map((missingId) => ({
      value: missingId,
      label: `${missingId}（账号不存在）`,
    })),
  ];

  if (singleOnly && value.mode === "FIXED") {
    const lone = eligible[0]!;
    const avail = collectionAvailability(lone);
    const assigned = value.accounts[0]?.account_id === lone.id;
    return (
      <FieldGroup>
        <Field data-invalid={Boolean(error)}>
          <FieldLabel>当前可用收款账号</FieldLabel>
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-card px-4 py-3">
            <div className="min-w-0">
              <div className="truncate text-sm font-medium text-foreground">
                {accountChoiceLabel(lone, production)}
              </div>
              <div className="truncate font-mono text-xs text-muted-foreground">
                {lone.app_id ? `AppID: ${lone.app_id}` : lone.id}
              </div>
            </div>
            <div className="flex items-center gap-2">
              <StatusPill tone={avail.tone} dot={false}>
                {avail.label}
              </StatusPill>
              {!assigned && (
                <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs">
                  <Checkbox
                    checked={assigned}
                    onCheckedChange={(checked) => {
                      if (checked) {
                        onChange({
                          mode: "FIXED",
                          accounts: [{ account_id: lone.id, weight: 1 }],
                        });
                      }
                    }}
                  />
                  <span>绑定此账号</span>
                </label>
              )}
            </div>
          </div>
          <FieldDescription>
            当前仅有 1 个可用收款账号，默认固定分配。添加 2 个及以上账号后可开启随机均分或权重分流。
            <Link
              global
              to="/settings/accounts/new"
              className="ml-1 whitespace-nowrap underline underline-offset-4"
            >
              添加收款账号
            </Link>
          </FieldDescription>
          {error && <FieldError>{error}</FieldError>}
        </Field>
      </FieldGroup>
    );
  }

  return (
    <FieldGroup>
      {eligible.length === 0 && (
        <div className="rounded-xl border border-amber-500/30 bg-amber-500/8 px-4 py-3 text-xs text-foreground">
          当前绑定的收款账号均已暂停或未完成配置，新订单将无法分配收款码。请先前往
          <Link
            global
            to="/settings/accounts"
            className="mx-1 font-medium underline underline-offset-4"
          >
            收款渠道
          </Link>
          恢复或添加可用账号。
        </div>
      )}

      {/* Official shadcn RadioGroup Choice Cards */}
      {!singleOnly && (
      <Field>
        <FieldLabel>分配模式</FieldLabel>
        <RadioGroup
          value={value.mode}
          disabled={disabled}
          onValueChange={(val) => changeMode(val as SiteCollection["mode"])}
          className="grid grid-cols-1 gap-2.5 sm:grid-cols-3"
        >
          {MODES.map((m) => {
            const Icon = m.icon;
            const checked = value.mode === m.value;
            return (
              <FieldLabel
                key={m.value}
                htmlFor={`${id}-mode-${m.value}`}
                className={cn(
                  "cursor-pointer rounded-xl border p-3.5 transition-colors",
                  checked
                    ? "border-primary bg-primary/4 ring-1 ring-primary/25"
                    : "hover:bg-muted/40",
                )}
              >
                <Field orientation="horizontal" className="items-start gap-2.5">
                  <RadioGroupItem
                    id={`${id}-mode-${m.value}`}
                    value={m.value}
                    className="mt-0.5"
                  />
                  <FieldContent className="gap-1">
                    <FieldTitle className="flex items-center gap-1.5 text-sm font-medium">
                      <Icon className="size-3.5 text-muted-foreground" />
                      {m.label}
                    </FieldTitle>
                    <FieldDescription className="text-xs leading-snug">
                      {m.description}
                    </FieldDescription>
                  </FieldContent>
                </Field>
              </FieldLabel>
            );
          })}
        </RadioGroup>
      </Field>
      )}

      {value.mode === "FIXED" ? (
        <Field data-invalid={Boolean(error)} className="max-w-md">
          <FieldLabel htmlFor={`${id}-fixed-account`}>选择收款账号</FieldLabel>
          <Select
            items={fixedOptions}
            value={value.accounts[0]?.account_id ?? ""}
            onValueChange={(nextId) => {
              if (nextId) {
                onChange({
                  mode: "FIXED",
                  accounts: [{ account_id: nextId, weight: 1 }],
                });
              }
            }}
          >
            <SelectTrigger id={`${id}-fixed-account`} className="w-full">
              <SelectValue placeholder="请选择收款账号" />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                {fixedOptions.map((opt) => (
                  <SelectItem key={opt.value} value={opt.value}>
                    {opt.label}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
          {error && <FieldError>{error}</FieldError>}
        </Field>
      ) : (
        <Field data-invalid={Boolean(error)}>
          <FieldLabel>参与轮询的支付宝账号</FieldLabel>
          <div className="flex flex-col divide-y rounded-xl border bg-card">
            {displayAccounts.map((acc) => {
              const entry = value.accounts.find((a) => a.account_id === acc.id);
              const checked = selectedIds.has(acc.id);
              const avail = collectionAvailability(acc);
              const inactive = !eligibleIds.has(acc.id);

              return (
                <div
                  key={acc.id}
                  className={cn(
                    "flex flex-wrap items-center justify-between gap-4 px-4 py-3",
                    inactive && "bg-muted/25",
                  )}
                >
                  <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-3">
                    <Checkbox
                      checked={checked}
                      disabled={inactive && !checked}
                      onCheckedChange={(nextChecked) => {
                        const nextAccounts = nextChecked
                          ? [
                              ...value.accounts,
                              { account_id: acc.id, weight: 10 },
                            ]
                          : value.accounts.filter((a) => a.account_id !== acc.id);
                        onChange({ mode: value.mode, accounts: nextAccounts });
                      }}
                    />
                    <div className="min-w-0">
                      <div className="truncate text-sm font-medium">
                        {accountChoiceLabel(acc, accounts)}
                      </div>
                      <div className="truncate font-mono text-xs text-muted-foreground">
                        {acc.app_id ? `AppID: ${acc.app_id}` : acc.id}
                      </div>
                    </div>
                  </label>

                  <div className="flex items-center gap-3">
                    <StatusPill tone={inactive ? "warning" : avail.tone} dot={false}>
                      {avail.label}
                    </StatusPill>

                    {value.mode === "WEIGHTED" && checked && entry && !singleOnly && (
                      <div className="flex items-center gap-2.5">
                        <div className="hidden w-24 sm:block">
                          <Slider
                            min={1}
                            max={100}
                            value={[entry.weight ?? 1]}
                            onValueChange={(vals) => {
                              const w = Array.isArray(vals) ? vals[0] : vals;
                              if (typeof w === "number") {
                                onChange({
                                  mode: "WEIGHTED",
                                  accounts: value.accounts.map((item) =>
                                    item.account_id === acc.id
                                      ? { ...item, weight: w }
                                      : item,
                                  ),
                                });
                              }
                            }}
                          />
                        </div>
                        <Input
                          type="number"
                          inputMode="numeric"
                          min={1}
                          max={100}
                          value={entry.weight ?? 1}
                          onChange={(e) => {
                            const w = Math.max(
                              1,
                              Math.min(100, Number(e.target.value) || 1),
                            );
                            onChange({
                              mode: "WEIGHTED",
                              accounts: value.accounts.map((item) =>
                                item.account_id === acc.id
                                  ? { ...item, weight: w }
                                  : item,
                              ),
                            });
                          }}
                          className="h-10 w-18 text-right tabular-nums md:h-7 md:w-16"
                        />
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
          {error && <FieldError>{error}</FieldError>}
        </Field>
      )}
    </FieldGroup>
  );
}
