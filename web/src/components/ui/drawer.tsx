import * as React from "react";
import { Drawer as DrawerPrimitive } from "@base-ui/react/drawer";
import { XIcon } from "lucide-react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";

function Drawer({
  swipeDirection = "down",
  ...props
}: DrawerPrimitive.Root.Props) {
  return (
    <DrawerPrimitive.Root
      data-slot="drawer"
      swipeDirection={swipeDirection}
      {...props}
    />
  );
}

function DrawerTrigger({ ...props }: DrawerPrimitive.Trigger.Props) {
  return <DrawerPrimitive.Trigger data-slot="drawer-trigger" {...props} />;
}

function DrawerPortal({ ...props }: DrawerPrimitive.Portal.Props) {
  return <DrawerPrimitive.Portal data-slot="drawer-portal" {...props} />;
}

function DrawerClose({ ...props }: DrawerPrimitive.Close.Props) {
  return <DrawerPrimitive.Close data-slot="drawer-close" {...props} />;
}

function DrawerOverlay({
  className,
  ...props
}: DrawerPrimitive.Backdrop.Props) {
  return (
    <DrawerPrimitive.Backdrop
      data-slot="drawer-overlay"
      className={cn(
        "fixed inset-0 isolate z-50 overflow-hidden overscroll-contain bg-(--overlay-scrim) transition-opacity duration-[calc(280ms*var(--drawer-swipe-strength,1))] ease-(--motion-ease-enter) supports-backdrop-filter:backdrop-blur-[2px] data-swiping:transition-none data-starting-style:opacity-0 data-ending-style:opacity-0",
        className,
      )}
      {...props}
    />
  );
}

function DrawerContent({
  className,
  children,
  showCloseButton = true,
  showHandle = true,
  fullScreen = false,
  ...props
}: DrawerPrimitive.Popup.Props & {
  showCloseButton?: boolean;
  showHandle?: boolean;
  fullScreen?: boolean;
}) {
  return (
    <DrawerPortal>
      <DrawerOverlay />
      <DrawerPrimitive.Viewport
        data-slot="drawer-viewport"
        className={cn(
          "fixed inset-0 z-50 flex items-end justify-center outline-none",
          fullScreen && "items-stretch",
        )}
      >
        <DrawerPrimitive.Popup
          data-slot="dialog-content"
          data-mobile-drawer="true"
          data-overlay-viewport="dialog"
          className={cn(
            "relative flex w-full min-w-0 flex-col overflow-hidden bg-popover text-sm text-popover-foreground shadow-2xl ring-1 ring-foreground/10 outline-none",
            fullScreen
              ? "h-dvh max-h-dvh rounded-none pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]"
              : "max-h-[92dvh] rounded-t-2xl rounded-b-none",
            "[transform:translateY(var(--drawer-swipe-movement-y,0px))] transition-transform duration-[calc(320ms*var(--drawer-swipe-strength,1))] ease-[cubic-bezier(0.32,0.72,0,1)] motion-reduce:transition-none data-swiping:select-none data-swiping:transition-none data-starting-style:[transform:translateY(100%)] data-ending-style:[transform:translateY(100%)]",
            className,
          )}
          {...props}
        >
          {showHandle && !fullScreen && (
            <div
              data-slot="drawer-handle"
              className="flex shrink-0 touch-none items-center justify-center pt-2.5 pb-1"
            >
              <span
                aria-hidden="true"
                className="h-1 w-10 rounded-full bg-muted-foreground/30"
              />
            </div>
          )}
          {showCloseButton && (
            <DrawerPrimitive.Close
              data-slot="dialog-close"
              render={
                <Button
                  variant="ghost"
                  className={cn(
                    "absolute right-2 z-10 size-9 text-muted-foreground hover:text-foreground",
                    fullScreen ? "top-[calc(0.5rem+env(safe-area-inset-top))]" : "top-2.5",
                  )}
                  size="icon"
                />
              }
            >
              <XIcon aria-hidden="true" />
              <span className="sr-only">关闭抽屉</span>
            </DrawerPrimitive.Close>
          )}
          <DrawerPrimitive.Content
            data-slot="drawer-inner"
            className="flex min-h-0 flex-1 flex-col overflow-hidden"
          >
            {children}
          </DrawerPrimitive.Content>
        </DrawerPrimitive.Popup>
      </DrawerPrimitive.Viewport>
    </DrawerPortal>
  );
}

function DrawerHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="dialog-header"
      className={cn(
        "flex shrink-0 flex-col gap-1 px-4 pt-2 pr-12 pb-3 text-left",
        className,
      )}
      {...props}
    />
  );
}

function DrawerBody({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="drawer-body"
      className={cn(
        "flex min-h-0 flex-1 flex-col gap-4 overflow-x-hidden overflow-y-auto overscroll-contain px-4 py-1",
        className,
      )}
      {...props}
    />
  );
}

function DrawerFooter({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="dialog-footer"
      className={cn(
        "mt-2 flex shrink-0 flex-col-reverse gap-2 border-t bg-muted/45 px-4 pt-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] [&_[data-slot=button]]:min-h-10",
        className,
      )}
      {...props}
    />
  );
}

function DrawerTitle({ className, ...props }: DrawerPrimitive.Title.Props) {
  return (
    <DrawerPrimitive.Title
      data-slot="dialog-title"
      className={cn("text-base leading-snug font-semibold text-foreground", className)}
      {...props}
    />
  );
}

function DrawerDescription({
  className,
  ...props
}: DrawerPrimitive.Description.Props) {
  return (
    <DrawerPrimitive.Description
      data-slot="dialog-description"
      className={cn("text-[13px] leading-relaxed text-muted-foreground", className)}
      {...props}
    />
  );
}

export {
  Drawer,
  DrawerBody,
  DrawerClose,
  DrawerContent,
  DrawerDescription,
  DrawerFooter,
  DrawerHeader,
  DrawerOverlay,
  DrawerPortal,
  DrawerTitle,
  DrawerTrigger,
};
