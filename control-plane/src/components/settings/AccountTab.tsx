"use client";

import { useState } from "react";
import { AlertCircle, Eye, EyeOff, KeyRound, LogOut } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { SessionInfoState, UserProfileRecord } from "../types";

interface AccountTabProps {
  activeActor: string;
  currentUser?: UserProfileRecord | null;
  privileges: string[];
  sessionInfo?: SessionInfoState | null;
  busy: boolean;
  onLogoutSession?: () => Promise<void>;
  onChangeOwnPassword?: (input: {
    currentPassword: string;
    newPassword: string;
  }) => Promise<boolean>;
}

export function AccountTab({
  activeActor,
  currentUser,
  privileges,
  sessionInfo,
  busy,
  onLogoutSession,
  onChangeOwnPassword,
}: AccountTabProps) {
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmNewPassword, setConfirmNewPassword] = useState("");
  const [showOwnPw, setShowOwnPw] = useState(false);
  const [ownPwError, setOwnPwError] = useState<string | null>(null);

  return (
    <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
      <Card>
        <CardHeader>
          <CardTitle className="text-sm">Signed-In Profile &amp; Session</CardTitle>
          <CardDescription>Current operator identity, session mode, and RBAC privileges.</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col divide-y text-xs">
          <div className="flex items-center justify-between gap-4 py-2.5 first:pt-0">
            <span className="text-muted-foreground">Display Name</span>
            <strong className="font-semibold text-foreground">
              {currentUser?.displayName ?? activeActor}
            </strong>
          </div>
          <div className="flex items-center justify-between gap-4 py-2.5">
            <span className="text-muted-foreground">Username (Actor ID)</span>
            <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px]">
              {currentUser?.username ?? activeActor}
            </code>
          </div>
          {currentUser?.email && (
            <div className="flex items-center justify-between gap-4 py-2.5">
              <span className="text-muted-foreground">Email</span>
              <span>{currentUser.email}</span>
            </div>
          )}
          <div className="flex items-center justify-between gap-4 py-2.5">
            <span className="text-muted-foreground">Session Mode</span>
            <Badge variant="success">{sessionInfo?.mode ?? "session"}</Badge>
          </div>
          {currentUser?.lastLoginAt && (
            <div className="flex items-center justify-between gap-4 py-2.5">
              <span className="text-muted-foreground">Last Sign In</span>
              <span className="font-mono text-[11px] text-muted-foreground">
                {new Date(currentUser.lastLoginAt).toLocaleString()}
              </span>
            </div>
          )}
          <div className="flex items-start justify-between gap-4 py-2.5 last:pb-0">
            <span className="text-muted-foreground">Privileges</span>
            <div className="flex flex-wrap justify-end gap-1">
              {privileges.length === 0 ? (
                <Badge variant="warning">None</Badge>
              ) : (
                privileges.map((priv) => (
                  <Badge key={priv} variant="secondary" className="font-mono text-[10px]">
                    {priv}
                  </Badge>
                ))
              )}
            </div>
          </div>
        </CardContent>

        {onLogoutSession && (
          <CardFooter className="border-t pt-4">
            <Button
              type="button"
              variant="destructive"
              size="sm"
              disabled={busy}
              onClick={() => void onLogoutSession()}
            >
              <LogOut className="size-3.5" aria-hidden="true" />
              <span>Sign Out of Control Plane</span>
            </Button>
          </CardFooter>
        )}
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-sm">Change Password</CardTitle>
          <CardDescription>
            Update your personal Control Plane password. Passwords are stored with per-user salted{" "}
            <code className="font-mono">scrypt</code> hashes.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          {ownPwError && (
            <Alert variant="destructive" role="alert">
              <AlertCircle className="size-4" aria-hidden="true" />
              <AlertDescription>{ownPwError}</AlertDescription>
            </Alert>
          )}
          <form
            className="flex flex-col gap-3.5"
            onSubmit={async (e) => {
              e.preventDefault();
              setOwnPwError(null);
              if (newPassword.length < 8) {
                setOwnPwError("New password must be at least 8 characters.");
                return;
              }
              if (newPassword !== confirmNewPassword) {
                setOwnPwError("New password confirmation does not match.");
                return;
              }
              if (!onChangeOwnPassword) return;
              const ok = await onChangeOwnPassword({ currentPassword, newPassword });
              if (ok) {
                setCurrentPassword("");
                setNewPassword("");
                setConfirmNewPassword("");
              }
            }}
          >
            <div className="grid gap-1.5">
              <Label htmlFor="acc-current-pw">Current Password</Label>
              <div className="relative">
                <Input
                  id="acc-current-pw"
                  type={showOwnPw ? "text" : "password"}
                  autoComplete="current-password"
                  className="pr-10"
                  value={currentPassword}
                  onChange={(e) => setCurrentPassword(e.target.value)}
                  placeholder="Enter current password"
                  required
                />
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  className="absolute top-1/2 right-1 -translate-y-1/2 text-muted-foreground"
                  onClick={() => setShowOwnPw((v) => !v)}
                  aria-label={showOwnPw ? "Hide passwords" : "Show passwords"}
                >
                  {showOwnPw ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
                </Button>
              </div>
            </div>

            <div className="grid gap-1.5">
              <Label htmlFor="acc-new-pw">New Password</Label>
              <Input
                id="acc-new-pw"
                type={showOwnPw ? "text" : "password"}
                autoComplete="new-password"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder="Minimum 8 characters"
                minLength={8}
                required
              />
            </div>

            <div className="grid gap-1.5">
              <Label htmlFor="acc-confirm-pw">Confirm New Password</Label>
              <Input
                id="acc-confirm-pw"
                type={showOwnPw ? "text" : "password"}
                autoComplete="new-password"
                value={confirmNewPassword}
                onChange={(e) => setConfirmNewPassword(e.target.value)}
                placeholder="Re-enter new password"
                required
              />
            </div>

            <Button
              type="submit"
              size="sm"
              className="w-fit"
              disabled={busy || !currentPassword || newPassword.length < 8}
            >
              <KeyRound className="size-3.5" aria-hidden="true" />
              <span>Update Password</span>
            </Button>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
