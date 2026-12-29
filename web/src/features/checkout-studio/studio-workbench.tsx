import { useState, type ComponentProps, type ReactNode } from "react";
import { cn } from "cn";
import { ExpandIcon, MonitorIcon, MoonIcon, SmartphoneIcon, SunIcon, TabletIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { shortcutBlocked, useWindowShortcut } from "@/hooks/use-window-shortcut";
import { useSystemTheme } from "@/theme";
import {
  RESOLVED_CHECKOUT_LOCALE_LABELS,
  RESOLVED_CHECKOUT_LOCALES,
  type ResolvedCheckoutLocale,
} from "../../../../src/shared/checkout-i18n";
import type { CheckoutStudioPreviewState } from "../../checkout/studio-preview-protocol";
import { CheckoutPreviewFrame, type StudioViewportMode, type StudioZoomMode } from "./checkout-preview-frame";
import type { useStudioSession } from "./use-studio-session";

const PREVIEW_STATES: ReadonlyArray<{
  readonly value: CheckoutStudioPreviewState;
  readonly label: string;
}> = [
  { value: "UNPAID", label: "待付款" },
  { value: "CONFIRMED", label: "已付款" },
  { value: "EXPIRED", label: "已过期" },
  { value: "DISPUTED", label: "核实中" },
  { value: "CLOSED", label: "已关闭" },
];

const PREVIEW_LOCALE_SHORT_LABELS: Readonly<Record<ResolvedCheckoutLocale, string>> = {
  "zh-CN": "简",
  "zh-TW": "繁",
  en: "EN",
};

const VIEWPORT_OPTIONS: ReadonlyArray<
  readonly [StudioViewportMode, string, typeof MonitorIcon]
> = [
  ["desktop", "桌面", MonitorIcon],
  ["tablet", "平板", TabletIcon],
  ["mobile", "手机", SmartphoneIcon],
];

const PREVIEW_THEME_OPTIONS: ReadonlyArray<
  readonly ["light" | "dark", string, typeof SunIcon]
> = [
  ["light", "浅色预览", SunIcon],
  ["dark", "深色预览", MoonIcon],
];

export function segmentedButtonCls(active: boolean): string {
  return active
    ? "bg-background text-foreground shadow-xs hover:bg-background"
    : "text-muted-foreground hover:bg-transparent hover:text-foreground";
}

function PreviewStateButtons(props: {
  value: CheckoutStudioPreviewState;
  variant: "header" | "fullscreen";
  onChange: (next: CheckoutStudioPreviewState) => void;
}) {
  const isHeader = props.variant === "header";
  return (
    <div
      className={cn(
        "inline-flex max-w-full flex-wrap items-center gap-y-0.5 border border-border bg-muted/40 p-0.5",
        isHeader ? "rounded-lg" : "rounded-md",
      )}
    >
      {PREVIEW_STATES.map((item) => {
        const active = props.value === item.value;
        return (
          <Button
            key={item.value}
            type="button"
            variant="ghost"
            size="xs"
            aria-pressed={active}
            onClick={() => props.onChange(item.value)}
            className={cn(
              "h-6 shrink-0",
              isHeader
                ? cn(
                    "rounded-md px-2 text-[11px] font-medium transition-colors @max-[15rem]/studio-header:px-[8px]",
                    segmentedButtonCls(active),
                  )
                : cn(
                    "rounded px-1.5 text-xs sm:px-2",
                    active
                      ? "bg-background font-medium text-foreground shadow-xs"
                      : "text-muted-foreground",
                  ),
            )}
          >
            {item.label}
          </Button>
        );
      })}
    </div>
  );
}

type Editor = ReturnType<typeof useStudioSession>;
type Frame = ComponentProps<typeof CheckoutPreviewFrame>;

interface WorkbenchProps {
  navigation: ReactNode;
  actions: ReactNode;
  children: ReactNode;
  dock: ReactNode;
  mobilePane: "editor" | "preview";
  session: Pick<Editor["session"], "display" | "previewTheme" | "previewLocale" | "activeTarget">;
  edit: Editor["edit"];
  stepHistory: Editor["step"];
  shortcuts: boolean;
  preview: Pick<Frame, "fallbackBrandName" | "sample" | "assetUrls">;
  interaction: Pick<Frame, "interactiveHotspots" | "onSelectTarget" | "onEditTarget" | "onShortcut">;
}

// Each saved setting keeps its identity until the editor explicitly resets it.
// An override belongs only to the setting it was chosen against.
function usePreviewChoice<T extends string>(setting: { value: T }) {
  const [choice, select] = useState<{ setting: typeof setting; value: T }>();
  const value = choice?.setting === setting ? choice.value : setting.value;
  return [value, (next: T) => select({ setting, value: next })] as const;
}

// The controls and both frames share one viewport. Updating its measured scale
// leaves the inspector, navigation and actions supplied by the editor intact.
export function StudioWorkbench({
  navigation, actions, children, dock, mobilePane,
  session, edit, stepHistory, shortcuts, preview, interaction,
}: WorkbenchProps) {
  const { display, activeTarget } = session;
  const [themeMode, setThemeMode] = usePreviewChoice(session.previewTheme);
  const [previewLocale, setPreviewLocale] = usePreviewChoice(session.previewLocale);
  const [previewState, setPreviewState] = useState<CheckoutStudioPreviewState>("UNPAID");
  const [viewport, setViewport] = useState<StudioViewportMode>(() =>
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(max-width: 1023px)").matches
      ? "mobile"
      : "desktop",
  );
  const [zoomMode, setZoomMode] = useState<StudioZoomMode>("fit");
  const [scalePercent, setScalePercent] = useState<number>(72);
  const systemTheme = useSystemTheme();
  const previewTheme = themeMode === "system" ? systemTheme : themeMode;
  const [fullscreenOpen, setFullscreenOpen] = useState(false);
  const [fullscreenZoom, setFullscreenZoom] = useState<StudioZoomMode>("fit");
  const switchPreviewState = (next: CheckoutStudioPreviewState) => {
    if (next === previewState) return;
    edit({ activeTarget: null });
    setPreviewState(next);
  };

  useWindowShortcut(shortcuts && !fullscreenOpen, (event) => {
    if (event.altKey) return;
    if (!event.ctrlKey && !event.metaKey) return;
    const key = event.key.toLowerCase();
    if (key !== "z" && (key !== "y" || event.shiftKey)) return;

    const target = event.target as HTMLElement | null;
    if (target?.tagName === "INPUT" || target?.tagName === "TEXTAREA" || target?.isContentEditable) return;
    if (shortcutBlocked("modal")) return;

    if (stepHistory(key === "z" && !event.shiftKey ? "undo" : "redo")) event.preventDefault();
  });

  const sharedPreviewProps = {
    ...preview,
    display,
    orderState: previewState,
    viewport,
    theme: previewTheme,
    locale: previewLocale,
  };

  return (
    <>
      <div
        className="checkout-studio-workbench @container/workbench flex h-dvh min-h-0 min-w-0 flex-col overflow-hidden bg-card pb-[env(safe-area-inset-bottom)]"
        data-checkout-studio
      >
        <header className="@container/studio-header grid max-h-[54dvh] shrink-0 overflow-y-auto grid-cols-[minmax(0,1fr)_auto] items-center gap-2 border-b bg-background px-2 pt-[calc(0.5rem+env(safe-area-inset-top))] pb-2 @max-[15rem]/workbench:gap-[5px] sm:px-3 @min-[80rem]/workbench:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)]">
          {navigation}
          <div
            className={cn(
              "lg:order-4 lg:col-span-2 lg:flex lg:min-w-0 lg:flex-wrap lg:items-center lg:justify-center lg:gap-1.5 lg:border-t lg:pt-2 @min-[80rem]/workbench:order-2 @min-[80rem]/workbench:col-span-1 @min-[80rem]/workbench:border-t-0 @min-[80rem]/workbench:pt-0",
              mobilePane === "preview"
                ? "contents @max-[15rem]/studio-header:order-4 @max-[15rem]/studio-header:col-span-2 @max-[15rem]/studio-header:flex @max-[15rem]/studio-header:flex-wrap @max-[15rem]/studio-header:gap-[5px]"
                : "hidden",
            )}
          >
            <div className="order-5 col-span-2 flex min-w-0 flex-wrap items-center gap-1.5 border-t pt-2 @max-[15rem]/studio-header:contents lg:contents">
              {/* Order state switcher */}
              <PreviewStateButtons
                value={previewState}
                variant="header"
                onChange={switchPreviewState}
              />

              {/* Viewport switcher */}
              <div className="inline-flex items-center rounded-lg border border-border bg-muted/40 p-0.5">
                {VIEWPORT_OPTIONS.map(([mode, label, Icon]) => (
                  <Button
                    key={mode}
                    type="button"
                    variant="ghost"
                    size="xs"
                    aria-label={`${label}预览`}
                    aria-pressed={viewport === mode}
                    title={`${label}预览`}
                    onClick={() => setViewport(mode)}
                    className={cn(
                      "h-6 gap-1 rounded-md px-1.5 text-[11px] font-medium transition-colors sm:px-2",
                      segmentedButtonCls(viewport === mode),
                    )}
                  >
                    <Icon className="size-3.5" aria-hidden="true" />
                    <span className="hidden 2xl:inline">{label}</span>
                  </Button>
                ))}
              </div>

              {/* Light / Dark */}
              <div className="inline-flex items-center rounded-lg border border-border bg-muted/40 p-0.5">
                {PREVIEW_THEME_OPTIONS.map(([mode, label, Icon]) => (
                  <Button
                    key={mode}
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    aria-label={label}
                    aria-pressed={previewTheme === mode}
                    title={label}
                    onClick={() => setThemeMode(mode)}
                    className={cn(
                      "size-6 rounded-md transition-colors",
                      segmentedButtonCls(previewTheme === mode),
                    )}
                  >
                    <Icon className="size-3.5" aria-hidden="true" />
                  </Button>
                ))}
              </div>

              {/* Locale switcher */}
              <div className="inline-flex items-center rounded-lg border border-border bg-muted/40 p-0.5">
                {RESOLVED_CHECKOUT_LOCALES.map((code) => (
                  <Button
                    key={code}
                    type="button"
                    variant="ghost"
                    size="xs"
                    aria-pressed={previewLocale === code}
                    title={`预览语言：${RESOLVED_CHECKOUT_LOCALE_LABELS[code]}`}
                    onClick={() => setPreviewLocale(code)}
                    className={cn(
                      "h-6 rounded-md px-1.5 text-[10.5px] font-medium transition-colors @max-[15rem]/studio-header:px-[6px]",
                      segmentedButtonCls(previewLocale === code),
                    )}
                  >
                    {PREVIEW_LOCALE_SHORT_LABELS[code]}
                  </Button>
                ))}
              </div>
            </div>

            {/* Zoom Fit vs 100% + Fullscreen */}
            <div className="inline-flex flex-wrap items-center gap-1 max-lg:order-4 max-lg:@min-[15rem]/studio-header:justify-self-end @max-[15rem]/studio-header:col-span-2 @max-[15rem]/studio-header:justify-self-start">
              <Button
                type="button"
                variant="outline"
                size="xs"
                className="h-7 px-1.5 font-mono text-[10.5px] sm:px-2 sm:text-[11px]"
                aria-description="切换预览缩放模式"
                title={zoomMode === "fit" ? "按原尺寸预览" : "适应窗口"}
                onClick={() => setZoomMode((m) => (m === "fit" ? "100" : "fit"))}
              >
                {zoomMode === "fit" ? `适配 ${scalePercent}%` : "100%"}
              </Button>
              <Button
                type="button"
                variant="outline"
                size="xs"
                className="lg:size-7 lg:p-0 @max-[15rem]/studio-header:px-1"
                aria-label="全屏预览"
                title="全屏预览"
                onClick={() => {
                  setFullscreenZoom("fit");
                  setFullscreenOpen(true);
                }}
              >
                <ExpandIcon className="size-3.5" aria-hidden="true" />
                <span className="lg:hidden">全屏</span>
              </Button>
            </div>
          </div>
          {actions}
        </header>

        <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
          {children}
          <section
            className={cn(
              "checkout-preview-stage @container/canvas relative min-w-0 flex-1 flex-col overflow-hidden bg-muted/35 lg:flex lg:h-auto lg:min-h-0",
              mobilePane === "preview" ? "flex min-h-0" : "hidden",
            )}
          >
            <div className="min-h-0 flex-1 overflow-hidden">
              <CheckoutPreviewFrame
                {...sharedPreviewProps}
                zoomMode={zoomMode}
                {...interaction}
                activeTarget={activeTarget}
                onScaleChange={setScalePercent}
              />
            </div>
            {dock}
          </section>
        </div>
      </div>

      {/* Fit first, then allow pixel-for-pixel inspection without leaving the preview. */}
      <Dialog open={fullscreenOpen} onOpenChange={setFullscreenOpen}>
        <DialogContent className="flex h-dvh max-h-dvh w-full max-w-none flex-col gap-0 overflow-hidden rounded-none p-0 sm:max-w-none">
          <DialogHeader className="flex shrink-0 flex-row flex-wrap items-center justify-between gap-2 border-b border-border py-2.5 pr-3 pl-3 sm:pr-12 sm:pl-4">
            <div className="flex min-w-0 flex-wrap items-center gap-2 max-sm:pr-9">
              <DialogTitle className="text-sm font-semibold">收银台预览</DialogTitle>
              <Button
                type="button"
                variant="outline"
                size="xs"
                onClick={() => setFullscreenZoom((mode) => mode === "fit" ? "100" : "fit")}
              >
                {fullscreenZoom === "fit" ? "原尺寸 1:1" : "适应窗口"}
              </Button>
              <Button
                type="button"
                variant="outline"
                size="icon-xs"
                aria-label="切换全屏预览明暗"
                aria-pressed={previewTheme === "dark"}
                onClick={() => setThemeMode(previewTheme === "light" ? "dark" : "light")}
              >
                {previewTheme === "dark" ? (
                  <SunIcon className="size-3.5" aria-hidden="true" />
                ) : (
                  <MoonIcon className="size-3.5" aria-hidden="true" />
                )}
              </Button>
            </div>
            <div className="flex min-w-0 max-w-full items-center gap-2">
              <PreviewStateButtons
                value={previewState}
                variant="fullscreen"
                onChange={switchPreviewState}
              />
            </div>
          </DialogHeader>
          <div className="min-h-0 flex-1 overflow-hidden">
            <CheckoutPreviewFrame
              {...sharedPreviewProps}
              zoomMode={fullscreenZoom}
              interactiveHotspots={false}
              fullscreen
            />
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
