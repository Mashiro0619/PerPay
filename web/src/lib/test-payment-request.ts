import { workspaceApi } from "@/api/workspace";
import { createContext, useContext, useEffect, useRef, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import {
  ApiError,
  api,
  refreshOperationalData,
  result,
  type AdminTestPaymentRequest,
} from "@/api/client";
import { parseAmount } from "@/lib/format";
import { createOperationKey } from "@/lib/idempotency";

const creationTimeout = 20_000;
// Only these documented pre-creation rejections prove a first request did not create an order.
const rejectedBeforeCreation: Readonly<Record<string, number>> = {
  validation_failed: 422,
  csrf_invalid: 403,
  origin_not_allowed: 403,
  auth_rate_limited: 429,
  reconciliation_not_ready: 503,
  system_not_configured: 503,
  amount_slots_exhausted: 503,
  alipay_accounts_unavailable: 503,
  site_paused: 503,
  site_order_limit_exceeded: 503,
  site_not_found: 404,
};
function definitelyRejected(error: unknown) {
  return (
    error instanceof ApiError &&
    rejectedBeforeCreation[error.code] === error.status
  );
}

export type TestPaymentValidation = {
  field: "site" | "amount";
  message: string;
};

export function useTestPaymentRequest(active: boolean) {
  const [clientId, setClientId] = useState("");
  const [fixedClientId, setFixedClientId] = useState<string | null>(null);
  const ownerScope = useRef<string | null>(null);
  const requestedScope = useRef<string | null>(null);
  const [amount, setAmount] = useState("0.01");
  const [validation, setValidation] = useState<TestPaymentValidation | null>(null);
  const [generation, setGeneration] = useState(0);
  const [recovery, setRecovery] = useState<AdminTestPaymentRequest | null>(
    null,
  );
  const unresolved = useRef<AdminTestPaymentRequest | null>(null);
  const key = useRef(createOperationKey());
  const sending = useRef(false);
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);

  const create = useMutation({
    // Financial commands must not silently resume from an offline queue.
    networkMode: "always",
    mutationFn: async (body: AdminTestPaymentRequest) => {
      const operation = new AbortController();
      controller.current = operation;
      const timer = window.setTimeout(
        () =>
          operation.abort(new DOMException("等待创建结果超时", "TimeoutError")),
        creationTimeout,
      );
      try {
        const response = await result(
          workspaceApi(ownerScope.current).createAdministratorTestPayment({
            body,
            signal: operation.signal,
          }),
        );
        const order = response?.data;
        if (
          !order ||
          typeof order.order_id !== "string" ||
          !order.order_id ||
          typeof order.merchant_order_no !== "string" ||
          !Number.isSafeInteger(order.requested_amount_cents) ||
          !Number.isSafeInteger(order.payable_amount_cents) ||
          (order.received_amount_cents !== null &&
            !Number.isSafeInteger(order.received_amount_cents)) ||
          typeof order.checkout?.checkout_url !== "string" ||
          !["UNPAID", "CONFIRMED", "DISPUTED"].includes(order.payment?.status)
        ) {
          throw new Error("服务未返回完整的订单结果，请重试上一次操作。");
        }
        return response;
      } catch (error) {
        if (
          operation.signal.reason instanceof DOMException &&
          operation.signal.reason.name === "TimeoutError"
        )
          throw new Error(
            "等待创建结果超时。停止等待并不代表服务端已取消创建。",
          );
        throw error;
      } finally {
        window.clearTimeout(timer);
        if (controller.current === operation) controller.current = null;
      }
    },
    onError: (error, body) => {
      // A later rejection cannot settle the outcome of an earlier lost response.
      if (unresolved.current || !definitelyRejected(error)) {
        unresolved.current = body;
        setRecovery(body);
      }
    },
    onSuccess: () => {
      unresolved.current = null;
      setRecovery(null);
      void refreshOperationalData();
    },
    onSettled: () => {
      sending.current = false;
    },
  });
  const status = useQuery({
    queryKey: ["status"],
    queryFn: ({ signal }) =>
      result(api.getAdministratorSystemStatus({ signal })),
    enabled: active && !create.data && !recovery,
    staleTime: 0,
  });
  const canCreate =
    !!status.data &&
    !status.isError &&
    !status.isFetching &&
    status.data.data.status !== "not_ready";
  const pending = create.isPending;
  useEffect(() => {
    if (!pending && !recovery) return;
    const beforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", beforeUnload);
    return () => window.removeEventListener("beforeunload", beforeUnload);
  }, [pending, recovery]);
  function submit(): "submitted" | "blocked" | "invalid-site" | "invalid-amount" {
    if (
      sending.current ||
      pending ||
      create.data ||
      (!unresolved.current && !canCreate)
    )
      return "blocked";
    let body = unresolved.current;
    if (!body) {
      if (!clientId) {
        setValidation({ field: "site", message: "请选择业务网站。" });
        return "invalid-site";
      }
      try {
        const cents = parseAmount(amount);
        body = { api_client_id: clientId, amount_cents: cents, test_payment_id: key.current({ clientId, cents }) };
      } catch (error) {
        setValidation({
          field: "amount",
          message: error instanceof Error ? error.message : "请输入有效的测试金额。",
        });
        return "invalid-amount";
      }
    }
    setValidation(null);
    sending.current = true;
    create.mutate(body);
    return "submitted";
  }
  function editAmount(value: string) {
    if (sending.current || pending || unresolved.current || create.data) return;
    setAmount(value);
    setValidation(null);
    create.reset();
  }
  function bindSite(value: string | null) {
    requestedScope.current = value;
    if (sending.current || pending || unresolved.current) return;
    if (ownerScope.current === value) return;
    ownerScope.current = value; setFixedClientId(value); setClientId(value ?? "");
    key.current = createOperationKey(); setValidation(null); create.reset(); setGeneration(n => n + 1);
  }
  function editSite(value: string) {
    if (ownerScope.current) return;
    if (sending.current || pending || unresolved.current || create.data) return;
    setClientId(value);
    setValidation(null);
    create.reset();
  }
  function startNew() {
    if (sending.current || pending || unresolved.current || !create.data)
      return;
    if (ownerScope.current !== requestedScope.current) {
      ownerScope.current = requestedScope.current; setFixedClientId(requestedScope.current); setClientId(requestedScope.current ?? "");
    }
    key.current = createOperationKey();
    setAmount("0.01");
    setValidation(null);
    create.reset();
    setGeneration((value) => value + 1);
  }
  return {
    clientId,
    fixedClientId,
    bindSite,
    editSite,
    amount,
    validation,
    generation,
    recovery,
    create,
    status,
    pending,
    canCreate,
    submit,
    editAmount,
    startNew,
    isSubmitting: () => sending.current || pending,
  };
}

export const TestPaymentRequestContext = createContext<ReturnType<
  typeof useTestPaymentRequest
> | null>(null);
export function useCurrentTestPayment() {
  const value = useContext(TestPaymentRequestContext);
  if (!value) throw new Error("Test payment requires TestPaymentProvider");
  return value;
}
