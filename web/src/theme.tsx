import { useRef, useState, useSyncExternalStore } from "react";
import { Monitor, Moon, Sun } from "lucide-react";
import { prefersReducedMotion } from "./lib/motion";
import {
  hasPrivateSurfaceOpen,
  isPrivateRoute,
  stripAdminBasePath,
} from "./lib/private-routes";
import { Button } from "./components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "./components/ui/tooltip";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSub,
  DropdownMenuSubTrigger,
  DropdownMenuSubContent,
} from "./components/ui/dropdown-menu";
export type ThemePreference = "light" | "dark" | "system";
declare global {
  interface Window {
    perpayTheme?: {
      getPreference: () => ThemePreference;
      getSystemTheme?: () => "light" | "dark";
      setPreference: (value: ThemePreference) => void;
      subscribe: (listener: () => void) => () => void;
    };
  }
}
const subscribe = (listener: () => void) =>
  window.perpayTheme?.subscribe(listener) ?? (() => undefined);
const getPreference = (): ThemePreference => window.perpayTheme?.getPreference() ?? "system";
export interface ThemeControlLabels {
  readonly label: string;
  readonly ariaCurrent: (modeLabel: string) => string;
  readonly light: string;
  readonly dark: string;
  readonly system: string;
}

const DEFAULT_THEME_LABELS: ThemeControlLabels = {
  label: "外观",
  ariaCurrent: (modeLabel) => `外观，当前${modeLabel}`,
  light: "浅色",
  dark: "深色",
  system: "跟随系统",
};

const THEME_MODES = [
  { value: "light", icon: Sun },
  { value: "dark", icon: Moon },
  { value: "system", icon: Monitor },
] as const;

interface ThemeChange {
  view?: ViewTransition;
}

let pendingTheme: ThemeChange | null = null;

function avoidThemeSnapshot() {
  return prefersReducedMotion() || hasPrivateSurfaceOpen() ||
    isPrivateRoute(stripAdminBasePath(window.location.pathname));
}

function resolveThemeMode(preference: ThemePreference): "light" | "dark" {
  if (preference === "light" || preference === "dark") return preference;
  const fromBridge = window.perpayTheme?.getSystemTheme?.();
  if (fromBridge === "light" || fromBridge === "dark") return fromBridge;
  if (typeof window.matchMedia === "function") {
    return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  }
  return "light";
}

export function useSystemTheme() {
  return useSyncExternalStore(subscribe, () => resolveThemeMode("system"), () => "light" as const);
}

export function applyThemePreferenceValue(
  current: ThemePreference,
  next: ThemePreference,
) {
  const setter = window.perpayTheme?.setPreference;
  if (!setter) return;

  // Skipping a browser transition does not cancel its update callback.
  const previous = pendingTheme;
  pendingTheme = null;
  previous?.view?.skipTransition();
  delete document.documentElement.dataset.themeTransition;
  if (
    typeof document.startViewTransition !== "function" ||
    resolveThemeMode(current) === resolveThemeMode(next) ||
    avoidThemeSnapshot()
  ) {
    setter(next);
    return;
  }

  const request: ThemeChange = {};
  pendingTheme = request;
  let applied = false;
  const finish = () => {
    if (pendingTheme !== request) return;
    pendingTheme = null;
    delete document.documentElement.dataset.themeTransition;
    if (!applied) setter(next);
  };
  document.documentElement.dataset.themeTransition = "true";
  try {
    request.view = document.startViewTransition(() => {
      if (pendingTheme !== request || applied) return;
      if (avoidThemeSnapshot()) request.view?.skipTransition();
      applied = true;
      setter(next);
    });
    request.view.ready?.catch(() => undefined);
    request.view.updateCallbackDone?.catch(() => undefined);
    request.view.finished.then(finish, finish);
  } catch {
    finish();
  }
}

export function ThemeControl({
  className,
  menuClassName,
  submenu = false,
  iconOnly = false,
  tooltip = true,
  labels = DEFAULT_THEME_LABELS,
}: {
  className?: string;
  menuClassName?: string;
  submenu?: boolean;
  /** Compact icon-only trigger (used in admin topbar to match sibling icon buttons). */
  iconOnly?: boolean;
  /** Wrap iconOnly trigger in a Radix/Base Tooltip (disable when no TooltipProvider is mounted). */
  tooltip?: boolean;
  labels?: ThemeControlLabels;
}) {
  const preference = useSyncExternalStore(
    subscribe,
    getPreference,
    (): ThemePreference => "system",
  );
  const activeMode = THEME_MODES.find((mode) => mode.value === preference) ?? THEME_MODES[2];
  const Icon = activeMode.icon;
  const [menuOpen, setMenuOpen] = useState(false);
  const initialPreferenceRef = useRef<ThemePreference>(preference);
  const hasChanged = initialPreferenceRef.current !== preference;

  const ariaCurrent = labels.ariaCurrent(labels[activeMode.value]);
  const choices = (
    <DropdownMenuRadioGroup
      value={preference}
      onValueChange={(value) => {
        if (value !== "light" && value !== "dark" && value !== "system") return;
        if (!submenu) setMenuOpen(false);
        applyThemePreferenceValue(preference, value);
      }}
    >
      {THEME_MODES.map((mode) => (
        <DropdownMenuRadioItem key={mode.value} value={mode.value} closeOnClick>
          <mode.icon aria-hidden="true" />
          {labels[mode.value]}
        </DropdownMenuRadioItem>
      ))}
    </DropdownMenuRadioGroup>
  );
  if (submenu) {
    return (
      <DropdownMenuSub>
        <DropdownMenuSubTrigger aria-label={ariaCurrent}>
          <Icon aria-hidden="true" />
          {labels.label}
        </DropdownMenuSubTrigger>
        <DropdownMenuSubContent className="w-44 max-w-[calc(100dvw-2rem)]">
          {choices}
        </DropdownMenuSubContent>
      </DropdownMenuSub>
    );
  }
  const triggerButton = (
    <Button
      type="button"
      variant="ghost"
      size={iconOnly ? "icon" : "default"}
      aria-label={ariaCurrent}
      title={iconOnly && !tooltip ? ariaCurrent : undefined}
      className={
        iconOnly ? undefined : "max-sm:size-8 max-sm:justify-center max-sm:gap-0! max-sm:px-0!"
      }
    />
  );

  const triggerContent = (
    <>
      <Icon
        key={preference}
        data-icon={iconOnly ? undefined : "inline-start"}
        aria-hidden="true"
        className={hasChanged ? "admin-icon-pop" : undefined}
      />
      {!iconOnly && <span className="sr-only sm:not-sr-only">{labels.label}</span>}
    </>
  );

  return (
    <div className={className}>
      <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
        {iconOnly && tooltip ? (
          <Tooltip disabled={menuOpen}>
            <TooltipTrigger render={<DropdownMenuTrigger render={triggerButton} />}>
              {triggerContent}
            </TooltipTrigger>
            <TooltipContent side="bottom">{ariaCurrent}</TooltipContent>
          </Tooltip>
        ) : (
          <DropdownMenuTrigger render={triggerButton}>
            {triggerContent}
          </DropdownMenuTrigger>
        )}
        <DropdownMenuContent data-theme-menu="" align="end" className={menuClassName}>
          {choices}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
