"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { AlertCircle, Check, Eye, EyeOff, KeyRound, LogOut } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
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
        <div className="flex items-center gap-4">
          {!forced && (
            <Button
              type="button"
              variant="link"
              size="sm"
              className="h-auto p-0 text-xs text-muted-foreground"
              onClick={() => router.push("/")}
            >
              Back to Console
            </Button>
          )}
          <Button
            type="button"
            variant="link"
            size="sm"
            className="h-auto p-0 text-xs text-muted-foreground"
            onClick={() => void handleSignOut()}
          >
            <LogOut className="size-3" aria-hidden="true" />
            <span>Sign out</span>
          </Button>
        </div>
      }
    >
      {error && (
        <Alert variant="destructive" role="alert">
          <AlertCircle className="size-4" aria-hidden="true" />
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}

      <form className="flex flex-col gap-4" onSubmit={(e) => void handleSubmit(e)}>
        <div className="grid gap-1.5">
          <Label htmlFor="cp-current-password">Current Password</Label>
          <div className="relative">
            <Input
              id="cp-current-password"
              type={showPasswords ? "text" : "password"}
              autoComplete="current-password"
              autoFocus
              className="pr-10"
              placeholder="Enter current or temporary password"
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              disabled={submitting}
              required
            />
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              className="absolute top-1/2 right-1 -translate-y-1/2 text-muted-foreground hover:text-foreground"
              onClick={() => setShowPasswords((prev) => !prev)}
              aria-label={showPasswords ? "Hide passwords" : "Show passwords"}
              tabIndex={-1}
            >
              {showPasswords ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
            </Button>
          </div>
        </div>

        <div className="grid gap-1.5">
          <Label htmlFor="cp-new-password">New Password</Label>
          <Input
            id="cp-new-password"
            type={showPasswords ? "text" : "password"}
            autoComplete="new-password"
            placeholder="Minimum 8 characters"
            value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
            disabled={submitting}
            required
            minLength={8}
          />
        </div>

        <div className="grid gap-1.5">
          <Label htmlFor="cp-confirm-password">Confirm New Password</Label>
          <Input
            id="cp-confirm-password"
            type={showPasswords ? "text" : "password"}
            autoComplete="new-password"
            placeholder="Re-enter new password"
            value={confirmPassword}
            onChange={(e) => setConfirmPassword(e.target.value)}
            disabled={submitting}
            required
          />
        </div>

        <div className="flex flex-col gap-1.5 rounded-md border bg-muted/40 px-3 py-2.5 text-xs">
          <div
            className={cn(
              "inline-flex items-center gap-1.5",
              lengthOk ? "font-medium text-emerald-700" : "text-muted-foreground"
            )}
          >
            <Check className="size-3.5" aria-hidden="true" />
            <span>At least 8 characters</span>
          </div>
          <div
            className={cn(
              "inline-flex items-center gap-1.5",
              differsOk ? "font-medium text-emerald-700" : "text-muted-foreground"
            )}
          >
            <Check className="size-3.5" aria-hidden="true" />
            <span>Different from current password</span>
          </div>
          <div
            className={cn(
              "inline-flex items-center gap-1.5",
              matchOk ? "font-medium text-emerald-700" : "text-muted-foreground"
            )}
          >
            <Check className="size-3.5" aria-hidden="true" />
            <span>Passwords match</span>
          </div>
        </div>

        <Button
          type="submit"
          className="mt-1 w-full"
          disabled={
            submitting || !currentPassword || !lengthOk || !differsOk || !matchOk
          }
        >
          <KeyRound className="size-4" aria-hidden="true" />
          <span>{submitting ? "Updating Password…" : "Save New Password & Continue"}</span>
        </Button>
      </form>
    </AuthShell>
  );
}
