import { useEffect, useId, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  api,
  ApiError,
  queryClient,
  result,
  type CreateSiteRequest,
  type SiteConfiguration,
} from "@/api/client";
import { useDirtyDraft, useOperationNavigation } from "@/drafts";
import {
  alipayAccountsQuery,
  defaultSiteCollection,
  type AlipayAccount,
} from "@/lib/alipay-accounts";
import { useFixedOperation } from "@/lib/fixed-operation";
import { createOperationKey } from "@/lib/idempotency";
import { Link, useDetailBack, useNavigate } from "@/navigation";
import {
  PageHeader,
  PageShell,
  SettingsSectionRow,
} from "@/components/admin/page-shell";
import { useSuccessToast } from "@/components/Feedback";
import { OperationNavigationDialog } from "@/components/operation-navigation-dialog";
import { OperationRecoveryNotice } from "@/components/operation-recovery-notice";
import { ErrorNotice, QueryView } from "@/components/request-state";
import { CollectionChoices } from "@/components/site-collection-fields";
import { SiteTextField } from "@/components/SitePolicyFields";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardFooter } from "@/components/ui/card";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@/components/ui/empty";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldSet,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Separator } from "@/components/ui/separator";
import { Spinner } from "@/components/ui/spinner";

type CreateSiteProps = {
  onCreated?: (clientId: string) => void;
  onRefreshLockChange?: (locked: boolean) => void;
};

export default function CreateSite({
  onCreated,
  onRefreshLockChange,
}: CreateSiteProps = {}) {
  const embedded = Boolean(onCreated);
  const back = useDetailBack("/sites", "返回商户网站", { global: true });
  const accounts = useQuery(alipayAccountsQuery);
  const hasEligibleAccounts =
    accounts.data?.data.some(
      (account) =>
        account.environment === "PRODUCTION" &&
        account.enabled &&
        account.configured,
    ) ?? false;
  const defaults = useQuery({
    queryKey: ["site-create-defaults"],
    queryFn: ({ signal }) => result(api.getSiteDefaults({ signal })),
    enabled: hasEligibleAccounts,
    staleTime: 0,
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });

  const inner = (
    <QueryView query={accounts}>
      {(accountResponse) => {
        const eligible = accountResponse.data.some(
          (account) =>
            account.environment === "PRODUCTION" &&
            account.enabled &&
            account.configured,
        );
        if (!eligible) {
          return (
            <Card className="py-8">
              <Empty>
                <EmptyHeader>
                  <EmptyTitle>请先配置可用的支付宝收款账号</EmptyTitle>
                  <EmptyDescription>
                    完成支付宝开放平台密钥与收款码配置并启用账号后，即可创建商户网站。
                  </EmptyDescription>
                </EmptyHeader>
                <EmptyContent>
                  <Link global to="/settings/accounts" className={buttonVariants()}>
                    前往配置收款渠道
                  </Link>
                </EmptyContent>
              </Empty>
            </Card>
          );
        }
        return (
          <QueryView query={defaults}>
            {(response) => (
              <CreateSiteForm
                policy={response.data.policy}
                accounts={accountResponse.data}
                onCreated={onCreated}
                onRefreshLockChange={onRefreshLockChange}
              />
            )}
          </QueryView>
        );
      }}
    </QueryView>
  );

  if (embedded) return inner;

  return (
    <PageShell width="md">
      <PageHeader
        back={back}
        title="新建商户网站"
        description="创建后将自动生成专属 API 密钥与收银台配置，可立即接入业务系统。"
      />
      {inner}
    </PageShell>
  );
}

function CreateSiteForm({
  policy,
  accounts,
  onCreated,
  onRefreshLockChange,
}: CreateSiteProps & {
  policy: SiteConfiguration["policy"];
  accounts: readonly AlipayAccount[];
}) {
  const formId = useId();
  const [template] = useState(() => structuredClone(policy));
  const [name, setName] = useState("");
  const [clientId, setClientId] = useState("");
  const [clientIdValidation, setClientIdValidation] = useState<string>();
  const clientIdInput = useRef<HTMLInputElement>(null);
  const clientIdFieldId = formId + "-client-id";
  const [initialCollection] = useState(() => defaultSiteCollection(accounts));
  const [collection, setCollection] = useState(initialCollection);
  const creationConfirmed = useRef(false);

  const clear = useDirtyDraft(
    Boolean(name) ||
      Boolean(clientId) ||
      JSON.stringify(collection) !== JSON.stringify(initialCollection),
  );
  const navigate = useNavigate();
  const successToast = useSuccessToast();
  const key = useRef(createOperationKey());
  const form = useRef<HTMLFormElement>(null);

  const create = useFixedOperation({
    execute: (input: CreateSiteRequest, signal) =>
      result(api.createSite({ body: input, signal })),
    onSuccess: (response) => {
      creationConfirmed.current = true;
      clear();
      queryClient.setQueryData(
        ["workspace-site", response.data.client_id],
        response,
      );
      void queryClient.invalidateQueries({ queryKey: ["sites"] });
      void queryClient.invalidateQueries({ queryKey: ["site-overview"] });
      void queryClient.invalidateQueries({ queryKey: ["settings"] });
      if (onCreated) onCreated(response.data.client_id);
      else {
        successToast("商户网站已创建，请在下方生成接入密钥");
        void navigate(
          `/sites/${encodeURIComponent(response.data.client_id)}/settings/integration`,
          { global: true },
        );
      }
    },
    isSafeRejection: (error) => error instanceof ApiError && error.status === 422,
  });

  const clientIdError =
    clientIdValidation ??
    (create.error instanceof ApiError ? create.error.fields.client_id : undefined);
  const refreshLocked = create.isPending || Boolean(create.recovery);

  useEffect(() => {
    onRefreshLockChange?.(refreshLocked);
    return () => onRefreshLockChange?.(false);
  }, [onRefreshLockChange, refreshLocked]);

  const navigation = useOperationNavigation(
    create.isPending || Boolean(create.recovery),
    () => !creationConfirmed.current && (create.isBusy() || Boolean(create.recovery)),
  );

  const availableAccounts = accounts.filter(
    (account) =>
      account.environment === "PRODUCTION" &&
      account.enabled &&
      account.configured,
  );
  const [collectionError, setCollectionError] = useState<string>();

  function submit() {
    creationConfirmed.current = false;
    if (create.recovery) {
      create.submit(create.recovery);
      return;
    }
    if (!collection.accounts.length) {
      setCollectionError("请选择至少一个已配置并启用的支付宝收款账号。");
      return;
    }
    const normalizedClientId = clientId.trim();
    if (
      normalizedClientId &&
      !/^[A-Za-z0-9][A-Za-z0-9._-]{2,63}$/.test(normalizedClientId)
    ) {
      setClientIdValidation(
        "请填写 3–64 位网站 ID，首位为英文字母或数字，其余可使用英文字母、数字、点（.）、下划线（_）或连字符（-）。",
      );
      clientIdInput.current?.focus();
      return;
    }
    const configuration: SiteConfiguration = {
      name,
      accepting_orders: true,
      notifications_enabled: false,
      notification_origin: null,
      return_origin: null,
      policy: template,
      collection,
    };
    const input = {
      configuration,
      ...(normalizedClientId ? { client_id: normalizedClientId } : {}),
    };
    create.submit({ operation_id: key.current(input), ...input });
  }

  if (!availableAccounts.length && !create.recovery) {
    return (
      <Card className="py-8">
        <Empty>
          <EmptyHeader>
            <EmptyTitle>请先配置可用的支付宝收款账号</EmptyTitle>
            <EmptyDescription>
              完成支付宝开放平台密钥与收款码配置并启用账号后，即可创建商户网站。
            </EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Link global to="/settings/accounts" className={buttonVariants()}>
              前往配置收款渠道
            </Link>
          </EmptyContent>
        </Empty>
      </Card>
    );
  }

  return (
    <form
      id={formId}
      ref={form}
      className="flex flex-col gap-6"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      {create.recovery && (
        <OperationRecoveryNotice
          operationId={create.recovery.operation_id}
          conflict={create.conflict}
          error={create.error}
          focusOnError={!navigation.blocked}
        />
      )}
      <ErrorNotice error={create.recovery ? null : create.error} />

      <SettingsSectionRow
        title="站点身份标识"
        description="设置便于团队识别的网站名称，以及 API 调用时传入的唯一 Client ID。"
      >
        <Card>
          <CardContent>
            <FieldSet disabled={create.isPending || Boolean(create.recovery)}>
              <FieldGroup>
                <SiteTextField
                  label="网站名称"
                  value={name}
                  required
                  placeholder="例如：星河应用商店"
                  error={
                    create.error instanceof ApiError
                      ? create.error.fields.name
                      : undefined
                  }
                  onChange={setName}
                />
                <Field
                  data-invalid={Boolean(clientIdError)}
                  className="max-w-md"
                >
                  <FieldLabel htmlFor={clientIdFieldId}>
                    自定义 Client ID（可选）
                  </FieldLabel>
                  <Input
                    ref={clientIdInput}
                    id={clientIdFieldId}
                    value={clientId}
                    disabled={create.isPending || Boolean(create.recovery)}
                    placeholder="留空自动生成，如 shop-prod"
                    className="font-mono"
                    onChange={(e) => {
                      setClientId(e.target.value);
                      setClientIdValidation(undefined);
                    }}
                  />
                  <FieldDescription>
                    3–64 位英文、数字、连字符或下划线；留空由系统自动生成唯一 ID。
                  </FieldDescription>
                  {clientIdError && <FieldError>{clientIdError}</FieldError>}
                </Field>
              </FieldGroup>
            </FieldSet>
          </CardContent>
        </Card>
      </SettingsSectionRow>

      <Separator />

      <SettingsSectionRow
        title="绑定支付宝收款渠道"
        description="指定本站订单使用的收款账号与多号轮询/权重策略。"
      >
        <Card>
          <CardContent>
            <CollectionChoices
              accounts={accounts}
              value={collection}
              disabled={create.isPending || Boolean(create.recovery)}
              error={collectionError}
              onChange={(next) => {
                setCollection(next);
                setCollectionError(undefined);
              }}
            />
          </CardContent>
          <CardFooter className="flex-col-reverse items-stretch gap-2 border-t bg-muted/15 py-3 md:flex-row md:items-center md:justify-end">
            {!onCreated && (
              <Link
                global
                to="/sites"
                className={buttonVariants({ variant: "outline", className: "max-md:min-h-10" })}
              >
                取消
              </Link>
            )}
            <Button type="submit" className="max-md:min-h-10" disabled={create.isPending}>
              {create.isPending && <Spinner data-icon="inline-start" />}
              {create.recovery
                ? "确认上次创建结果"
                : onCreated
                  ? "创建网站并继续"
                  : "创建网站并前往接入设置"}
            </Button>
          </CardFooter>
        </Card>
      </SettingsSectionRow>

      <OperationNavigationDialog
        navigation={navigation}
        operationId={create.submitted?.operation_id}
        pending={create.isPending}
        finalFocus={() => form.current}
        onLeave={() => {
          create.stopWaiting();
        }}
      />
    </form>
  );
}
