import {
  createContext,
  lazy,
  Suspense,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";
import { useLocation, useMatch } from "react-router";
import { ScanLine } from "lucide-react";
import { useWorkspace } from "@/workspace";
import { actualPageAddress } from "@/lib/navigation-selection";
import {
  TestPaymentRequestContext,
  useTestPaymentRequest,
} from "@/lib/test-payment-request";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/admin-dialog";
import { Spinner } from "@/components/ui/spinner";

const TestPaymentDialog = lazy(() =>
  import("@/pages/TestPayment").then((module) => ({
    default: module.TestPaymentDialog,
  })),
);

function TestPaymentLoadingDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>发起测试收款</DialogTitle>
        </DialogHeader>
        <div role="status" className="flex items-center gap-2 py-4 text-sm text-muted-foreground">
          <Spinner aria-hidden="true" />
          正在准备测试收款环境…
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            取消
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

const TestPaymentContext = createContext<((trigger?: HTMLElement | null) => void) | null>(null);

export function useOpenTestPayment() {
  const open = useContext(TestPaymentContext);
  return () => open?.(null);
}

export function useTestPaymentTrigger() {
  const open = useContext(TestPaymentContext);
  return open ? () => open(null) : null;
}

export function TestPaymentProvider({ children }: { children: ReactNode }) {
  const location = useLocation();
  const pageAddress = actualPageAddress(location);
  const { clientId } = useWorkspace();
  const [open, setOpen] = useState(false);
  const [started, setStarted] = useState(false);
  const standalone = useMatch("/test-payment") !== null;
  const request = useTestPaymentRequest(open || standalone);
  const bindSite = useRef(request.bindSite);
  useLayoutEffect(() => {
    bindSite.current = request.bindSite;
  });
  const trigger = useRef<HTMLElement | null>(null);
  const finalFocus = () =>
    trigger.current?.isConnected
      ? trigger.current
      : document.getElementById("main-content");

  useEffect(() => {
    setOpen(false);
  }, [pageAddress]);

  useEffect(() => {
    if (standalone) {
      bindSite.current(null);
    }
  }, [standalone]);

  return (
    <TestPaymentContext
      value={(element) => {
        trigger.current = element ?? null;
        request.bindSite(clientId);
        setStarted(true);
        setOpen(true);
      }}
    >
      <TestPaymentRequestContext value={request}>
        {children}
        {started && !standalone && (
          <Suspense
            fallback={<TestPaymentLoadingDialog open={open} onOpenChange={setOpen} />}
          >
            <TestPaymentDialog
              open={open}
              onOpenChange={setOpen}
              finalFocus={finalFocus}
            />
          </Suspense>
        )}
      </TestPaymentRequestContext>
    </TestPaymentContext>
  );
}

export function TestPaymentButton({
  children = "测试收款",
  variant = "outline",
  iconOnly = false,
  ...props
}: Pick<
  ComponentProps<typeof Button>,
  "children" | "className" | "size" | "variant" | "title" | "disabled" | "aria-label"
> & {
  iconOnly?: boolean;
}) {
  const show = useContext(TestPaymentContext);
  if (!show) throw new Error("TestPaymentButton requires TestPaymentProvider");
  return (
    <Button
      type="button"
      variant={variant}
      {...props}
      aria-haspopup="dialog"
      onClick={(event) => show(event.currentTarget)}
    >
      <ScanLine
        data-icon={iconOnly ? undefined : "inline-start"}
        aria-hidden="true"
      />
      {iconOnly ? <span className="sr-only">{children}</span> : children}
    </Button>
  );
}
