"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { AlertCircle, Check, Eye, EyeOff, ShieldPlus } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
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
        <Alert variant="destructive" role="alert">
          <AlertCircle className="size-4" aria-hidden="true" />
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}

      <form className="flex flex-col gap-4" onSubmit={(e) => void handleSubmit(e)}>
        <div className="grid gap-1.5">
          <Label htmlFor="setup-display-name">Full Name</Label>
          <Input
            id="setup-display-name"
            type="text"
            autoComplete="name"
            autoFocus
            placeholder="Platform Administrator"
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
            disabled={submitting}
            required
          />
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="grid gap-1.5">
            <Label htmlFor="setup-username">Username</Label>
            <Input
              id="setup-username"
              type="text"
              autoComplete="username"
              className="font-mono"
              placeholder="admin"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              disabled={submitting}
              required
            />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="setup-email">Work Email</Label>
            <Input
              id="setup-email"
              type="email"
              autoComplete="email"
              placeholder="admin@company.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              disabled={submitting}
              required
            />
          </div>
        </div>

        <div className="grid gap-1.5">
          <Label htmlFor="setup-password">Password</Label>
          <div className="relative">
            <Input
              id="setup-password"
              type={showPassword ? "text" : "password"}
              autoComplete="new-password"
              className="pr-10"
              placeholder="Minimum 8 characters"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              disabled={submitting}
              required
              minLength={8}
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

        <div className="grid gap-1.5">
          <Label htmlFor="setup-confirm-password">Confirm Password</Label>
          <Input
            id="setup-confirm-password"
            type={showPassword ? "text" : "password"}
            autoComplete="new-password"
            placeholder="Re-enter your password"
            value={confirmPassword}
            onChange={(e) => setConfirmPassword(e.target.value)}
            disabled={submitting}
            required
          />
        </div>

        <div className="flex flex-wrap gap-3 rounded-md border bg-muted/40 px-3 py-2 text-xs">
          <div
            className={cn(
              "inline-flex items-center gap-1.5",
              passwordValid ? "font-medium text-emerald-700" : "text-muted-foreground"
            )}
          >
            <Check className="size-3.5" aria-hidden="true" />
            <span>At least 8 characters</span>
          </div>
          <div
            className={cn(
              "inline-flex items-center gap-1.5",
              passwordsMatch ? "font-medium text-emerald-700" : "text-muted-foreground"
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
            submitting ||
            !displayName.trim() ||
            !username.trim() ||
            !email.trim() ||
            !passwordValid ||
            !passwordsMatch
          }
        >
          <ShieldPlus className="size-4" aria-hidden="true" />
          <span>{submitting ? "Creating Admin Account…" : "Create Admin & Enter Console"}</span>
        </Button>
      </form>
    </AuthShell>
  );
}
