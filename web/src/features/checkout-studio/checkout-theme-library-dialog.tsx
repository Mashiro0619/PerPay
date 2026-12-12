import { useId, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  CheckIcon,
  CopyIcon,
  PaletteIcon,
  PlusIcon,
  RefreshCwIcon,
  SaveIcon,
  Trash2Icon,
} from "lucide-react";
import {
  api,
  queryClient,
  result,
  type CheckoutThemeSnapshot,
  type CheckoutThemeSyncPreviewEnvelope,
} from "@/api/client";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { Badge } from "@/components/ui/badge";
import { Button, ButtonBusyContent } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/components/ui/toast";
import { sitesKey } from "@/context/workspace";
import {
  applyCheckoutThemeConfigToDisplay,
  CHECKOUT_BRAND_ACCENT_LABELS,
  CHECKOUT_THEME_FIELD_LABELS,
  CHECKOUT_DESKTOP_LAYOUT_LABELS,
  extractCheckoutThemeConfig,
  type CheckoutThemeConfig,
  type SiteCheckoutDisplay,
} from "../../../../src/shared/checkout-display";
import type { CheckoutAssetOwnerType } from "../../../../src/shared/checkout-asset";

export const checkoutThemesKey = ["checkout-themes"] as const;

function ThemeColorDot({ hex, accent }: { hex: string | null | undefined; accent: string }) {
  if (hex) {
    return (
      <svg
        viewBox="0 0 16 16"
        className="size-3.5 shrink-0 rounded-full ring-1 ring-foreground/15"
        aria-hidden="true"
      >
        <rect width="16" height="16" rx="8" fill={hex} />
      </svg>
    );
  }
  return (
    <span
      data-accent-swatch={accent}
      aria-hidden="true"
      className="inline-block size-3.5 shrink-0 rounded-full ring-1 ring-foreground/15 ring-inset"
    />
  );
}

export function CheckoutThemeLibraryDialog({
  open,
  onOpenChange,
  currentDisplay,
  currentAssetOwner,
  disabled = false,
  onApplyTheme,
  onUnboundTheme,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  currentDisplay?: SiteCheckoutDisplay;
  currentAssetOwner?: { readonly ownerType: CheckoutAssetOwnerType; readonly ownerId: string };
  disabled?: boolean;
  onApplyTheme?: (nextDisplay: SiteCheckoutDisplay, theme: CheckoutThemeSnapshot) => void;
  onUnboundTheme?: (themeId: string) => void;
}) {
  const idPrefix = useId();
  const themesQuery = useQuery({
    queryKey: checkoutThemesKey,
    enabled: open,
    queryFn: ({ signal }) => result(api.listCheckoutThemes({ signal })),
  });
  const themes = themesQuery.data?.data ?? [];

  const [createOpen, setCreateOpen] = useState(false);
  const [newName, setNewName] = useState("");
  const [newDescription, setNewDescription] = useState("");
  const [cloneAssets, setCloneAssets] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [overwriteTheme, setOverwriteTheme] = useState<CheckoutThemeSnapshot | null>(null);
  const [syncPreview, setSyncPreview] = useState<{
    theme: CheckoutThemeSnapshot;
    data: CheckoutThemeSyncPreviewEnvelope["data"];
  } | null>(null);
  const changedSites = syncPreview?.data.sites.filter((site) => site.changed_fields.length) ?? [];
  const [deleteTarget, setDeleteTarget] = useState<CheckoutThemeSnapshot | null>(null);

  const boundThemeId = currentDisplay?.checkout_theme_id ?? null;

  const invalidateAll = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: checkoutThemesKey }),
      queryClient.invalidateQueries({ queryKey: sitesKey }),
      queryClient.invalidateQueries({ queryKey: ["site"] }),
      queryClient.invalidateQueries({ queryKey: ["checkout-assets"] }),
    ]);

  const handleCreate = async () => {
    if (!currentDisplay) return;
    const trimmed = newName.trim();
    if (!trimmed) {
      toast.add({ title: "请输入主题名称", type: "warning" });
      return;
    }
    setBusyId("create");
    try {
      const themeConfig = extractCheckoutThemeConfig(currentDisplay);
      const res = await result(
        api.createCheckoutTheme({
          body: {
            name: trimmed,
            description: newDescription.trim() || null,
            theme_config: themeConfig as unknown as Record<string, unknown>,
            ...(cloneAssets && currentAssetOwner
              ? {
                  clone_assets_from: {
                    owner_type: currentAssetOwner.ownerType,
                    owner_id: currentAssetOwner.ownerId,
                    inherit_theme_id: currentDisplay.checkout_theme_id,
                  },
                }
              : {}),
          },
        }),
      );
      await invalidateAll();
      toast.add({
        title: `已保存到主题库「${res.data.name}」`,
        description: "后续可在任意业务网站中一键套用并同步更新。",
        type: "success",
      });
      if (onApplyTheme) {
        onApplyTheme(
          applyCheckoutThemeConfigToDisplay(
            currentDisplay,
            res.data.theme_config as Partial<CheckoutThemeConfig>,
            res.data.theme_id,
          ),
          res.data,
        );
      }
      setNewName("");
      setNewDescription("");
      setCreateOpen(false);
    } catch (err) {
      toast.add({
        title: "保存主题失败",
        description: err instanceof Error ? err.message : undefined,
        type: "error",
      });
    } finally {
      setBusyId(null);
    }
  };

  const handleOverwrite = async () => {
    if (!overwriteTheme || !currentDisplay) return;
    setBusyId(overwriteTheme.theme_id);
    try {
      const themeConfig = extractCheckoutThemeConfig(currentDisplay);
      const res = await result(
        api.updateCheckoutTheme({
          path: { themeId: overwriteTheme.theme_id },
          body: {
            revision: overwriteTheme.revision,
            name: overwriteTheme.name,
            description: overwriteTheme.description,
            theme_config: themeConfig as unknown as Record<string, unknown>,
          },
        }),
      );
      await invalidateAll();
      toast.add({
        title: `已更新主题「${res.data.theme.name}」`,
        description: "已保留原有图片。绑定网站尚未更新，可通过「同步绑定站」核对并发布。",
        type: "success",
      });
      setOverwriteTheme(null);
    } catch (err) {
      toast.add({
        title: "更新主题失败",
        description: err instanceof Error ? err.message : undefined,
        type: "error",
      });
    } finally {
      setBusyId(null);
    }
  };

  const previewSync = async (theme: CheckoutThemeSnapshot) => {
    setBusyId(`sync-${theme.theme_id}`);
    try {
      const { data } = await result(api.previewCheckoutThemeSync({ path: { themeId: theme.theme_id } }));
      if (data.revision !== theme.revision) {
        await invalidateAll();
        toast.add({ title: "主题已更新，请核对最新外观后再同步", type: "warning" });
        return;
      }
      setSyncPreview({ theme, data });
    } catch (err) {
      toast.add({
        title: "无法读取同步清单",
        description: err instanceof Error ? err.message : undefined,
        type: "error",
      });
    } finally {
      setBusyId(null);
    }
  };

  const handleSync = async () => {
    if (!syncPreview || !changedSites.length) return;
    const { theme, data } = syncPreview;
    setBusyId(`sync-${theme.theme_id}`);
    try {
      const res = await result(
        api.syncCheckoutTheme({
          path: { themeId: theme.theme_id },
          body: { revision: data.revision, preview_token: data.preview_token },
        }),
      );
      setSyncPreview(null);
      await invalidateAll();
      toast.add({
        title: `已同步主题「${theme.name}」`,
        description: `已更新 ${res.data.synced_site_count} 个网站的外观。`,
        type: "success",
      });
    } catch (err) {
      setSyncPreview(null);
      await invalidateAll();
      toast.add({
        title: "同步失败，请重新核对清单",
        description: err instanceof Error ? err.message : undefined,
        type: "error",
      });
    } finally {
      setBusyId(null);
    }
  };

  const handleDuplicate = async (theme: CheckoutThemeSnapshot) => {
    setBusyId(`dup-${theme.theme_id}`);
    try {
      const copyName = `${theme.name} 副本`.slice(0, 40);
      await result(
        api.createCheckoutTheme({
          body: {
            name: copyName,
            description: theme.description,
            theme_config: theme.theme_config as unknown as Record<string, unknown>,
            clone_assets_from: { owner_type: "theme", owner_id: theme.theme_id },
          },
        }),
      );
      await invalidateAll();
      toast.add({ title: `已复制为「${copyName}」`, type: "success" });
    } catch (err) {
      toast.add({
        title: "复制主题失败",
        description: err instanceof Error ? err.message : undefined,
        type: "error",
      });
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    setBusyId(`del-${deleteTarget.theme_id}`);
    try {
      const res = await result(
        api.deleteCheckoutTheme({
          path: { themeId: deleteTarget.theme_id },
          body: { revision: deleteTarget.revision },
        }),
      );
      await invalidateAll();
      onUnboundTheme?.(deleteTarget.theme_id);
      toast.add({
        title: `已删除主题「${deleteTarget.name}」`,
        description:
          res.data.unbound_site_count > 0
            ? `${res.data.unbound_site_count} 个站点已安全解除关联并保留当前样式。`
            : undefined,
        type: "success",
      });
      setDeleteTarget(null);
    } catch (err) {
      toast.add({
        title: "删除主题失败",
        description: err instanceof Error ? err.message : undefined,
        type: "error",
      });
    } finally {
      setBusyId(null);
    }
  };

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="flex max-h-[85vh] flex-col sm:max-w-2xl">
          <DialogHeader className="pr-8">
            <DialogTitle className="flex items-center gap-2">
              <PaletteIcon className="size-4" aria-hidden="true" />
              <span>收银台主题库</span>
            </DialogTitle>
            <DialogDescription>
              共享配色、版式、二维码样式、区块顺序和 CSS。各站保留自己的文案、客服、兑换链接与自动返回设置。
            </DialogDescription>
          </DialogHeader>

          {currentDisplay && !disabled && (
            <div className="flex flex-col gap-2 rounded-lg border border-border bg-muted/30 p-3">
              {!createOpen ? (
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-[13px] font-medium text-foreground">
                      将当前画布外观保存为新主题
                    </p>
                    <p className="text-xs text-muted-foreground">
                      网站自己的横幅和背景优先于主题图片。Logo 和客服码不随主题复制。
                    </p>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    onClick={() => {
                      setNewName("");
                      setNewDescription("");
                      setCloneAssets(false);
                      setCreateOpen(true);
                    }}
                  >
                    <PlusIcon data-icon="inline-start" aria-hidden="true" />
                    保存为新主题
                  </Button>
                </div>
              ) : (
                <div className="flex flex-col gap-3">
                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                    <Field>
                      <FieldLabel htmlFor={`${idPrefix}-name`} className="text-xs">
                        主题名称
                      </FieldLabel>
                      <Input
                        id={`${idPrefix}-name`}
                        value={newName}
                        maxLength={40}
                        placeholder="例如：主站极简深蓝"
                        className="h-8 text-xs"
                        onChange={(e) => setNewName(e.target.value)}
                      />
                    </Field>
                    <Field>
                      <FieldLabel htmlFor={`${idPrefix}-desc`} className="text-xs">
                        备注说明（可选）
                      </FieldLabel>
                      <Input
                        id={`${idPrefix}-desc`}
                        value={newDescription}
                        maxLength={120}
                        placeholder="适合发卡站 / 会员订阅页"
                        className="h-8 text-xs"
                        onChange={(e) => setNewDescription(e.target.value)}
                      />
                    </Field>
                  </div>
                  {currentAssetOwner && (
                    <Field orientation="horizontal" className="items-center gap-2">
                      <Checkbox
                        id={`${idPrefix}-clone-assets`}
                        checked={cloneAssets}
                        onCheckedChange={(c) => setCloneAssets(Boolean(c))}
                      />
                      <FieldLabel
                        htmlFor={`${idPrefix}-clone-assets`}
                        className="cursor-pointer text-xs font-normal text-muted-foreground"
                      >
                        同时复制当前预览使用的横幅和背景图，不含 Logo 与客服码
                      </FieldLabel>
                    </Field>
                  )}
                  <div className="flex items-center justify-end gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      size="xs"
                      disabled={busyId === "create"}
                      onClick={() => setCreateOpen(false)}
                    >
                      取消
                    </Button>
                    <Button
                      type="button"
                      size="xs"
                      disabled={busyId === "create" || !newName.trim()}
                      onClick={() => void handleCreate()}
                    >
                      <SaveIcon data-icon="inline-start" aria-hidden="true" />
                      <ButtonBusyContent pending={busyId === "create"}>确认保存</ButtonBusyContent>
                    </Button>
                  </div>
                </div>
              )}
            </div>
          )}

          <div className="min-h-40 flex-1 overflow-y-auto pr-1">
            {themesQuery.isPending ? (
              <div className="flex flex-col gap-2.5">
                <Skeleton className="h-20 w-full rounded-lg" />
                <Skeleton className="h-20 w-full rounded-lg" />
              </div>
            ) : themesQuery.error ? (
              <div className="flex items-center justify-between rounded-lg border border-danger-foreground/25 bg-danger/15 px-3 py-3 text-xs text-danger-foreground">
                <span>加载收银台主题库失败，请重试。</span>
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  onClick={() => void themesQuery.refetch()}
                >
                  重试
                </Button>
              </div>
            ) : themes.length === 0 ? (
              <div className="flex flex-col items-center justify-center gap-1.5 rounded-lg border border-dashed py-10 text-center">
                <PaletteIcon className="size-5 text-muted-foreground" aria-hidden="true" />
                <p className="text-sm font-medium text-foreground">主题库还没有保存的主题</p>
                <p className="text-xs text-muted-foreground">
                  点击上方「保存为新主题」，即可将当前配色与版式沉淀为多站点复用皮肤。
                </p>
              </div>
            ) : (
              <div className="flex flex-col gap-2.5">
                {themes.map((theme) => {
                  const cfg = theme.theme_config;
                  const layoutLabel =
                    CHECKOUT_DESKTOP_LAYOUT_LABELS[
                      (cfg.checkout_desktop_layout ?? "split") as keyof typeof CHECKOUT_DESKTOP_LAYOUT_LABELS
                    ] ?? "全屏分屏";
                  const accentKey = cfg.checkout_brand_accent ?? "default";
                  const accentLabel =
                    cfg.checkout_brand_color ??
                    CHECKOUT_BRAND_ACCENT_LABELS[
                      accentKey as keyof typeof CHECKOUT_BRAND_ACCENT_LABELS
                    ] ??
                    "默认黑白";
                  const isBound = boundThemeId === theme.theme_id;
                  const assetCount = [
                    theme.assets.banner_version,
                    theme.assets.background_version,
                  ].filter(Boolean).length;

                  return (
                    <div
                      key={theme.theme_id}
                      className="flex flex-col gap-2.5 rounded-lg border border-border bg-card p-3.5"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <ThemeColorDot
                              hex={cfg.checkout_brand_color}
                              accent={accentKey}
                            />
                            <span className="truncate text-sm font-semibold text-foreground">
                              {theme.name}
                            </span>
                            {isBound && (
                              <Badge variant="default" className="h-5 gap-1 px-1.5 text-[10.5px]">
                                <CheckIcon className="size-3" aria-hidden="true" />
                                {theme.bound_site_count > 0 ? "当前绑定" : "草稿已选用"}
                              </Badge>
                            )}
                            <Badge variant="secondary" className="h-5 px-1.5 text-[10.5px]">
                              已绑定 {theme.bound_site_count} 个网站
                            </Badge>
                          </div>
                          {theme.description && (
                            <p className="mt-1 text-xs text-muted-foreground">
                              {theme.description}
                            </p>
                          )}
                          <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
                            <span>版式：{layoutLabel}</span>
                            <span aria-hidden="true">·</span>
                            <span>主色：{accentLabel}</span>
                            {assetCount > 0 && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span>含 {assetCount} 项共享素材</span>
                              </>
                            )}
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5">
                          {currentDisplay && onApplyTheme && (
                            <Button
                              type="button"
                              size="xs"
                              variant={isBound ? "outline" : "default"}
                              disabled={disabled}
                              onClick={() => {
                                const next = applyCheckoutThemeConfigToDisplay(
                                  currentDisplay,
                                  theme.theme_config as Partial<CheckoutThemeConfig>,
                                  theme.theme_id,
                                );
                                onApplyTheme(next, theme);
                                toast.add({
                                  title: `已套用并关联主题「${theme.name}」`,
                                  description: "记得点击保存以应用到当前网站。",
                                  type: "success",
                                });
                                onOpenChange(false);
                              }}
                            >
                              {isBound ? "重新载入" : "套用并绑定"}
                            </Button>
                          )}
                          {currentDisplay && !disabled && (
                            <Button
                              type="button"
                              size="xs"
                              variant="outline"
                              onClick={() => {
                                setOverwriteTheme(theme);
                              }}
                            >
                              用当前草稿更新
                            </Button>
                          )}
                          {theme.bound_site_count > 0 && !disabled && (
                            <Button
                              type="button"
                              size="xs"
                              variant="outline"
                              disabled={busyId !== null}
                              onClick={() => void previewSync(theme)}
                            >
                              <RefreshCwIcon data-icon="inline-start" aria-hidden="true" />
                              <ButtonBusyContent pending={busyId === `sync-${theme.theme_id}`}>
                                同步绑定站
                              </ButtonBusyContent>
                            </Button>
                          )}
                          {!disabled && (
                            <>
                              <Button
                                type="button"
                                size="icon-xs"
                                variant="ghost"
                                aria-label={`复制主题 ${theme.name}`}
                                disabled={busyId === `dup-${theme.theme_id}`}
                                onClick={() => void handleDuplicate(theme)}
                              >
                                <CopyIcon className="size-3.5" aria-hidden="true" />
                              </Button>
                              <Button
                                type="button"
                                size="icon-xs"
                                variant="ghost"
                                aria-label={`删除主题 ${theme.name}`}
                                disabled={busyId === `del-${theme.theme_id}`}
                                onClick={() => setDeleteTarget(theme)}
                              >
                                <Trash2Icon className="size-3.5 text-muted-foreground" aria-hidden="true" />
                              </Button>
                            </>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              关闭
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={overwriteTheme !== null}
        onOpenChange={(o) => !o && setOverwriteTheme(null)}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>更新主题「{overwriteTheme?.name}」</DialogTitle>
            <DialogDescription>
              只替换外观设置，保留主题原有横幅和背景图。要使用新图片，请另存为新主题并勾选复制图片。此操作不会同步到网站。
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={busyId !== null}
              onClick={() => setOverwriteTheme(null)}
            >
              取消
            </Button>
            <Button
              type="button"
              disabled={busyId !== null}
              onClick={() => void handleOverwrite()}
            >
              <ButtonBusyContent pending={busyId !== null}>确认更新</ButtonBusyContent>
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={syncPreview !== null}
        onOpenChange={(open) => {
          if (!open && !busyId) setSyncPreview(null);
        }}
      >
        <DialogContent className="flex max-h-[85dvh] flex-col sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>同步主题「{syncPreview?.theme.name}」</DialogTitle>
            <DialogDescription>
              {syncPreview?.data.sites.length} 个绑定网站中，{changedSites.length} 个有差异。
              同步会立即覆盖下列网站已保存的单独设置。图片、客服、文案和跳转不变。
            </DialogDescription>
          </DialogHeader>
          {changedSites.length ? (
            <ul className="min-h-0 divide-y overflow-y-auto">
              {changedSites.map((site) => (
                <li key={site.client_id} className="flex flex-col gap-1 py-2 text-sm wrap-anywhere">
                  <strong>{site.name}（{site.client_id}）</strong>
                  <p className="text-muted-foreground">
                    {site.changed_fields
                      .map((key) => CHECKOUT_THEME_FIELD_LABELS[key as keyof CheckoutThemeConfig] ?? key)
                      .join("、")}
                  </p>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-muted-foreground">没有需要更新的网站。</p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={!!busyId} onClick={() => setSyncPreview(null)}>
              {changedSites.length ? "取消" : "关闭"}
            </Button>
            {changedSites.length > 0 && (
              <Button type="button" disabled={!!busyId} onClick={() => void handleSync()}>
                <ButtonBusyContent pending={!!busyId}>
                  确认同步到 {changedSites.length} 个网站
                </ButtonBusyContent>
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={deleteTarget !== null}
        onOpenChange={(o) => !o && setDeleteTarget(null)}
        title={`删除主题「${deleteTarget?.name ?? ""}」`}
        description={
          deleteTarget && deleteTarget.bound_site_count > 0
            ? `当前有 ${deleteTarget.bound_site_count} 个业务网站绑定此主题。删除后这些站点会自动解除绑定并保留各自的收银台样式，但引用的主题横幅和背景会消失。`
            : "删除后将一并清除该主题的共享视觉素材，且无法恢复。"
        }
        confirmLabel="确认删除"
        destructive
        pending={busyId !== null}
        onConfirm={() => void handleDelete()}
      />
    </>
  );
}
