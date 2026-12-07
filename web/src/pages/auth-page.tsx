import { useEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router";
import {
  AlertCircleIcon,
  ArrowRightIcon,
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
import { AuthSilkMatrix } from "@/components/auth-silk-matrix";
import { BrandMark } from "@/components/brand-mark";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@/components/ui/input-group";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { toast } from "@/components/ui/toast";
import { useAuth } from "@/context/auth";
import { MIN_ADMIN_PASSWORD_CHARACTERS, validatePassword } from "@/lib/format";
import { safeNextPath } from "@/lib/scope";
import { ThemeControl } from "@/theme";

/**
 * Full-bleed interactive generative AuthSilkMatrix canvas paired with a quiet,
 * borderless authentication surface (zero fake demo-data cards).
 * Tagged `data-admin-auth` so theme view transitions never snapshot credentials.
 */
export function AuthPage() {
  const systemName = useSystemName();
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

  const stageRef = useRef<HTMLDivElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const cardRef = useRef<HTMLDivElement | null>(null);

  const isSetup = !initialized;
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [setupToken, setSetupToken] = useState("");
  const [rememberMe, setRememberMe] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [showSetupToken, setShowSetupToken] = useState(false);
  const [capsLock, setCapsLock] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [errorField, setErrorField] = useState<"token" | "password" | "confirm" | "all" | null>(
    null,
  );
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
    clearExpiredNotice();

    if (isSetup) {
      const pwErr = validatePassword(password);
      if (pwErr) {
        setError(pwErr);
        setErrorField("password");
        return;
      }
      if (password !== confirmPassword) {
        setError("两次输入的密码不一致。");
        setErrorField("confirm");
        return;
      }
      if (setupTokenRequired && !setupToken.trim()) {
        setError("请输入部署环境提供的一次性初始化口令。");
        setErrorField("token");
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
          toast.add({ title: "管理员已创建，请使用新密码登录", type: "success" });
          void navigate("/login", { replace: true });
        }
      } catch (err) {
        setError(formatAuthError(err, "初始化失败，请重试。"));
        if (err instanceof ApiError) {
          if (err.code === "setup_token_invalid" || err.code === "setup_token_required") {
            setErrorField("token");
          } else if (err.code === "identity_already_initialized") {
            setAlreadyInitialized(true);
            setErrorField(null);
          } else if (err.code === "invalid_password" || err.code === "weak_password") {
            setErrorField("password");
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
    <div ref={stageRef} data-admin-auth="" className="auth-stage">
      <AuthSilkMatrix stageRef={stageRef} panelRef={panelRef} cardRef={cardRef} />

      {/* Left generative art space (desktop): pure silk dot-matrix + opaque quiet brand islands */}
      <div className="auth-art-space" aria-hidden="true">
        <div className="inline-flex w-fit items-center gap-2.5 rounded-lg bg-background px-3 py-1.5">
          <BrandMark size="sm" />
          <span className="text-sm font-semibold tracking-tight text-foreground">{systemName}</span>
        </div>
        <div className="w-fit rounded-lg bg-background px-3 py-1.5 text-xs text-muted-foreground">
          自托管支付宝收款与对账控制台
        </div>
      </div>

      {/* Right clean auth column with feathered quiet-zone cutout */}
      <div ref={panelRef} className="auth-panel">
        <div className="auth-topbar">
          <div className="auth-mobile-brand flex min-w-0 items-center gap-2 rounded-lg bg-background px-2 py-1 lg:hidden">
            <BrandMark size="sm" />
            <span className="truncate text-sm font-semibold tracking-tight text-foreground">
              {systemName}
            </span>
          </div>
          <div className="auth-theme-control">
            <ThemeControl />
          </div>
        </div>

        <main className="auth-body">
          <div ref={cardRef} className="auth-card">
            <div className="flex flex-col gap-1.5">
              <h1 className="text-2xl font-semibold tracking-[-0.03em] text-foreground">
                {isSetup ? "初始化管理员" : "登录控制台"}
              </h1>
              <p className="text-sm text-muted-foreground">
                {isSetup
                  ? "设置实例管理员密码以开始配置收款与业务网站。"
                  : `输入密码以进入 ${systemName} 管理后台。`}
              </p>
            </div>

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
                  当前为只读演示实例，可浏览全部数据，写操作已锁定。
                </AlertDescription>
              </Alert>
            )}

            <form
              onSubmit={(e) => void handleSubmit(e)}
              className="flex flex-col gap-5"
              noValidate
            >
              <FieldGroup>
                {isSetup && setupTokenRequired && (
                  <Field
                    data-invalid={errorField === "token" || errorField === "all" || undefined}
                  >
                    <FieldLabel htmlFor="auth-setup-token">初始化口令</FieldLabel>
                    <InputGroup className="h-10 md:h-9">
                      <InputGroupInput
                        id="auth-setup-token"
                        type={showSetupToken ? "text" : "password"}
                        autoComplete="off"
                        autoFocus
                        value={setupToken}
                        onKeyDown={trackCaps}
                        onKeyUp={trackCaps}
                        onBlur={clearCaps}
                        onChange={(e) => {
                          setSetupToken(e.target.value);
                          if (error) {
                            setError(null);
                            setErrorField(null);
                            setAlreadyInitialized(false);
                          }
                        }}
                        aria-invalid={errorField === "token" || errorField === "all" || undefined}
                        placeholder="从服务端启动日志获取"
                        disabled={submitting}
                      />
                      <InputGroupAddon align="inline-end">
                        <InputGroupButton
                          size="icon-xs"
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
                  </Field>
                )}

                <Field
                  data-invalid={errorField === "password" || errorField === "all" || undefined}
                >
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
                  <InputGroup className="h-10 md:h-9">
                    <InputGroupInput
                      id="auth-password"
                      type={showPassword ? "text" : "password"}
                      autoComplete={isSetup ? "new-password" : "current-password"}
                      autoFocus={!(isSetup && setupTokenRequired)}
                      value={password}
                      onKeyDown={trackCaps}
                      onKeyUp={trackCaps}
                      onBlur={clearCaps}
                      onChange={(e) => {
                        setPassword(e.target.value);
                        if (error) {
                          setError(null);
                          setErrorField(null);
                          setAlreadyInitialized(false);
                        }
                      }}
                      aria-invalid={errorField === "password" || errorField === "all" || undefined}
                      placeholder={
                        isSetup
                          ? `至少 ${MIN_ADMIN_PASSWORD_CHARACTERS} 个字符`
                          : "输入管理员密码"
                      }
                      disabled={submitting}
                    />
                    <InputGroupAddon align="inline-end">
                      <InputGroupButton
                        size="icon-xs"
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
                  {isSetup && (
                    <FieldDescription>
                      建议使用 12 位以上随机密码并妥善保存。
                    </FieldDescription>
                  )}
                </Field>

                {isSetup && (
                  <Field
                    data-invalid={errorField === "confirm" || errorField === "all" || undefined}
                  >
                    <FieldLabel htmlFor="auth-confirm-password">确认密码</FieldLabel>
                    <Input
                      id="auth-confirm-password"
                      type={showPassword ? "text" : "password"}
                      autoComplete="new-password"
                      value={confirmPassword}
                      onKeyDown={trackCaps}
                      onKeyUp={trackCaps}
                      onBlur={clearCaps}
                      onChange={(e) => {
                        setConfirmPassword(e.target.value);
                        if (error) {
                          setError(null);
                          setErrorField(null);
                          setAlreadyInitialized(false);
                        }
                      }}
                      aria-invalid={errorField === "confirm" || errorField === "all" || undefined}
                      placeholder="再次输入密码"
                      className="h-10 md:h-9"
                      disabled={submitting}
                    />
                    {(password.length > 0 || confirmPassword.length > 0) && (
                      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 pt-1 text-xs">
                        <span
                          className={cn(
                            "inline-flex items-center gap-1",
                            pwLengthOk ? "text-success-foreground" : "text-muted-foreground",
                          )}
                        >
                          {pwLengthOk ? (
                            <CheckIcon className="size-3" aria-hidden="true" />
                          ) : (
                            <CircleDashedIcon className="size-3" aria-hidden="true" />
                          )}
                          至少 {MIN_ADMIN_PASSWORD_CHARACTERS} 位字符
                        </span>
                        <span
                          className={cn(
                            "inline-flex items-center gap-1",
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
                    )}
                  </Field>
                )}

                {!isSetup && (
                  <div className="flex items-center gap-2 pt-0.5">
                    <Checkbox
                      id="auth-remember"
                      checked={rememberMe}
                      onCheckedChange={(checked) => setRememberMe(Boolean(checked))}
                      disabled={submitting}
                    />
                    <Label
                      htmlFor="auth-remember"
                      className="cursor-pointer text-[13px] font-normal text-muted-foreground"
                    >
                      在此设备上保持登录
                    </Label>
                  </div>
                )}

                {error && (
                  <div className="flex flex-col items-start gap-2">
                    <FieldError role="alert">{error}</FieldError>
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

              <Button type="submit" size="lg" className="w-full font-medium" disabled={submitting}>
                {submitting && <Spinner data-icon="inline-start" aria-hidden="true" />}
                {isSetup ? "完成初始化并进入" : "登录"}
                {!submitting && <ArrowRightIcon data-icon="inline-end" aria-hidden="true" />}
              </Button>
            </form>
          </div>
        </main>

        <footer className="auth-footer">
          <span className="rounded-lg bg-background px-3 py-1.5 text-xs text-muted-foreground">
            本地加密会话
          </span>
        </footer>
      </div>
    </div>
  );
}
