import { useEffect, useRef, useSyncExternalStore } from "react";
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

let themeTransitionToken = 0;

function resolveThemeMode(preference: ThemePreference): "light" | "dark" {
  if (preference === "light" || preference === "dark") return preference;
  const fromBridge = window.perpayTheme?.getSystemTheme?.();
  if (fromBridge === "light" || fromBridge === "dark") return fromBridge;
  if (typeof window.matchMedia === "function") {
    return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  }
  return "light";
}

export function applyThemePreferenceValue(
  current: ThemePreference,
  next: ThemePreference,
) {
  const setter = window.perpayTheme?.setPreference;
  if (!setter) return;
  const rawPath = stripAdminBasePath(window.location.pathname);
  const currentResolved = resolveThemeMode(current);
  const nextResolved = resolveThemeMode(next);
  if (
    currentResolved === nextResolved ||
    prefersReducedMotion() ||
    hasPrivateSurfaceOpen() ||
    isPrivateRoute(rawPath) ||
    typeof document.startViewTransition !== "function"
  ) {
    setter(next);
    return;
  }
  const token = ++themeTransitionToken;
  const cleanup = () => {
    if (token === themeTransitionToken) {
      delete document.documentElement.dataset.themeTransition;
    }
  };
  document.documentElement.dataset.themeTransition = "true";
  try {
    const transition = document.startViewTransition(() => {
      setter(next);
    });
    transition.ready?.catch(() => undefined);
    transition.updateCallbackDone?.catch(() => undefined);
    transition.finished.then(cleanup, cleanup);
  } catch {
    cleanup();
    setter(next);
  }
}

export function useThemePreference(): {
  preference: ThemePreference;
  setPreference: (next: ThemePreference) => void;
} {
  const preference = useSyncExternalStore(
    subscribe,
    getPreference,
    (): ThemePreference => "system",
  );
  return {
    preference,
    setPreference: (next) => applyThemePreferenceValue(preference, next),
  };
}

export function ThemeControl({
  className,
  menuClassName,
  submenu = false,
  iconOnly = false,
  labels = DEFAULT_THEME_LABELS,
}: {
  className?: string;
  menuClassName?: string;
  submenu?: boolean;
  /** Compact icon-only trigger (used in admin topbar to match sibling icon buttons). */
  iconOnly?: boolean;
  labels?: ThemeControlLabels;
}) {
  const preference = useSyncExternalStore(
    subscribe,
    getPreference,
    (): ThemePreference => "system",
  );
  const localizedModes = [
    { value: "light", label: labels.light, icon: Sun },
    { value: "dark", label: labels.dark, icon: Moon },
    { value: "system", label: labels.system, icon: Monitor },
  ] as const;
  const activeMode =
    localizedModes.find((mode) => mode.value === preference) ?? localizedModes[2];
  const Icon = activeMode.icon;
  const previousPreferenceRef = useRef<ThemePreference>(preference);
  const animateIcon = previousPreferenceRef.current !== preference;
  useEffect(() => {
    previousPreferenceRef.current = preference;
  }, [preference]);

  function applyThemePreference(next: ThemePreference) {
    const setter = window.perpayTheme?.setPreference;
    if (!setter) return;
    const rawPath = stripAdminBasePath(window.location.pathname);
    const currentResolved = resolveThemeMode(preference);
    const nextResolved = resolveThemeMode(next);
    if (
      currentResolved === nextResolved ||
      prefersReducedMotion() ||
      hasPrivateSurfaceOpen() ||
      isPrivateRoute(rawPath) ||
      typeof document.startViewTransition !== "function"
    ) {
      setter(next);
      return;
    }
    const token = ++themeTransitionToken;
    const cleanup = () => {
      if (token === themeTransitionToken) {
        delete document.documentElement.dataset.themeTransition;
      }
    };
    document.documentElement.dataset.themeTransition = "true";
    try {
      const transition = document.startViewTransition(() => {
        setter(next);
      });
      transition.ready?.catch(() => undefined);
      transition.updateCallbackDone?.catch(() => undefined);
      transition.finished.then(cleanup, cleanup);
    } catch {
      cleanup();
      setter(next);
    }
  }
  const choices = <DropdownMenuRadioGroup value={preference} onValueChange={(value) => applyThemePreference(value as ThemePreference)}>
    {localizedModes.map((mode) => <DropdownMenuRadioItem key={mode.value} value={mode.value} closeOnClick><mode.icon aria-hidden="true" />{mode.label}</DropdownMenuRadioItem>)}
  </DropdownMenuRadioGroup>;
  if (submenu) return <DropdownMenuSub>
    <DropdownMenuSubTrigger aria-label={labels.ariaCurrent(activeMode.label)}><Icon aria-hidden="true" />{labels.label}</DropdownMenuSubTrigger>
    <DropdownMenuSubContent className="w-44 max-w-[calc(100dvw-2rem)]">{choices}</DropdownMenuSubContent>
  </DropdownMenuSub>;
  const triggerButton = (
    <Button
      type="button"
      variant="ghost"
      size={iconOnly ? "icon" : "default"}
      aria-label={labels.ariaCurrent(activeMode.label)}
      className={
        iconOnly ? undefined : "max-sm:size-8 max-sm:justify-center max-sm:gap-0! max-sm:px-0!"
      }
    />
  );

  return (
    <div className={className}>
      <DropdownMenu>
        {iconOnly ? (
          <Tooltip>
            <TooltipTrigger render={<DropdownMenuTrigger render={triggerButton} />}>
              <Icon
                key={preference}
                aria-hidden="true"
                className={animateIcon ? "admin-icon-pop" : undefined}
              />
            </TooltipTrigger>
            <TooltipContent side="bottom">
              {labels.label}（{activeMode.label}）
            </TooltipContent>
          </Tooltip>
        ) : (
          <DropdownMenuTrigger render={triggerButton}>
            <Icon
              key={preference}
              data-icon="inline-start"
              aria-hidden="true"
              className={animateIcon ? "admin-icon-pop" : undefined}
            />
            <span className="sr-only sm:not-sr-only">{labels.label}</span>
          </DropdownMenuTrigger>
        )}
        <DropdownMenuContent align="end" className={menuClassName}>
          {choices}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
