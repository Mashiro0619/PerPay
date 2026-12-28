import { useEffect, useState } from "react";
import { useLocation, useNavigate } from "react-router";
import {
  AlertCircleIcon,
  CheckCircle2Icon,
  CheckIcon,
  EyeIcon,
  EyeOffIcon,
  LockKeyholeIcon,
  ShieldCheckIcon,
} from "lucide-react";
import { cn } from "cn";
import { ApiError } from "@/api/client";
import { useSystemName } from "@/branding";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button, ButtonBusyContent } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@/components/ui/input-group";
import { Label } from "@/components/ui/label";
import { toast } from "@/components/ui/toast";
import { useAuth } from "@/context/auth";
import { validatePassword } from "@/lib/format";
import { hasMinimumPasswordLength, MIN_ADMIN_PASSWORD_CHARACTERS } from "../../../src/shared/admin-password.ts";
import { safeNextPath } from "@/lib/scope";
import { ThemeControl } from "@/theme";

// Fine lines inspired by the engraving on banknotes. Keep the paths static
// so typing in the form never regenerates the background.
const engraving = (
  <svg
    aria-hidden="true"
    focusable="false"
    viewBox="0 0 1600 900"
    preserveAspectRatio="none"
    className="pointer-events-none absolute inset-0 size-full"
    fill="none"
    stroke="currentColor"
  >
    {Array.from({ length: 37 }, (_, i) => (
      <path
        key={i}
        vectorEffect="non-scaling-stroke"
        d={`M-10 ${370 + i * 13} C 300 ${280 + i * 18}, 425 ${799 + i * 2}, 800 450
            S 1300 ${620 - i * 18}, 1610 ${530 - i * 13}`}
      />
    ))}
  </svg>
);

function AuthPanel({ title, children }: { title: string; children: React.ReactNode }) {
  const systemName = useSystemName();

  return (
    <Card className="admin-panel-enter w-full max-w-[26rem] gap-6 rounded-2xl [--card-spacing:--spacing(5)] sm:[--card-spacing:--spacing(8)]">
      <CardHeader className="items-center gap-x-3 gap-y-0">
        <CardTitle className="min-w-0 text-lg font-semibold tracking-tight wrap-anywhere">
          {systemName}
        </CardTitle>
        <CardAction className="self-center">
          <ThemeControl iconOnly />
        </CardAction>
      </CardHeader>
      <CardContent className="flex flex-col gap-5">
        <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
        {children}
      </CardContent>
    </Card>
  );
}

const emptyCredentials = { token: "", password: "", confirm: "" };
type Secret = keyof typeof emptyCredentials;
type AuthErrors = Partial<Record<Secret, string>> & {
  form?: string;
  invalidateAll?: boolean;
  alreadyInitialized?: boolean;
};

function authError(error: unknown, setup: boolean): AuthErrors {
  const code = error instanceof ApiError ? error.code : undefined;
  const fallback = setup ? "初始化失败，请重试。" : "登录失败，请检查密码后重试。";
  const retry = error instanceof ApiError && code === "auth_rate_limited" ? error.retryAfter : null;
  const message = retry && retry > 0
    ? `尝试过于频繁，请在 ${retry} 秒后重试。`
    : error instanceof Error ? error.message : fallback;

  if (!setup) {
    return code === "auth_rate_limited" || code === "admin_ip_not_allowed"
      ? { form: message }
      : { password: message };
  }
  switch (code) {
    case "setup_token_invalid":
    case "setup_token_required":
      return { token: message };
    case "invalid_password":
    case "weak_password":
      return { password: message };
    case "identity_already_initialized":
      return { form: message, alreadyInitialized: true };
    default:
      return { form: message, invalidateAll: true };
  }
}

// Theme transitions must never snapshot credentials on this surface.
export function AuthPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const {
    initialized,
    setupTokenRequired,
    demoReadOnly,
    expiredNotice,
    clearExpiredNotice,
    markInitialized,
    login,
    setup,
  } = useAuth();

  const isSetup = !initialized;
  const [values, setValues] = useState(emptyCredentials);
  const { token, password, confirm } = values;
  const [visible, setVisible] = useState<Partial<Record<Secret, boolean>>>({});
  const [rememberMe, setRememberMe] = useState(false);
  const [capsLock, setCapsLock] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errors, setErrors] = useState<AuthErrors>({});
  const [justInitialized, setJustInitialized] = useState(false);

  // Sync /login <-> /setup URL cleanly without disturbing non-auth deep links (e.g. /orders).
  useEffect(() => {
    if (isSetup && location.pathname === "/login") {
      void navigate("/setup", { replace: true });
    } else if (!isSetup && location.pathname === "/setup") {
      void navigate("/login", { replace: true });
    }
  }, [isSetup, location.pathname, navigate]);

  const trackCaps = (e: React.KeyboardEvent) => {
    if (typeof e.getModifierState === "function") {
      setCapsLock(e.getModifierState("CapsLock"));
    }
  };
  const clearCaps = () => setCapsLock(false);

  const pwLengthOk = isSetup && hasMinimumPasswordLength(password);
  const pwMatchOk = pwLengthOk && password === confirm;

  function change(name: Secret, value: string) {
    setValues((prev) => ({ ...prev, [name]: value }));
    if (!errors[name] && !errors.form && !(name === "password" && errors.confirm)) return;
    const next: AuthErrors = { token: errors.token, password: errors.password, confirm: errors.confirm };
    delete next[name];
    if (name === "password") delete next.confirm;
    setErrors(next);
  }

  function goToLogin(keepPassword: boolean) {
    markInitialized();
    setValues(keepPassword ? { ...emptyCredentials, password } : emptyCredentials);
    setVisible({});
    setCapsLock(false);
    setErrors({});
    void navigate("/login", { replace: true });
  }

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (submitting) return;
    clearExpiredNotice();
    const issues: AuthErrors = {};
    if (isSetup) {
      if (setupTokenRequired && !token.trim()) {
        issues.token = "请输入部署环境提供的一次性初始化口令。";
      }
      const problem = validatePassword(password);
      if (problem) issues.password = problem;
      else if (password !== confirm) issues.confirm = "两次输入的密码不一致。";
    } else if (!password) {
      issues.password = "请输入管理员密码。";
    }
    setErrors(issues);
    if (issues.token || issues.password || issues.confirm) return;

    setSubmitting(true);
    try {
      if (!isSetup) {
        const next = new URLSearchParams(location.search).get("next");
        const nextTarget = safeNextPath(next ?? location.pathname + location.search);
        const { previewReset } = await login(password, rememberMe);
        // Commit the destination before the signed-in /login route can redirect to home.
        void navigate(previewReset ? "/" : nextTarget, { replace: true, flushSync: true });
        return;
      }

      await setup(password, token);
      try {
        await login(password, false);
      } catch {
        // Initialization succeeded even if the separate login request failed.
        setJustInitialized(true);
        goToLogin(false);
        return;
      }
      markInitialized();
      toast.add({ title: "管理员已创建并自动登录", type: "success" });
      void navigate("/", { replace: true });
    } catch (err) {
      setErrors(authError(err, isSetup));
    } finally {
      setSubmitting(false);
    }
  };

  const fields = {
    token: {
      id: "auth-setup-token",
      subject: "初始化口令",
      placeholder: "从服务端启动日志获取",
      autoComplete: "off",
      autoFocus: true,
    },
    password: {
      id: "auth-password",
      subject: "密码",
      placeholder: isSetup ? "输入新密码" : "输入密码",
      autoComplete: isSetup ? "new-password" : "current-password",
      autoFocus: !(isSetup && setupTokenRequired),
    },
    confirm: {
      id: "auth-confirm-password",
      subject: "确认密码",
      placeholder: "再次输入密码",
      autoComplete: "new-password",
      autoFocus: false,
    },
  };

  function secretField(name: Secret, status?: React.ReactNode, hint?: React.ReactNode) {
    const { id, subject, ...input } = fields[name];
    const label = name !== "password" ? subject : isSetup ? "设置密码" : "管理员密码";
    const shown = visible[name] ?? false;
    const error = errors[name];
    const invalid = Boolean(error) || errors.invalidateAll || undefined;
    const errorId = `auth-${name}-error`;

    return (
      <Field data-invalid={invalid}>
        {status ? (
          <div className="flex items-center justify-between gap-2">
            <FieldLabel htmlFor={id}>{label}</FieldLabel>
            {status}
          </div>
        ) : (
          <FieldLabel htmlFor={id}>{label}</FieldLabel>
        )}
        <InputGroup className="h-10 md:h-10">
          <InputGroupInput
            {...input}
            id={id}
            aria-describedby={error ? errorId : undefined}
            aria-invalid={invalid}
            type={shown ? "text" : "password"}
            value={values[name]}
            onKeyDown={trackCaps}
            onKeyUp={trackCaps}
            onBlur={clearCaps}
            onChange={(event) => change(name, event.target.value)}
            disabled={submitting}
            className="h-full px-3 md:h-full"
          />
          <InputGroupAddon align="inline-end">
            <InputGroupButton
              size="icon-sm"
              aria-label={`${shown ? "隐藏" : "显示"}${subject}`}
              aria-pressed={shown}
              disabled={submitting}
              onClick={() => setVisible((prev) => ({ ...prev, [name]: !prev[name] }))}
            >
              {shown ? <EyeOffIcon aria-hidden="true" /> : <EyeIcon aria-hidden="true" />}
            </InputGroupButton>
          </InputGroupAddon>
        </InputGroup>
        {error && <FieldError id={errorId} className="admin-fade-enter">{error}</FieldError>}
        {hint}
      </Field>
    );
  }

  return (
    <main
      data-admin-auth=""
      className="relative isolate flex min-h-svh items-center justify-center overflow-clip px-4 py-8 sm:px-8"
    >
      {engraving}
      <AuthPanel title={isSetup ? "初始化管理员" : "登录控制台"}>
        {expiredNotice && !isSetup && (
          <Alert>
            <LockKeyholeIcon aria-hidden="true" />
            <AlertDescription>{expiredNotice}</AlertDescription>
          </Alert>
        )}

        {justInitialized && !isSetup && (
          <Alert>
            <CheckCircle2Icon aria-hidden="true" />
            <AlertDescription>初始化完成，请使用刚才设置的密码登录。</AlertDescription>
          </Alert>
        )}

        {demoReadOnly && !isSetup && (
          <Alert>
            <ShieldCheckIcon aria-hidden="true" />
            <AlertDescription>
              只读演示，可查看数据，不能修改。
            </AlertDescription>
          </Alert>
        )}

        <form onSubmit={(e) => void handleSubmit(e)} noValidate>
          <FieldGroup className="gap-4">
            {isSetup && setupTokenRequired && secretField("token")}

            {secretField(
              "password",
              <span
                role="status"
                aria-live="polite"
                className={cn(
                  "inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium text-warning-foreground transition-opacity",
                  capsLock ? "bg-warning/30 opacity-100" : "pointer-events-none opacity-0",
                )}
              >
                {capsLock && (
                  <>
                    <AlertCircleIcon className="size-3" aria-hidden="true" />
                    大写锁定
                  </>
                )}
              </span>,
              isSetup && (
                <FieldDescription className={pwLengthOk ? "text-success-foreground" : undefined}>
                  至少 {MIN_ADMIN_PASSWORD_CHARACTERS} 个字符，建议使用 12 位以上随机密码。
                </FieldDescription>
              ),
            )}

            {isSetup && secretField(
              "confirm",
              <span role="status" className="inline-flex items-center gap-1 text-xs text-success-foreground">
                {pwMatchOk && (
                  <>
                    <CheckIcon className="size-3" aria-hidden="true" />
                    两次输入一致
                  </>
                )}
                </span>,
            )}

            {!isSetup && (
              <Field>
                <div className="flex items-center gap-2">
                  <Checkbox
                    id="auth-remember"
                    checked={rememberMe}
                    onCheckedChange={(checked) => setRememberMe(Boolean(checked))}
                    disabled={submitting}
                  />
                  <Label htmlFor="auth-remember" className="cursor-pointer font-normal">
                    保持登录，最长 30 天
                  </Label>
                </div>
              </Field>
            )}

            <Field className="pt-1">
              <Button type="submit" size="lg" className="h-10 w-full" disabled={submitting}>
                <ButtonBusyContent pending={submitting}>
                  {isSetup ? "完成初始化并进入" : "登录"}
                </ButtonBusyContent>
              </Button>
            </Field>

            {errors.form && (
              <div className="flex flex-col items-start gap-2">
                <FieldError role="alert" className="admin-fade-enter">{errors.form}</FieldError>
                {errors.alreadyInitialized && isSetup && (
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    onClick={() => goToLogin(true)}
                  >
                    前往登录
                  </Button>
                )}
              </div>
            )}
          </FieldGroup>
        </form>
      </AuthPanel>
    </main>
  );
}
