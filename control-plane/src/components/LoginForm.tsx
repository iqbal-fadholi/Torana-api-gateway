"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { AlertCircle, CheckCircle2, Eye, EyeOff, Lock, LogIn } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import AuthShell from "./AuthShell";

interface LoginFormProps {
  reason?: string;
  nextPath?: string;
}

function sanitizeNextPath(raw?: string): string {
  if (!raw) return "/";
  if (raw.startsWith("/") && !raw.startsWith("//") && !raw.startsWith("/login")) {
    return raw;
  }
  return "/";
}

export default function LoginForm({ reason, nextPath }: LoginFormProps) {
  const router = useRouter();
  const [identifier, setIdentifier] = useState("");
  const [password, setPassword] = useState("");
  const [rememberMe, setRememberMe] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [attemptsHint, setAttemptsHint] = useState<string | null>(null);

  const noticeText =
    reason === "expired"
      ? "Your session has expired. Please sign in again."
      : reason === "disabled"
        ? "Your account has been disabled or lost team access. Contact an administrator."
        : reason === "signed_out"
          ? "You have been signed out safely."
          : null;

  async function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    setAttemptsHint(null);
    setSubmitting(true);

    try {
      const res = await fetch("/api/v1/auth/login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          identifier: identifier.trim(),
          password,
          rememberMe,
        }),
      });

      const json = (await res.json()) as {
        error?: string;
        code?: string;
        attemptsRemaining?: number;
        mustChangePassword?: boolean;
        authenticated?: boolean;
      };

      if (!res.ok) {
        setError(json.error || "Sign in failed. Please check your credentials.");
        if (
          typeof json.attemptsRemaining === "number" &&
          json.attemptsRemaining > 0 &&
          json.attemptsRemaining <= 3
        ) {
          setAttemptsHint(
            `${json.attemptsRemaining} attempt${json.attemptsRemaining === 1 ? "" : "s"} remaining before temporary 15-minute lockout.`
          );
        }
        return;
      }

      if (json.mustChangePassword) {
        router.replace("/change-password");
        router.refresh();
        return;
      }

      router.replace(sanitizeNextPath(nextPath));
      router.refresh();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Network error while contacting Control Plane"
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <AuthShell
      title="Sign in to Control Plane"
      subtitle="Enter your username or email address to manage APIs, policies, and gateway snapshots."
    >
      {noticeText && !error && (
        <Alert variant={reason === "signed_out" ? "success" : "warning"} role="status">
          {reason === "signed_out" ? (
            <CheckCircle2 className="size-4" aria-hidden="true" />
          ) : (
            <AlertCircle className="size-4" aria-hidden="true" />
          )}
          <AlertDescription>{noticeText}</AlertDescription>
        </Alert>
      )}

      {error && (
        <Alert variant="destructive" role="alert">
          <AlertCircle className="size-4" aria-hidden="true" />
          <AlertDescription>
            <div>{error}</div>
            {attemptsHint && <div className="mt-1 opacity-90">{attemptsHint}</div>}
          </AlertDescription>
        </Alert>
      )}

      <form className="flex flex-col gap-4" onSubmit={(e) => void handleSubmit(e)}>
        <div className="grid gap-1.5">
          <Label htmlFor="login-identifier">Username or Email</Label>
          <Input
            id="login-identifier"
            name="identifier"
            type="text"
            autoComplete="username"
            autoFocus
            placeholder="admin or admin@company.com"
            value={identifier}
            onChange={(e) => setIdentifier(e.target.value)}
            disabled={submitting}
            required
          />
        </div>

        <div className="grid gap-1.5">
          <Label htmlFor="login-password">Password</Label>
          <div className="relative">
            <Input
              id="login-password"
              name="password"
              type={showPassword ? "text" : "password"}
              autoComplete="current-password"
              className="pr-10"
              placeholder="Enter your password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              disabled={submitting}
              required
            />
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              className="absolute top-1/2 right-1 -translate-y-1/2 text-muted-foreground hover:text-foreground"
              onClick={() => setShowPassword((prev) => !prev)}
              aria-label={showPassword ? "Hide password" : "Show password"}
              tabIndex={-1}
            >
              {showPassword ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
            </Button>
          </div>
        </div>

        <div className="flex items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-2">
            <Checkbox
              id="login-remember"
              checked={rememberMe}
              onCheckedChange={(checked) => setRememberMe(checked === true)}
              disabled={submitting}
            />
            <Label
              htmlFor="login-remember"
              className="cursor-pointer font-normal text-muted-foreground"
            >
              Remember me for 7 days
            </Label>
          </div>
          <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground">
            <Lock className="size-3" aria-hidden="true" />
            {rememberMe ? "7d session" : "24h session"}
          </span>
        </div>

        <Button
          type="submit"
          className="mt-1 w-full"
          disabled={submitting || !identifier.trim() || !password}
        >
          <LogIn className="size-4" aria-hidden="true" />
          <span>{submitting ? "Signing in…" : "Sign in"}</span>
        </Button>
      </form>
    </AuthShell>
  );
}
