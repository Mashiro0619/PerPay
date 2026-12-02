import { useSyncExternalStore } from "react";
import { Monitor, Moon, Sun } from "lucide-react";
import { Button } from "./components/ui/button";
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
const getPreference = () => window.perpayTheme?.getPreference() ?? "system";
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

export function ThemeControl({
  className,
  menuClassName,
  submenu = false,
  labels = DEFAULT_THEME_LABELS,
}: {
  className?: string;
  menuClassName?: string;
  submenu?: boolean;
  labels?: ThemeControlLabels;
}) {
  const preference = useSyncExternalStore(
    subscribe,
    getPreference,
    () => "system",
  );
  const localizedModes = [
    { value: "light", label: labels.light, icon: Sun },
    { value: "dark", label: labels.dark, icon: Moon },
    { value: "system", label: labels.system, icon: Monitor },
  ] as const;
  const activeMode =
    localizedModes.find((mode) => mode.value === preference) ?? localizedModes[2];
  const Icon = activeMode.icon;
  const choices = <DropdownMenuRadioGroup value={preference} onValueChange={(value) => window.perpayTheme?.setPreference(value as ThemePreference)}>
    {localizedModes.map((mode) => <DropdownMenuRadioItem key={mode.value} value={mode.value} closeOnClick={submenu}><mode.icon />{mode.label}</DropdownMenuRadioItem>)}
  </DropdownMenuRadioGroup>;
  if (submenu) return <DropdownMenuSub>
    <DropdownMenuSubTrigger aria-label={labels.ariaCurrent(activeMode.label)}><Icon />{labels.label}</DropdownMenuSubTrigger>
    <DropdownMenuSubContent className="w-44 max-w-[calc(100dvw-2rem)]">{choices}</DropdownMenuSubContent>
  </DropdownMenuSub>;
  return (
    <div className={className}>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              variant="ghost"
              aria-label={labels.ariaCurrent(activeMode.label)}
            />
          }
        >
          <Icon data-icon="inline-start" />
          <span className="sr-only sm:not-sr-only">{labels.label}</span>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className={menuClassName}>
          {choices}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
