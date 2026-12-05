import { createContext, useContext, type ComponentProps } from "react";
import { cn } from "@/lib/utils";
import { useIsMobile } from "@/hooks/use-mobile";
import * as DialogUI from "@/components/ui/dialog";
import * as AlertUI from "@/components/ui/alert-dialog";
import * as DrawerUI from "@/components/ui/drawer";

const DialogModeContext = createContext<"dialog" | "drawer">("dialog");

export {
  AlertDialogTrigger,
  AlertDialogCancel,
  AlertDialogAction,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogMedia,
} from "@/components/ui/alert-dialog";

export function Dialog({
  presentation = "auto",
  open,
  defaultOpen,
  onOpenChange,
  modal,
  disablePointerDismissal,
  children,
  ...rest
}: ComponentProps<typeof DialogUI.Dialog> & {
  presentation?: "auto" | "dialog" | "fullscreen";
}) {
  const isMobile = useIsMobile();
  const useDrawer = isMobile && presentation !== "dialog";

  if (useDrawer) {
    return (
      <DialogModeContext value="drawer">
        <DrawerUI.Drawer
          open={open}
          defaultOpen={defaultOpen}
          onOpenChange={
            onOpenChange
              ? (nextOpen, details) =>
                  onOpenChange(
                    nextOpen,
                    details as unknown as Parameters<NonNullable<typeof onOpenChange>>[1],
                  )
              : undefined
          }
          modal={modal}
          disablePointerDismissal={disablePointerDismissal}
          swipeDirection={presentation === "fullscreen" ? "down" : "down"}
        >
          {children}
        </DrawerUI.Drawer>
      </DialogModeContext>
    );
  }

  return (
    <DialogModeContext value="dialog">
      <DialogUI.Dialog
        open={open}
        defaultOpen={defaultOpen}
        onOpenChange={onOpenChange}
        modal={modal}
        disablePointerDismissal={disablePointerDismissal}
        {...rest}
      >
        {children}
      </DialogUI.Dialog>
    </DialogModeContext>
  );
}

export function DialogTrigger(props: ComponentProps<typeof DialogUI.DialogTrigger>) {
  const mode = useContext(DialogModeContext);
  if (mode === "drawer") {
    return (
      <DrawerUI.DrawerTrigger
        {...(props as unknown as ComponentProps<typeof DrawerUI.DrawerTrigger>)}
      />
    );
  }
  return <DialogUI.DialogTrigger {...props} />;
}

export function DialogClose(props: ComponentProps<typeof DialogUI.DialogClose>) {
  const mode = useContext(DialogModeContext);
  if (mode === "drawer") {
    return (
      <DrawerUI.DrawerClose
        {...(props as unknown as ComponentProps<typeof DrawerUI.DrawerClose>)}
      />
    );
  }
  return <DialogUI.DialogClose {...props} />;
}

export function DialogTitle({
  className,
  ...props
}: ComponentProps<typeof DialogUI.DialogTitle>) {
  const mode = useContext(DialogModeContext);
  if (mode === "drawer") {
    return (
      <DrawerUI.DrawerTitle
        className={className}
        {...(props as unknown as ComponentProps<typeof DrawerUI.DrawerTitle>)}
      />
    );
  }
  return <DialogUI.DialogTitle className={className} {...props} />;
}

export function DialogDescription({
  className,
  ...props
}: ComponentProps<typeof DialogUI.DialogDescription>) {
  const mode = useContext(DialogModeContext);
  if (mode === "drawer") {
    return (
      <DrawerUI.DrawerDescription
        className={className}
        {...(props as unknown as ComponentProps<typeof DrawerUI.DrawerDescription>)}
      />
    );
  }
  return <DialogUI.DialogDescription className={className} {...props} />;
}

export function DialogHeader({
  className,
  ...props
}: ComponentProps<typeof DialogUI.DialogHeader>) {
  const mode = useContext(DialogModeContext);
  if (mode === "drawer") {
    return (
      <div
        data-slot="dialog-header"
        className={cn(
          "flex shrink-0 flex-col gap-1 pt-1 pr-10 pb-2 text-left",
          className,
        )}
        {...props}
      />
    );
  }
  return <DialogUI.DialogHeader className={className} {...props} />;
}

export function DialogFooter({
  className,
  showCloseButton = false,
  children,
  ...props
}: ComponentProps<typeof DialogUI.DialogFooter>) {
  const mode = useContext(DialogModeContext);
  if (mode === "drawer") {
    return (
      <div
        data-slot="dialog-footer"
        className={cn(
          "sticky bottom-0 z-10 -mx-4 mt-auto -mb-4 flex shrink-0 flex-col-reverse gap-2 rounded-none border-t bg-popover/95 px-4 pt-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] backdrop-blur supports-backdrop-filter:bg-popover/90 [&_[data-slot=button]]:min-h-10",
          className,
        )}
        {...props}
      >
        {children}
        {showCloseButton && (
          <DrawerUI.DrawerClose
            className="inline-flex min-h-10 items-center justify-center rounded-lg border border-border bg-background px-4 text-sm font-medium hover:bg-muted"
          >
            关闭
          </DrawerUI.DrawerClose>
        )}
      </div>
    );
  }
  return (
    <DialogUI.DialogFooter
      className={className}
      showCloseButton={showCloseButton}
      {...props}
    >
      {children}
    </DialogUI.DialogFooter>
  );
}

export function DialogContent({
  kind = "form",
  size,
  scrollMode: _scrollMode,
  showCloseButton = true,
  fullScreenOnMobile = false,
  className,
  children,
  ...props
}: ComponentProps<typeof DialogUI.DialogContent> & {
  kind?: "form" | "technical" | "detail" | "compact";
  size?: "sm" | "md" | "lg" | "xl";
  scrollMode?: "content" | "body";
  fullScreenOnMobile?: boolean;
}) {
  const mode = useContext(DialogModeContext);
  if (mode === "drawer") {
    return (
      <DrawerUI.DrawerContent
        showCloseButton={showCloseButton}
        showHandle={!fullScreenOnMobile}
        fullScreen={fullScreenOnMobile}
        className={cn(
          "[&_[data-slot=drawer-inner]]:gap-3 [&_[data-slot=drawer-inner]]:overflow-y-auto [&_[data-slot=drawer-inner]]:overscroll-contain [&_[data-slot=drawer-inner]]:px-4 [&_[data-slot=drawer-inner]]:pt-1 [&_[data-slot=drawer-inner]]:pb-4",
          fullScreenOnMobile &&
            "[&_[data-slot=drawer-inner]]:p-0 [&_[data-slot=drawer-inner]]:gap-0",
          className,
        )}
        {...(props as unknown as ComponentProps<typeof DrawerUI.DrawerContent>)}
      >
        {children}
      </DrawerUI.DrawerContent>
    );
  }

  return (
    <DialogUI.DialogContent
      showCloseButton={showCloseButton}
      className={cn(
        "max-h-[calc(100dvh-2rem)] overflow-y-auto",
        size === "xl"
          ? "md:max-w-4xl"
          : size === "lg" || kind === "technical"
            ? "md:max-w-2xl"
            : kind === "compact"
              ? "md:max-w-md"
              : "md:max-w-lg",
        className,
      )}
      {...props}
    >
      {children}
    </DialogUI.DialogContent>
  );
}

export function AlertDialog(props: ComponentProps<typeof AlertUI.AlertDialog>) {
  return <AlertUI.AlertDialog {...props} />;
}

export function AlertDialogHeader({
  className,
  ...props
}: ComponentProps<typeof AlertUI.AlertDialogHeader>) {
  return (
    <AlertUI.AlertDialogHeader
      className={cn(
        "max-md:place-items-start max-md:text-left",
        className,
      )}
      {...props}
    />
  );
}

export function AlertDialogContent({
  className,
  children,
  ...props
}: ComponentProps<typeof AlertUI.AlertDialogContent>) {
  return (
    <AlertUI.AlertDialogContent
      className={cn(
        "max-md:top-auto max-md:right-0 max-md:bottom-0 max-md:left-0 max-md:flex max-md:max-h-[90dvh] max-md:w-full max-md:data-[size=default]:max-w-none max-md:data-[size=sm]:max-w-none max-md:translate-x-0 max-md:translate-y-0 max-md:flex-col max-md:gap-4 max-md:overflow-y-auto max-md:overscroll-contain max-md:rounded-t-2xl max-md:rounded-b-none max-md:p-4 max-md:pb-4 max-md:duration-(--motion-slow) max-md:data-starting-style:scale-100 max-md:data-starting-style:translate-y-full max-md:data-ending-style:scale-100 max-md:data-ending-style:translate-y-12 max-md:data-ending-style:duration-(--motion-base)",
        className,
      )}
      {...props}
    >
      {children}
    </AlertUI.AlertDialogContent>
  );
}

export function AlertDialogFooter({
  safeActionFirst,
  className,
  ...props
}: ComponentProps<typeof AlertUI.AlertDialogFooter> & {
  safeActionFirst?: boolean;
}) {
  return (
    <AlertUI.AlertDialogFooter
      className={cn(
        "max-md:sticky max-md:bottom-0 max-md:-mx-4 max-md:mt-auto max-md:-mb-4 max-md:flex max-md:flex-col-reverse max-md:rounded-none max-md:border-t max-md:bg-popover/95 max-md:px-4 max-md:pt-3 max-md:pb-[calc(0.75rem+env(safe-area-inset-bottom))] max-md:backdrop-blur max-md:[&_[data-slot=button]]:min-h-10",
        safeActionFirst && "flex-col max-md:flex-col",
        className,
      )}
      {...props}
    />
  );
}

export function DialogBody({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      className={cn(
        "flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto overscroll-contain py-1",
        className,
      )}
      {...props}
    />
  );
}
