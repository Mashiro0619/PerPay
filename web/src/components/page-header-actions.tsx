import {
  createContext,
  cloneElement,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type Dispatch,
  type ReactElement,
  type ReactNode,
  type RefObject,
  type SetStateAction,
} from "react";
import { createPortal } from "react-dom";
import { useLocation } from "react-router";
import { useIsMobile } from "@/hooks/use-mobile";
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { ThemeControl } from "@/theme";
import { useWorkspaceSwitching } from "@/lib/workspace-navigation-state";
import { cn } from "@/lib/utils";

type ActionsHost = {
  target: HTMLDivElement | null;
  setTarget: (target: HTMLDivElement | null) => void;
  mobile: boolean;
  triggerRef: RefObject<HTMLButtonElement | null>;
  hasPageActions: boolean;
  setPageActions: Dispatch<SetStateAction<number>>;
};
const ActionsContext = createContext<ActionsHost | null>(null);
export const PageActionMenuContext = createContext<RefObject<HTMLButtonElement | null> | null>(null);
export const usePageActionMenu = () => useContext(PageActionMenuContext);
export const usePageHeaderMenu = () => useContext(ActionsContext);

/** An overlay owns its actions instead of publishing them into the background header. */
export function InlinePageHeaderActions({ children }: { children: ReactNode }) {
  return <ActionsContext value={null}><PageActionMenuContext value={null}>{children}</PageActionMenuContext></ActionsContext>;
}

export function PageHeaderActionsProvider({
  children,
  presentation = "responsive",
}: {
  children: ReactNode;
  presentation?: "responsive" | "inline";
}) {
  const [target, setTarget] = useState<HTMLDivElement | null>(null);
  const isMobile = useIsMobile();
  const mobile = presentation === "responsive" && isMobile;
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const [open, setOpen] = useState(false);
  const [pageActions, setPageActions] = useState(0);
  const { pathname } = useLocation();
  useEffect(() => setOpen(false), [pathname, mobile]);
  const value = useMemo(() => ({ target, setTarget, mobile, triggerRef, hasPageActions: pageActions > 0, setPageActions }), [target, mobile, pageActions]);
  // The header trigger and each route's popup share the same menu root.
  return <ActionsContext value={value}>
    <DropdownMenu open={open} onOpenChange={setOpen}>{children}</DropdownMenu>
  </ActionsContext>;
}

export function PageHeaderActionsSlot({ className, ...props }: ComponentProps<"div">) {
  const host = useContext(ActionsContext);
  return (
    <div
      {...props}
      ref={host?.setTarget}
      className={cn("flex items-center gap-1 empty:hidden sm:gap-2", className)}
      data-page-header-actions
    />
  );
}

/** Actions retain their page's query and draft contexts in both presentations.
 * Unmounting the route removes its actions without stale callback registration.
 */
export function PageHeaderActions({ children }: { children: ReactNode }) {
  const host = useContext(ActionsContext);
  const register = host?.setPageActions;
  useEffect(() => {
    if (!register) return;
    register(count => count + 1);
    return () => register(count => count - 1);
  }, [register]);
  // Standalone page/test renders have no application header.
  if (!host)
    return (
      <div className="flex items-center justify-end gap-2">{children}</div>
    );
  // Render mobile items beneath their actual Popup so Base UI can register
  // them for arrow-key navigation while preserving the route's contexts.
  if (host.mobile) return <PageHeaderMenuContent>{children}</PageHeaderMenuContent>;
  return host.target ? createPortal(children, host.target) : null;
}

export function PageHeaderMenuContent({ children, busy = false }: { children?: ReactNode; busy?: boolean }) {
  const host = useContext(ActionsContext);
  const switching = useWorkspaceSwitching();
  return <DropdownMenuContent sticky align="end" aria-label="页面操作" data-header-mobile-actions className="w-56 max-w-[calc(100dvw-2rem)]" inert={busy || switching}>
    <PageActionMenuContext value={host?.triggerRef ?? null}>
      {children && <><DropdownMenuGroup>{children}</DropdownMenuGroup><DropdownMenuSeparator /></>}
      <DropdownMenuGroup><ThemeControl submenu /></DropdownMenuGroup>
    </PageActionMenuContext>
  </DropdownMenuContent>;
}

export function PageHeaderActionLink({
  children,
  tooltip,
}: {
  children: ReactElement<ComponentProps<"a">>;
  tooltip?: string;
}) {
  const menu = usePageActionMenu();
  if (menu) {
    return (
      <DropdownMenuItem
        render={cloneElement(children, { className: undefined })}
        nativeButton={false}
      >
        {children.props.children}
      </DropdownMenuItem>
    );
  }
  if (!tooltip) return children;
  return (
    <Tooltip>
      <TooltipTrigger render={children} />
      <TooltipContent>{tooltip}</TooltipContent>
    </Tooltip>
  );
}
