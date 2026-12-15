import { useEffect, useState } from "react";
import { useLocation, useNavigate } from "react-router";
import {
  AlertCircleIcon,
  CheckCircle2Icon,
  CheckIcon,
  CircleDashedIcon,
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
import { MIN_ADMIN_PASSWORD_CHARACTERS, validatePassword } from "@/lib/format";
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
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [setupToken, setSetupToken] = useState("");
  const [rememberMe, setRememberMe] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [showSetupToken, setShowSetupToken] = useState(false);
  const [capsLock, setCapsLock] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [errorField, setErrorField] = useState<"token" | "password" | "confirm" | "all" | null>(
    null,
  );
  const [setupErrors, setSetupErrors] = useState<{
    token?: string;
    password?: string;
    confirm?: string;
  }>({});
  const [justInitialized, setJustInitialized] = useState(false);
  const [alreadyInitialized, setAlreadyInitialized] = useState(false);

  // Sync /login <-> /setup URL cleanly without disturbing non-auth deep links (e.g. /orders).
  useEffect(() => {
    if (isSetup && location.pathname === "/login") {
      void navigate("/setup", { replace: true });
    } else if (!isSetup && location.pathname === "/setup") {
      void navigate("/login", { replace: true });
    }
  }, [isSetup, location.pathname, navigate]);

  const search = new URLSearchParams(location.search);
  const nextTarget = safeNextPath(
    search.get("next") ??
      (location.pathname !== "/login" && location.pathname !== "/setup"
        ? `${location.pathname}${location.search}`
        : "/"),
  );

  const trackCaps = (e: React.KeyboardEvent) => {
    if (typeof e.getModifierState === "function") {
      setCapsLock(e.getModifierState("CapsLock"));
    }
  };
  const clearCaps = () => setCapsLock(false);

  const formatAuthError = (err: unknown, fallback: string): string => {
    if (err instanceof ApiError) {
      if (err.code === "auth_rate_limited" && err.retryAfter && err.retryAfter > 0) {
        return `尝试过于频繁，请在 ${err.retryAfter} 秒后重试。`;
      }
      return err.message;
    }
    return err instanceof Error ? err.message : fallback;
  };

  const pwLengthOk = Array.from(password).length >= MIN_ADMIN_PASSWORD_CHARACTERS;
  const pwMatchOk = password.length > 0 && password === confirmPassword;

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    setError(null);
    setErrorField(null);
    setSetupErrors({});
    clearExpiredNotice();

    if (isSetup) {
      const nextSetupErrors: { token?: string; password?: string; confirm?: string } = {};
      if (setupTokenRequired && !setupToken.trim()) {
        nextSetupErrors.token = "请输入部署环境提供的一次性初始化口令。";
      }
      const pwErr = validatePassword(password);
      if (pwErr) {
        nextSetupErrors.password = pwErr;
      } else if (password !== confirmPassword) {
        nextSetupErrors.confirm = "两次输入的密码不一致。";
      }
      if (nextSetupErrors.token || nextSetupErrors.password || nextSetupErrors.confirm) {
        setSetupErrors(nextSetupErrors);
        if (nextSetupErrors.token && !nextSetupErrors.password && !nextSetupErrors.confirm) {
          setErrorField("token");
        } else if (nextSetupErrors.password && !nextSetupErrors.token && !nextSetupErrors.confirm) {
          setErrorField("password");
        } else if (nextSetupErrors.confirm && !nextSetupErrors.token) {
          setErrorField("confirm");
        }
        return;
      }
      setSubmitting(true);
      try {
        await setup(password, setupToken, { markInitialized: false });
        try {
          await login(password, false);
          markInitialized();
          toast.add({ title: "管理员已创建并自动登录", type: "success" });
          void navigate("/", { replace: true });
        } catch {
          markInitialized();
          setJustInitialized(true);
          setPassword("");
          setConfirmPassword("");
          setSetupToken("");
          void navigate("/login", { replace: true });
        }
      } catch (err) {
        const msg = formatAuthError(err, "初始化失败，请重试。");
        setError(msg);
        if (err instanceof ApiError) {
          if (err.code === "setup_token_invalid" || err.code === "setup_token_required") {
            setErrorField("token");
            setSetupErrors({ token: msg });
          } else if (err.code === "identity_already_initialized") {
            setAlreadyInitialized(true);
            setErrorField(null);
          } else if (err.code === "invalid_password" || err.code === "weak_password") {
            setErrorField("password");
            setSetupErrors({ password: msg });
          } else {
            setErrorField("all");
          }
        } else {
          setErrorField("all");
        }
      } finally {
        setSubmitting(false);
      }
      return;
    }

    if (!password) {
      setError("请输入管理员密码。");
      setErrorField("password");
      return;
    }
    setSubmitting(true);
    try {
      const { previewReset } = await login(password, rememberMe);
      void navigate(previewReset ? "/" : nextTarget, { replace: true });
    } catch (err) {
      setError(formatAuthError(err, "登录失败，请检查密码后重试。"));
      setErrorField(
        err instanceof ApiError &&
          (err.code === "auth_rate_limited" || err.code === "admin_ip_not_allowed")
          ? null
          : "password",
      );
    } finally {
      setSubmitting(false);
    }
  };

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
            {isSetup && setupTokenRequired && (
              <Field data-invalid={Boolean(setupErrors.token) || errorField === "token" || errorField === "all" || undefined}>
                <FieldLabel htmlFor="auth-setup-token">初始化口令</FieldLabel>
                <InputGroup className="h-10 md:h-10">
                  <InputGroupInput
                    id="auth-setup-token"
                    aria-describedby={setupErrors.token ? "auth-token-error" : undefined}
                    type={showSetupToken ? "text" : "password"}
                    autoComplete="off"
                    autoFocus
                    value={setupToken}
                    onKeyDown={trackCaps}
                    onKeyUp={trackCaps}
                    onBlur={clearCaps}
                    onChange={(e) => {
                      setSetupToken(e.target.value);
                      if (setupErrors.token) {
                        setSetupErrors((prev) => ({ ...prev, token: undefined }));
                      }
                      if (error) {
                        setError(null);
                        setErrorField(null);
                        setAlreadyInitialized(false);
                      }
                    }}
                    aria-invalid={Boolean(setupErrors.token) || errorField === "token" || errorField === "all" || undefined}
                    placeholder="从服务端启动日志获取"
                    disabled={submitting}
                    className="h-full px-3 md:h-full"
                  />
                  <InputGroupAddon align="inline-end">
                    <InputGroupButton
                      size="icon-sm"
                      aria-label={showSetupToken ? "隐藏初始化口令" : "显示初始化口令"}
                      aria-pressed={showSetupToken}
                      disabled={submitting}
                      onClick={() => setShowSetupToken((v) => !v)}
                    >
                      {showSetupToken ? (
                        <EyeOffIcon aria-hidden="true" />
                      ) : (
                        <EyeIcon aria-hidden="true" />
                      )}
                    </InputGroupButton>
                  </InputGroupAddon>
                </InputGroup>
                {setupErrors.token && (
                  <FieldError id="auth-token-error" className="admin-fade-enter">{setupErrors.token}</FieldError>
                )}
              </Field>
            )}

            <Field data-invalid={Boolean(setupErrors.password) || errorField === "password" || errorField === "all" || undefined}>
              <div className="flex items-center justify-between gap-2">
                <FieldLabel htmlFor="auth-password">
                  {isSetup ? "设置密码" : "管理员密码"}
                </FieldLabel>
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
                </span>
              </div>
              <InputGroup className="h-10 md:h-10">
                <InputGroupInput
                  id="auth-password"
                  aria-describedby={setupErrors.password || errorField === "password" ? "auth-password-error" : undefined}
                  type={showPassword ? "text" : "password"}
                  autoComplete={isSetup ? "new-password" : "current-password"}
                  autoFocus={!(isSetup && setupTokenRequired)}
                  value={password}
                  onKeyDown={trackCaps}
                  onKeyUp={trackCaps}
                  onBlur={clearCaps}
                  onChange={(e) => {
                    setPassword(e.target.value);
                    if (setupErrors.password || setupErrors.confirm) {
                      setSetupErrors((prev) => ({ ...prev, password: undefined, confirm: undefined }));
                    }
                    if (error) {
                      setError(null);
                      setErrorField(null);
                      setAlreadyInitialized(false);
                    }
                  }}
                  aria-invalid={Boolean(setupErrors.password) || errorField === "password" || errorField === "all" || undefined}
                  placeholder={isSetup ? "输入新密码" : "输入密码"}
                  disabled={submitting}
                  className="h-full px-3 md:h-full"
                />
                <InputGroupAddon align="inline-end">
                  <InputGroupButton
                    size="icon-sm"
                    aria-label={showPassword ? "隐藏密码" : "显示密码"}
                    aria-pressed={showPassword}
                    disabled={submitting}
                    onClick={() => setShowPassword((v) => !v)}
                  >
                    {showPassword ? (
                      <EyeOffIcon aria-hidden="true" />
                    ) : (
                      <EyeIcon aria-hidden="true" />
                    )}
                  </InputGroupButton>
                </InputGroupAddon>
              </InputGroup>
              {(setupErrors.password || (error && errorField === "password")) && (
                <FieldError id="auth-password-error" className="admin-fade-enter">
                  {setupErrors.password ?? error}
                </FieldError>
              )}
              {isSetup && (
                <FieldDescription className={pwLengthOk ? "text-success-foreground" : undefined}>
                  至少 {MIN_ADMIN_PASSWORD_CHARACTERS} 个字符，建议使用 12 位以上随机密码。
                </FieldDescription>
              )}
            </Field>

            {isSetup && (
              <Field data-invalid={Boolean(setupErrors.confirm) || errorField === "confirm" || errorField === "all" || undefined}>
                <FieldLabel htmlFor="auth-confirm-password">确认密码</FieldLabel>
                <InputGroup className="h-10 md:h-10">
                  <InputGroupInput
                    id="auth-confirm-password"
                    aria-describedby={setupErrors.confirm ? "auth-confirm-error" : undefined}
                    type={showConfirmPassword ? "text" : "password"}
                    autoComplete="new-password"
                    value={confirmPassword}
                    onKeyDown={trackCaps}
                    onKeyUp={trackCaps}
                    onBlur={clearCaps}
                    onChange={(e) => {
                      setConfirmPassword(e.target.value);
                      if (setupErrors.confirm) {
                        setSetupErrors((prev) => ({ ...prev, confirm: undefined }));
                      }
                      if (error) {
                        setError(null);
                        setErrorField(null);
                        setAlreadyInitialized(false);
                      }
                    }}
                    aria-invalid={Boolean(setupErrors.confirm) || errorField === "confirm" || errorField === "all" || undefined}
                    placeholder="再次输入密码"
                    disabled={submitting}
                    className="h-full px-3 md:h-full"
                  />
                  <InputGroupAddon align="inline-end">
                    <InputGroupButton
                      size="icon-sm"
                      aria-label={showConfirmPassword ? "隐藏确认密码" : "显示确认密码"}
                      aria-pressed={showConfirmPassword}
                      disabled={submitting}
                      onClick={() => setShowConfirmPassword((v) => !v)}
                    >
                      {showConfirmPassword ? (
                        <EyeOffIcon aria-hidden="true" />
                      ) : (
                        <EyeIcon aria-hidden="true" />
                      )}
                    </InputGroupButton>
                  </InputGroupAddon>
                </InputGroup>
                {setupErrors.confirm && (
                  <FieldError id="auth-confirm-error" className="admin-fade-enter">{setupErrors.confirm}</FieldError>
                )}
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 pt-1 text-xs">
                  <span
                    className={cn(
                      "inline-flex items-center gap-1 transition-colors duration-(--motion-fast)",
                      pwMatchOk ? "text-success-foreground" : "text-muted-foreground",
                    )}
                  >
                    {pwMatchOk ? (
                      <CheckIcon className="size-3" aria-hidden="true" />
                    ) : (
                      <CircleDashedIcon className="size-3" aria-hidden="true" />
                    )}
                    两次输入一致
                  </span>
                </div>
              </Field>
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

            {error && errorField !== "password" && errorField !== "token" && errorField !== "confirm" && (
              <div className="flex flex-col items-start gap-2">
                <FieldError role="alert" className="admin-fade-enter">{error}</FieldError>
                {alreadyInitialized && isSetup && (
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    onClick={() => {
                      markInitialized();
                      setError(null);
                      setAlreadyInitialized(false);
                      void navigate("/login", { replace: true });
                    }}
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
