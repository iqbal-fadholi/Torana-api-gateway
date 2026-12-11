"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { AlertCircle, CheckCircle2, Eye, EyeOff, Lock, LogIn } from "lucide-react";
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
        <div
          className={`gw-auth-alert ${reason === "signed_out" ? "info" : "warn"}`}
          role="status"
        >
          {reason === "signed_out" ? (
            <CheckCircle2 size={15} aria-hidden="true" />
          ) : (
            <AlertCircle size={15} aria-hidden="true" />
          )}
          <span>{noticeText}</span>
        </div>
      )}

      {error && (
        <div className="gw-auth-alert error" role="alert">
          <AlertCircle size={15} aria-hidden="true" />
          <div>
            <div>{error}</div>
            {attemptsHint && <div className="gw-auth-alert-sub">{attemptsHint}</div>}
          </div>
        </div>
      )}

      <form className="gw-auth-form" onSubmit={(e) => void handleSubmit(e)}>
        <div className="gw-field">
          <label htmlFor="login-identifier">Username or Email</label>
          <input
            id="login-identifier"
            name="identifier"
            type="text"
            autoComplete="username"
            autoFocus
            className="gw-input"
            placeholder="admin or admin@company.com"
            value={identifier}
            onChange={(e) => setIdentifier(e.target.value)}
            disabled={submitting}
            required
          />
        </div>

        <div className="gw-field">
          <label htmlFor="login-password">Password</label>
          <div className="gw-password-wrap">
            <input
              id="login-password"
              name="password"
              type={showPassword ? "text" : "password"}
              autoComplete="current-password"
              className="gw-input gw-password-input"
              placeholder="Enter your password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              disabled={submitting}
              required
            />
            <button
              type="button"
              className="gw-password-toggle"
              onClick={() => setShowPassword((prev) => !prev)}
              aria-label={showPassword ? "Hide password" : "Show password"}
              tabIndex={-1}
            >
              {showPassword ? <EyeOff size={15} /> : <Eye size={15} />}
            </button>
          </div>
        </div>

        <div className="gw-auth-options-row">
          <label className="gw-auth-checkbox">
            <input
              type="checkbox"
              checked={rememberMe}
              onChange={(e) => setRememberMe(e.target.checked)}
              disabled={submitting}
            />
            <span>Remember me for 7 days</span>
          </label>
          <span className="gw-auth-ttl-hint">
            <Lock size={11} aria-hidden="true" />
            {rememberMe ? "7d session" : "24h session"}
          </span>
        </div>

        <button
          type="submit"
          className="gw-btn dark gw-auth-submit"
          disabled={submitting || !identifier.trim() || !password}
        >
          <LogIn size={15} aria-hidden="true" />
          <span>{submitting ? "Signing in…" : "Sign in"}</span>
        </button>
      </form>
    </AuthShell>
  );
}
