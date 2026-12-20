import React, { useState } from "react";
import { apiPost } from "@/lib/api";
import { useApp } from "@/lib/app-context";
import { kuroSse } from "@/lib/sse";
import {
  Alert,
  AlertDescription,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Input,
  Label,
  Separator,
} from "@/components/ui";
import { LockKeyIcon, MoonIcon, ShieldCheckIcon, SunIcon, UserIcon } from "@phosphor-icons/react";

export function AuthView() {
  const { auth, refreshAuth, refreshBootstrap, refreshOverview, refreshNotifications, theme, toggleTheme } =
    useApp();
  const isSetup = Boolean(auth?.setupRequired);

  const [username, setUsername] = useState(isSetup ? "admin" : "");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>(() => {
    const params = new URLSearchParams(window.location.search);
    return params.get("auth_error") || params.get("error") || "";
  });

  const nextParam = new URLSearchParams(window.location.search).get("next") || "";

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    const u = username.trim();
    if (u.length < 2) {
      setError("用户名至少需要 2 个字符");
      return;
    }
    if (password.length < (isSetup ? 8 : 1)) {
      setError(isSetup ? "初始管理员密码至少 8 位" : "请输入密码");
      return;
    }
    if (isSetup && password !== confirmPassword) {
      setError("两次输入的密码不一致");
      return;
    }

    setBusy(true);
    try {
      if (isSetup) {
        await apiPost("/api/auth/setup", { username: u, password });
      } else {
        const res = await apiPost<{ ok: boolean; next?: string }>("/api/auth/login", {
          username: u,
          password,
          next: nextParam || undefined,
        });
        if (res?.next && /^https?:\/\//i.test(res.next)) {
          window.location.href = res.next;
          return;
        }
      }
      const nextAuth = await refreshAuth();
      if (nextAuth?.authenticated) {
        await Promise.all([refreshBootstrap(), refreshOverview(), refreshNotifications()]);
        kuroSse.start();
      }
    } catch (err: any) {
      setError(err?.message || (isSetup ? "初始化失败" : "登录失败，请检查账号或密码"));
    } finally {
      setBusy(false);
    }
  }

  const oidcUrl = auth?.oidc?.enabled
    ? `${auth.oidc.loginUrl || "/auth/oidc/login"}${nextParam ? `?next=${encodeURIComponent(nextParam)}` : ""}`
    : "";

  return (
    <div className="relative flex min-h-svh flex-col items-center justify-center bg-background px-4 py-10">
      <div className="fixed top-4 right-4">
        <Button
          variant="outline"
          size="icon-sm"
          onClick={toggleTheme}
          aria-label="切换明暗主题"
        >
          {theme === "dark" ? <SunIcon size={16} /> : <MoonIcon size={16} />}
        </Button>
      </div>

      <div className="w-full max-w-sm space-y-6">
        <div className="flex flex-col items-center gap-3 text-center">
          <div className="flex size-12 items-center justify-center rounded-2xl border border-border bg-card shadow-sm">
            <img src="/icon-128.png" alt="Kuro Hub" className="size-8 rounded-lg" />
          </div>
          <div>
            <h1 className="text-xl font-semibold tracking-tight text-foreground">
              {auth?.app?.name || "Kuro Hub"}
            </h1>
            <p className="mt-1 text-sm text-muted-foreground">
              {isSetup ? "首次启动 · 创建管理员账户" : "个人 AI 协同与家庭基础设施中枢"}
            </p>
          </div>
        </div>

        <Card className="w-full">
          <CardHeader>
            <CardTitle>{isSetup ? "初始化管理员" : "登录工作台"}</CardTitle>
            <CardDescription>
              {isSetup
                ? "设置本地管理员凭据，后续可在系统设置中开启 OIDC 单点登录。"
                : "请输入你的管理员账号密码继续访问。"}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {error && (
              <Alert variant="destructive">
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            )}

            <form onSubmit={handleSubmit} className="space-y-4">
              <div className="space-y-1.5">
                <Label htmlFor="auth-username">用户名</Label>
                <div className="relative">
                  <UserIcon
                    size={16}
                    className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-muted-foreground"
                  />
                  <Input
                    id="auth-username"
                    value={username}
                    onChange={(e: React.ChangeEvent<HTMLInputElement>) => setUsername(e.target.value)}
                    placeholder="admin"
                    autoComplete="username"
                    autoFocus
                    className="pl-9"
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="auth-password">密码</Label>
                <div className="relative">
                  <LockKeyIcon
                    size={16}
                    className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-muted-foreground"
                  />
                  <Input
                    id="auth-password"
                    type="password"
                    value={password}
                    onChange={(e: React.ChangeEvent<HTMLInputElement>) => setPassword(e.target.value)}
                    placeholder={isSetup ? "至少 8 位字符" : "输入密码"}
                    autoComplete={isSetup ? "new-password" : "current-password"}
                    className="pl-9"
                  />
                </div>
              </div>

              {isSetup && (
                <div className="space-y-1.5">
                  <Label htmlFor="auth-password-confirm">确认密码</Label>
                  <Input
                    id="auth-password-confirm"
                    type="password"
                    value={confirmPassword}
                    onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                      setConfirmPassword(e.target.value)
                    }
                    placeholder="再次输入密码"
                    autoComplete="new-password"
                  />
                </div>
              )}

              <Button type="submit" busy={busy} className="w-full">
                {isSetup ? "创建管理员并进入" : "登录"}
              </Button>
            </form>

            {!isSetup && auth?.oidc?.enabled && (
              <>
                <div className="relative flex items-center gap-3 py-1">
                  <Separator className="flex-1" />
                  <span className="text-xs text-muted-foreground">或使用单点登录</span>
                  <Separator className="flex-1" />
                </div>
                <Button
                  variant="outline"
                  className="w-full"
                  onClick={() => {
                    window.location.href = oidcUrl;
                  }}
                >
                  <ShieldCheckIcon size={16} />
                  使用 {auth.oidc.providerName || "OIDC"} 登录
                </Button>
              </>
            )}
          </CardContent>
        </Card>

        {auth?.app?.version && (
          <p className="text-center font-mono text-xs text-muted-foreground">
            v{auth.app.version} · Gelatin UI
          </p>
        )}
      </div>
    </div>
  );
}
