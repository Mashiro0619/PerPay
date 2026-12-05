import { useEffect, useId, useRef, useState } from "react";
import { onlineManager, useMutation, useQuery } from "@tanstack/react-query";
import { Monitor, Receipt, Webhook } from "lucide-react";
import {
  api,
  ApiError,
  queryClient,
  result,
  type SitePolicy,
} from "@/api/client";
import { useDirtyDraft } from "@/drafts";
import {
  isOperationResultUnknown,
  useOperationWait,
} from "@/hooks/use-operation-wait";
import { waitForOperation } from "@/lib/operation-timeout";
import {
  mergeSitePolicy,
  resolveSitePolicyConflicts,
  type SiteConflictChoices,
} from "@/lib/site-configuration";
import { siteTimeoutError, siteTimeoutSeconds } from "@/lib/site-timeout";
import { PageHeader, PageShell } from "@/components/admin/page-shell";
import { MobileHeaderBack } from "@/components/site-header";
import { StickyDirtyBar, useFormSaveShortcut } from "@/components/admin/sticky-dirty-bar";
import { useDetailBack } from "@/navigation";
import { cn } from "@/lib/utils";
import { useSuccessToast } from "@/components/Feedback";
import { ErrorNotice, QueryView } from "@/components/request-state";
import { SiteConfigurationConflicts } from "@/components/site-configuration-conflicts";
import { SitePolicyFields } from "@/components/SitePolicyFields";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardFooter } from "@/components/ui/card";
import { FieldLegend, FieldSet } from "@/components/ui/field";
import { Spinner } from "@/components/ui/spinner";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

type DefaultsSnapshot = { revision: number; policy: SitePolicy };
const defaultsKey = ["site-defaults"] as const;
const sections = [
  { value: "orders", label: "订单与防撞规则", icon: Receipt },
  { value: "display", label: "收银台展示", icon: Monitor },
  { value: "integration", label: "回调重试策略", icon: Webhook },
] as const;

function latestDefaults(snapshot: DefaultsSnapshot): DefaultsSnapshot {
  const cached = queryClient.getQueryData<{ data: DefaultsSnapshot }>(defaultsKey);
  return cached && cached.data.revision > snapshot.revision ? cached.data : snapshot;
}

async function cacheDefaults(snapshot: DefaultsSnapshot, signal?: AbortSignal) {
  await queryClient.cancelQueries({ queryKey: defaultsKey, exact: true });
  signal?.throwIfAborted();
  const latest = latestDefaults(snapshot);
  queryClient.setQueryData(defaultsKey, { data: latest });
  return latest;
}

export default function SiteDefaultsPage() {
  const back = useDetailBack("/sites", "返回商户网站", { global: true });
  const query = useQuery({
    queryKey: defaultsKey,
    queryFn: async ({ signal }) => {
      const response = await result(api.getSiteDefaults({ signal }));
      return { data: latestDefaults(response.data) };
    },
    staleTime: Infinity,
    refetchOnMount: "always",
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });

  return (
    <PageShell width="md">
      <MobileHeaderBack back={back} />
      <QueryView query={query}>
        {(response) => (
          <>
            <PageHeader
              back={back}
              title="新网站默认设置"
              description="仅作为后续新建商户网站的初始模板，不会修改已创建网站的独立策略。"
            />
            <DefaultsEditor initial={response.data} />
          </>
        )}
      </QueryView>
    </PageShell>
  );
}

function DefaultsEditor({ initial }: { initial: DefaultsSnapshot }) {
  const run = useOperationWait();
  const formId = useId();
  const [section, setSection] = useState("orders");
  const formRef = useRef<HTMLFormElement>(null);
  const [saved, setSaved] = useState(initial);
  const [draft, setDraft] = useState(() => structuredClone(initial.policy));
  const [timeoutRaw, setTimeoutRaw] = useState(() =>
    siteTimeoutSeconds(initial.policy.notification_delivery.timeout_milliseconds),
  );
  const [timeoutSubmitted, setTimeoutSubmitted] = useState(false);
  const timeoutError = siteTimeoutError(timeoutRaw);
  const dirty =
    JSON.stringify(draft) !== JSON.stringify(saved.policy) ||
    timeoutRaw !==
      siteTimeoutSeconds(saved.policy.notification_delivery.timeout_milliseconds);
  const [logoProcessing, setLogoProcessing] = useState(false);
  const [logoResetToken, setLogoResetToken] = useState(0);
  const clearDraft = useDirtyDraft(dirty || logoProcessing);
  const setFeedback = useSuccessToast();
  const [needsReview, setNeedsReview] = useState(false);
  const [review, setReview] = useState<
    ({ snapshot: DefaultsSnapshot } & ReturnType<typeof mergeSitePolicy>) | null
  >(null);
  const [choices, setChoices] = useState<SiteConflictChoices>({});
  const reloadController = useRef<AbortController | null>(null);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      reloadController.current?.abort();
    };
  }, []);

  const save = useMutation({
    networkMode: "always",
    retry: false,
    mutationFn: () => {
      if (timeoutError) throw new Error(timeoutError);
      if (!onlineManager.isOnline() || !navigator.onLine)
        throw new Error("网络已断开，默认设置未提交。恢复连接后请重新提交。");
      void queryClient.invalidateQueries({
        queryKey: defaultsKey,
        exact: true,
        refetchType: "none",
      });
      return run((signal) =>
        result(
          api.updateSiteDefaults({
            body: { revision: saved.revision, policy: draft },
            signal,
          }),
        ),
      );
    },
    onSuccess: async (response) => {
      const latest = await cacheDefaults(response.data);
      if (!mounted.current) return;
      setSaved(latest);
      setDraft(structuredClone(latest.policy));
      setTimeoutRaw(
        siteTimeoutSeconds(
          latest.policy.notification_delivery.timeout_milliseconds,
        ),
      );
      setLogoResetToken((token) => token + 1);
      setNeedsReview(false);
      setReview(null);
      setChoices({});
      clearDraft();
      setFeedback("默认设置已保存");
    },
    onError: (error) => {
      if (
        !isOperationResultUnknown(error) &&
        (!(error instanceof ApiError) ||
          error.status !== 409 ||
          error.code !== "site_revision_conflict")
      )
        return;
      setNeedsReview(true);
      setReview(null);
      setChoices({});
    },
  });

  function applyReview(
    snapshot: DefaultsSnapshot,
    policy: SitePolicy,
    updateTimeout: boolean,
  ) {
    setSaved(snapshot);
    setDraft(structuredClone(policy));
    if (updateTimeout) {
      setTimeoutRaw(
        siteTimeoutSeconds(policy.notification_delivery.timeout_milliseconds),
      );
      setTimeoutSubmitted(false);
    }
    setLogoResetToken((token) => token + 1);
    setNeedsReview(false);
    setReview(null);
    setChoices({});
    save.reset();
    reload.reset();
    if (JSON.stringify(policy) === JSON.stringify(snapshot.policy)) {
      clearDraft();
      setFeedback("已是最新默认设置");
    }
  }

  const reload = useMutation({
    networkMode: "always",
    retry: false,
    mutationFn: () => {
      if (!onlineManager.isOnline() || !navigator.onLine)
        throw new Error("网络已断开，无法读取最新默认设置。");
      reloadController.current?.abort();
      const controller = new AbortController();
      reloadController.current = controller;
      return waitForOperation(controller, async (signal) => {
        const response = await result(api.getSiteDefaults({ signal }));
        return cacheDefaults(response.data, signal);
      });
    },
    onSuccess: (latest) => {
      if (!mounted.current) return;
      if (!dirty) {
        applyReview(latest, latest.policy, true);
        return;
      }
      const merged = mergeSitePolicy(saved.policy, draft, latest.policy);
      if (!merged.conflicts.length) {
        applyReview(latest, merged.policy, false);
        setFeedback("已合并最新默认设置，请核对后保存");
      } else {
        setReview({ snapshot: latest, ...merged });
        setChoices({});
      }
    },
  });

  const busy = save.isPending || reload.isPending;
  const writeResultUnknown = isOperationResultUnknown(save.error);
  const requiresReview = needsReview || review !== null || writeResultUnknown;

  function resetDefaults() {
    setDraft(structuredClone(saved.policy));
    setTimeoutRaw(
      siteTimeoutSeconds(saved.policy.notification_delivery.timeout_milliseconds),
    );
    setTimeoutSubmitted(false);
    setLogoResetToken((token) => token + 1);
    setFeedback("");
    save.reset();
  }

  useFormSaveShortcut(
    dirty && !busy && !logoProcessing && !requiresReview,
    () => {
      formRef.current?.requestSubmit();
    },
  );

  useEffect(() => {
    if (initial.revision <= saved.revision || busy) return;
    if (dirty || logoProcessing || needsReview || review !== null) {
      setNeedsReview(true);
      if (review && initial.revision > review.snapshot.revision) {
        setReview(null);
        setChoices({});
      }
      return;
    }
    setSaved(initial);
    setDraft(structuredClone(initial.policy));
    setTimeoutRaw(
      siteTimeoutSeconds(initial.policy.notification_delivery.timeout_milliseconds),
    );
    setLogoResetToken((token) => token + 1);
  }, [initial, saved.revision, dirty, logoProcessing, needsReview, review, busy]);

  return (
    <div className="flex flex-col gap-5" data-site-defaults>
      <Tabs
        value={section}
        onValueChange={(value) => {
          if (value) setSection(value);
        }}
        className="gap-5"
      >
        <div className="mobile-tabs-scroll">
          <TabsList>
            {sections.map((item) => {
              const Icon = item.icon;
              return (
                <TabsTrigger key={item.value} value={item.value}>
                  <Icon data-icon="inline-start" aria-hidden="true" />
                  {item.label}
                </TabsTrigger>
              );
            })}
          </TabsList>
        </div>

        {timeoutError && section !== "integration" && (
          <Alert variant="destructive" className="rounded-xl px-4 py-3">
            <AlertTitle>通知超时填写有误，暂时无法保存</AlertTitle>
            <AlertDescription className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
              <span className="min-w-0">{timeoutError}</span>
              <Button
                type="button"
                variant="outline"
                size="xs"
                className="shrink-0 self-start sm:self-center"
                disabled={busy}
                onClick={() => setSection("integration")}
              >
                前往回调重试策略修正
              </Button>
            </AlertDescription>
          </Alert>
        )}

        <ErrorNotice error={save.error} />
        <ErrorNotice error={reload.error} />

        {requiresReview && (
          <Alert role="alert" className="rounded-xl px-4 py-3">
            <AlertTitle>
              {writeResultUnknown ? "默认设置保存结果待确认" : "默认设置已在外部更新"}
            </AlertTitle>
            <AlertDescription className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
              <span className="min-w-0">
                {writeResultUnknown
                  ? "请读取最新默认设置核对保存结果，再继续修改。"
                  : "你的修改已保留。读取最新默认设置将自动合并无冲突项。"}
              </span>
              <Button
                variant="outline"
                size="sm"
                className="shrink-0 self-start sm:self-center"
                disabled={busy}
                onClick={() => reload.mutate()}
              >
                {reload.isPending && <Spinner data-icon="inline-start" />}
                读取最新默认设置并核对
              </Button>
            </AlertDescription>
          </Alert>
        )}

        {review && (
          <SiteConfigurationConflicts
            conflicts={review.conflicts}
            choices={choices}
            onChoose={setChoices}
            onApply={() => {
              const policy = resolveSitePolicyConflicts(
                review.policy,
                review.conflicts,
                choices,
              );
              if (policy) {
                applyReview(
                  review.snapshot,
                  policy,
                  review.conflicts.some(
                    (c) =>
                      c.path ===
                      "policy.notification_delivery.timeout_milliseconds",
                  ),
                );
              }
            }}
            disabled={busy}
            saveLabel="保存默认设置"
          />
        )}

        <form
          id={formId}
          ref={formRef}
          onSubmit={(event) => {
            event.preventDefault();
            if (busy || logoProcessing || requiresReview) return;
            if (timeoutError) {
              setTimeoutSubmitted(true);
              if (section !== "integration") setSection("integration");
              return;
            }
            save.mutate();
          }}
        >
          <FieldSet disabled={busy || requiresReview}>
            <FieldLegend className="sr-only">网站默认设置</FieldLegend>
            <Card>
              <CardContent>
                {sections.map((item) => (
                  <TabsContent
                    key={item.value}
                    value={item.value}
                    keepMounted
                    data-site-defaults-panel={item.value}
                    className="flex min-w-0 flex-col gap-5"
                  >
                    <SitePolicyFields
                      section={item.value}
                      expandedNotificationPolicy
                      disabled={busy || requiresReview}
                      value={draft}
                      secondsDraft={timeoutRaw}
                      onSecondsDraftChange={(raw) => {
                        setTimeoutRaw(raw);
                        if (!siteTimeoutError(raw)) setTimeoutSubmitted(false);
                      }}
                      timeoutSubmitted={timeoutSubmitted}
                      errors={save.error instanceof ApiError ? save.error.fields : {}}
                      logoResetToken={
                        item.value === "display" ? logoResetToken : undefined
                      }
                      onLogoProcessingChange={
                        item.value === "display" ? setLogoProcessing : undefined
                      }
                      onChange={(policy) => {
                        setDraft(policy);
                        setFeedback("");
                        save.reset();
                      }}
                    />
                  </TabsContent>
                ))}
              </CardContent>
              <CardFooter
                className={cn(
                  "justify-end gap-2 border-t bg-muted/15 py-3",
                  dirty && !requiresReview && "max-md:hidden",
                )}
              >
                {dirty && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={busy || requiresReview}
                    onClick={resetDefaults}
                  >
                    重置
                  </Button>
                )}
                <Button
                  form={formId}
                  type="submit"
                  disabled={!dirty || busy || logoProcessing || requiresReview}
                >
                  {save.isPending && <Spinner data-icon="inline-start" />}
                  保存默认设置
                </Button>
              </CardFooter>
            </Card>
          </FieldSet>
          {!requiresReview && (
            <StickyDirtyBar
              dirty={dirty}
              pending={save.isPending}
              disabled={busy || logoProcessing}
              formId={formId}
              onReset={resetDefaults}
              saveLabel="保存默认设置"
              className="mt-4"
            />
          )}
        </form>
      </Tabs>
    </div>
  );
}
