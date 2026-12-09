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
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/components/ui/toast";
import { sitesKey } from "@/context/workspace";
import {
  applyCheckoutThemeConfigToDisplay,
  CHECKOUT_BRAND_ACCENT_LABELS,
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
  const [cloneAssets, setCloneAssets] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [overwriteTheme, setOverwriteTheme] = useState<CheckoutThemeSnapshot | null>(null);
  const [overwriteSync, setOverwriteSync] = useState(true);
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
            sync_bound_sites: overwriteSync,
          },
        }),
      );
      await invalidateAll();
      const synced = res.data.synced_site_count;
      toast.add({
        title: `已更新主题「${res.data.theme.name}」`,
        description: synced > 0 ? `同时已同步更新 ${synced} 个绑定站点。` : undefined,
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

  const handleSync = async (theme: CheckoutThemeSnapshot) => {
    setBusyId(`sync-${theme.theme_id}`);
    try {
      const res = await result(
        api.syncCheckoutTheme({
          path: { themeId: theme.theme_id },
          body: { revision: theme.revision },
        }),
      );
      await invalidateAll();
      toast.add({
        title: `已同步主题「${theme.name}」`,
        description: `已更新 ${res.data.synced_site_count} 个绑定站点的收银台样式（各站名称、Logo 与帮助链接已保留）。`,
        type: "success",
      });
    } catch (err) {
      toast.add({
        title: "同步失败",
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
              将配色、版式、二维码风格与公共视觉素材保存为可复用皮肤，多站点一键套用与同步更新。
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
                      自动保留各站点专属名称、帮助链接与商户 Logo，仅共享视觉样式与公共素材。
                    </p>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    onClick={() => {
                      setNewName("");
                      setNewDescription("");
                      setCloneAssets(true);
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
                        同时复制当前已上传的横幅图、背景图与客服二维码到该主题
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
                    theme.assets.support_qr_version,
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
                                setOverwriteSync(theme.bound_site_count > 0);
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
                              disabled={busyId === `sync-${theme.theme_id}`}
                              onClick={() => void handleSync(theme)}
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
              将当前画布的收银台配色、版式、积木顺序和文案覆盖保存到该主题。
            </DialogDescription>
          </DialogHeader>
          {overwriteTheme && overwriteTheme.bound_site_count > 0 && (
            <Field orientation="horizontal" className="items-start gap-2.5 rounded-lg border bg-muted/30 p-3">
              <Checkbox
                id={`${idPrefix}-overwrite-sync`}
                checked={overwriteSync}
                onCheckedChange={(c) => setOverwriteSync(Boolean(c))}
              />
              <div className="min-w-0">
                <FieldLabel htmlFor={`${idPrefix}-overwrite-sync`} className="cursor-pointer text-xs font-medium">
                  同时同步到已绑定的 {overwriteTheme.bound_site_count} 个业务网站
                </FieldLabel>
                <FieldDescription className="text-[11px]">
                  同步时自动保留每个网站各自的收银台名称、帮助链接与商户 Logo。
                </FieldDescription>
              </div>
            </Field>
          )}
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

      <ConfirmDialog
        open={deleteTarget !== null}
        onOpenChange={(o) => !o && setDeleteTarget(null)}
        title={`删除主题「${deleteTarget?.name ?? ""}」`}
        description={
          deleteTarget && deleteTarget.bound_site_count > 0
            ? `当前有 ${deleteTarget.bound_site_count} 个业务网站绑定此主题。删除后这些站点会自动解除绑定并保留各自的收银台样式，但主题上的共享横幅/背景/客服码将被清除。`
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
