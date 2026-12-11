"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { AlertCircle, Check, Eye, EyeOff, ShieldPlus } from "lucide-react";
import AuthShell from "./AuthShell";

export default function SetupForm() {
  const router = useRouter();
  const [displayName, setDisplayName] = useState("");
  const [username, setUsername] = useState("admin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const passwordValid = password.length >= 8;
  const passwordsMatch = password.length > 0 && password === confirmPassword;

  async function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);

    if (!passwordValid) {
      setError("Password must be at least 8 characters.");
      return;
    }
    if (!passwordsMatch) {
      setError("Password confirmation does not match.");
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetch("/api/v1/auth/setup", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          displayName: displayName.trim(),
          username: username.trim(),
          email: email.trim(),
          password,
        }),
      });
      const json = (await res.json()) as {
        error?: string;
        issues?: Array<{ message?: string }>;
      };

      if (!res.ok) {
        const issueMsg = json.issues?.[0]?.message;
        setError(issueMsg || json.error || "Failed to initialize administrator account.");
        return;
      }

      router.replace("/");
      router.refresh();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Network error while creating administrator account"
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <AuthShell
      badge="First-Run Setup"
      title="Create Administrator Account"
      subtitle="No users exist yet. Create the initial Platform Admin account to unlock and secure your Control Plane."
    >
      {error && (
        <div className="gw-auth-alert error" role="alert">
          <AlertCircle size={15} aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}

      <form className="gw-auth-form" onSubmit={(e) => void handleSubmit(e)}>
        <div className="gw-field">
          <label htmlFor="setup-display-name">Full Name</label>
          <input
            id="setup-display-name"
            type="text"
            autoComplete="name"
            autoFocus
            className="gw-input"
            placeholder="Platform Administrator"
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
            disabled={submitting}
            required
          />
        </div>

        <div className="gw-auth-grid-2">
          <div className="gw-field">
            <label htmlFor="setup-username">Username</label>
            <input
              id="setup-username"
              type="text"
              autoComplete="username"
              className="gw-input gw-mono"
              placeholder="admin"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              disabled={submitting}
              required
            />
          </div>
          <div className="gw-field">
            <label htmlFor="setup-email">Work Email</label>
            <input
              id="setup-email"
              type="email"
              autoComplete="email"
              className="gw-input"
              placeholder="admin@company.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              disabled={submitting}
              required
            />
          </div>
        </div>

        <div className="gw-field">
          <label htmlFor="setup-password">Password</label>
          <div className="gw-password-wrap">
            <input
              id="setup-password"
              type={showPassword ? "text" : "password"}
              autoComplete="new-password"
              className="gw-input gw-password-input"
              placeholder="Minimum 8 characters"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              disabled={submitting}
              required
              minLength={8}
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

        <div className="gw-field">
          <label htmlFor="setup-confirm-password">Confirm Password</label>
          <input
            id="setup-confirm-password"
            type={showPassword ? "text" : "password"}
            autoComplete="new-password"
            className="gw-input"
            placeholder="Re-enter your password"
            value={confirmPassword}
            onChange={(e) => setConfirmPassword(e.target.value)}
            disabled={submitting}
            required
          />
        </div>

        <div className="gw-auth-checklist">
          <div className={`gw-auth-check-item ${passwordValid ? "ok" : ""}`}>
            <Check size={12} aria-hidden="true" />
            <span>At least 8 characters</span>
          </div>
          <div className={`gw-auth-check-item ${passwordsMatch ? "ok" : ""}`}>
            <Check size={12} aria-hidden="true" />
            <span>Passwords match</span>
          </div>
        </div>

        <button
          type="submit"
          className="gw-btn dark gw-auth-submit"
          disabled={
            submitting ||
            !displayName.trim() ||
            !username.trim() ||
            !email.trim() ||
            !passwordValid ||
            !passwordsMatch
          }
        >
          <ShieldPlus size={15} aria-hidden="true" />
          <span>{submitting ? "Creating Admin Account…" : "Create Admin & Enter Console"}</span>
        </button>
      </form>
    </AuthShell>
  );
}
