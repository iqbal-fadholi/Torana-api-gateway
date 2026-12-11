"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { AlertCircle, Check, Eye, EyeOff, KeyRound, LogOut } from "lucide-react";
import AuthShell from "./AuthShell";
import type { UserProfileRecord } from "./types";

interface ChangePasswordFormProps {
  user: UserProfileRecord | null;
  forced: boolean;
}

export default function ChangePasswordForm({
  user,
  forced,
}: ChangePasswordFormProps) {
  const router = useRouter();
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPasswords, setShowPasswords] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const lengthOk = newPassword.length >= 8;
  const differsOk = newPassword.length > 0 && newPassword !== currentPassword;
  const matchOk = newPassword.length > 0 && newPassword === confirmPassword;

  async function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);

    if (!lengthOk) {
      setError("New password must be at least 8 characters.");
      return;
    }
    if (!differsOk) {
      setError("New password must be different from your current password.");
      return;
    }
    if (!matchOk) {
      setError("New password confirmation does not match.");
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetch("/api/v1/auth/change-password", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          currentPassword,
          newPassword,
        }),
      });
      const json = (await res.json()) as {
        error?: string;
        issues?: Array<{ message?: string }>;
      };

      if (!res.ok) {
        setError(json.issues?.[0]?.message || json.error || "Unable to update password.");
        return;
      }

      router.replace("/");
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Network error while updating password");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleSignOut() {
    await fetch("/api/v1/auth/logout", { method: "POST" });
    router.replace("/login?reason=signed_out");
    router.refresh();
  }

  return (
    <AuthShell
      badge={forced ? "Action Required" : "Account Security"}
      title="Update your password"
      subtitle={
        forced
          ? `Signed in as ${user?.displayName ?? user?.username ?? "user"}. An administrator requires you to set a new personal password before accessing the Control Plane.`
          : `Update password for ${user?.displayName ?? user?.username ?? "your account"}.`
      }
      footer={
        <div className="gw-auth-footer-actions">
          {!forced && (
            <button
              type="button"
              className="gw-auth-link-btn"
              onClick={() => router.push("/")}
            >
              Back to Console
            </button>
          )}
          <button
            type="button"
            className="gw-auth-link-btn"
            onClick={() => void handleSignOut()}
          >
            <LogOut size={12} aria-hidden="true" />
            <span>Sign out</span>
          </button>
        </div>
      }
    >
      {error && (
        <div className="gw-auth-alert error" role="alert">
          <AlertCircle size={15} aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}

      <form className="gw-auth-form" onSubmit={(e) => void handleSubmit(e)}>
        <div className="gw-field">
          <label htmlFor="cp-current-password">Current Password</label>
          <div className="gw-password-wrap">
            <input
              id="cp-current-password"
              type={showPasswords ? "text" : "password"}
              autoComplete="current-password"
              autoFocus
              className="gw-input gw-password-input"
              placeholder="Enter current or temporary password"
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              disabled={submitting}
              required
            />
            <button
              type="button"
              className="gw-password-toggle"
              onClick={() => setShowPasswords((prev) => !prev)}
              aria-label={showPasswords ? "Hide passwords" : "Show passwords"}
              tabIndex={-1}
            >
              {showPasswords ? <EyeOff size={15} /> : <Eye size={15} />}
            </button>
          </div>
        </div>

        <div className="gw-field">
          <label htmlFor="cp-new-password">New Password</label>
          <input
            id="cp-new-password"
            type={showPasswords ? "text" : "password"}
            autoComplete="new-password"
            className="gw-input"
            placeholder="Minimum 8 characters"
            value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
            disabled={submitting}
            required
            minLength={8}
          />
        </div>

        <div className="gw-field">
          <label htmlFor="cp-confirm-password">Confirm New Password</label>
          <input
            id="cp-confirm-password"
            type={showPasswords ? "text" : "password"}
            autoComplete="new-password"
            className="gw-input"
            placeholder="Re-enter new password"
            value={confirmPassword}
            onChange={(e) => setConfirmPassword(e.target.value)}
            disabled={submitting}
            required
          />
        </div>

        <div className="gw-auth-checklist">
          <div className={`gw-auth-check-item ${lengthOk ? "ok" : ""}`}>
            <Check size={12} aria-hidden="true" />
            <span>At least 8 characters</span>
          </div>
          <div className={`gw-auth-check-item ${differsOk ? "ok" : ""}`}>
            <Check size={12} aria-hidden="true" />
            <span>Different from current password</span>
          </div>
          <div className={`gw-auth-check-item ${matchOk ? "ok" : ""}`}>
            <Check size={12} aria-hidden="true" />
            <span>Passwords match</span>
          </div>
        </div>

        <button
          type="submit"
          className="gw-btn dark gw-auth-submit"
          disabled={
            submitting || !currentPassword || !lengthOk || !differsOk || !matchOk
          }
        >
          <KeyRound size={15} aria-hidden="true" />
          <span>{submitting ? "Updating Password…" : "Save New Password & Continue"}</span>
        </button>
      </form>
    </AuthShell>
  );
}
