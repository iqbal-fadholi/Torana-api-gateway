"use client";

import { useEffect, useState } from "react";
import {
  Eye,
  EyeOff,
  KeyRound,
  LockOpen,
  Shield,
  Trash2,
  UserCheck,
  UserPlus,
  UserX,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { ConfirmAlertDialog } from "@/components/ui/confirm-dialog";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { ManagedUserRecord, TeamRecord } from "../types";

interface UsersTabProps {
  canManageSecurity: boolean;
  activeActor: string;
  users: ManagedUserRecord[];
  teams: TeamRecord[];
  busy: boolean;
  onCreateUser?: (input: {
    displayName: string;
    username: string;
    email: string;
    password: string;
    teamIds: string[];
    mustChangePassword: boolean;
  }) => Promise<boolean>;
  onUpdateUser?: (
    userId: string,
    patch: {
      displayName?: string;
      email?: string;
      status?: "ACTIVE" | "DISABLED";
      teamIds?: string[];
      resetPassword?: string;
      mustChangePassword?: boolean;
      unlock?: boolean;
    }
  ) => Promise<boolean>;
  onDeleteUser?: (userId: string) => Promise<void>;
}

export function UsersTab({
  canManageSecurity,
  activeActor,
  users,
  teams,
  busy,
  onCreateUser,
  onUpdateUser,
  onDeleteUser,
}: UsersTabProps) {
  const [newDisplayName, setNewDisplayName] = useState("");
  const [newUsername, setNewUsername] = useState("");
  const [newEmail, setNewEmail] = useState("");
  const [newUserPassword, setNewUserPassword] = useState("");
  const [showNewUserPw, setShowNewUserPw] = useState(false);
  const [newUserTeamIds, setNewUserTeamIds] = useState<string[]>(() =>
    teams[0] ? [teams[0].id] : []
  );
  const [newUserMustChange, setNewUserMustChange] = useState(true);

  const [resetTarget, setResetTarget] = useState<ManagedUserRecord | null>(null);
  const [resetPasswordValue, setResetPasswordValue] = useState("");
  const [resetMustChange, setResetMustChange] = useState(true);

  const [editTeamsTarget, setEditTeamsTarget] = useState<ManagedUserRecord | null>(null);
  const [editTeamIds, setEditTeamIds] = useState<string[]>([]);

  useEffect(() => {
    if (newUserTeamIds.length === 0 && teams.length > 0) {
      setNewUserTeamIds([teams[0].id]);
    }
  }, [newUserTeamIds.length, teams]);

  if (!canManageSecurity) {
    return (
      <Card>
        <CardHeader>
          <CardTitle className="text-sm">User Management</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="rounded-lg border border-dashed py-10 text-center text-xs text-muted-foreground">
            Requires <code className="font-mono">MANAGE_SECURITY</code> privilege to view or manage
            Control Plane users.
          </div>
        </CardContent>
      </Card>
    );
  }

  return (
    <>
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        <Card className="lg:col-span-5">
          <CardHeader>
            <CardTitle className="text-sm">Create Control Plane User</CardTitle>
            <CardDescription>Provision an operator account and assign RBAC teams.</CardDescription>
          </CardHeader>
          <CardContent>
            <form
              className="flex flex-col gap-3.5"
              onSubmit={async (e) => {
                e.preventDefault();
                if (!onCreateUser || newUserTeamIds.length === 0) return;
                const ok = await onCreateUser({
                  displayName: newDisplayName.trim(),
                  username: newUsername.trim(),
                  email: newEmail.trim(),
                  password: newUserPassword,
                  teamIds: newUserTeamIds,
                  mustChangePassword: newUserMustChange,
                });
                if (ok) {
                  setNewDisplayName("");
                  setNewUsername("");
                  setNewEmail("");
                  setNewUserPassword("");
                  setNewUserMustChange(true);
                }
              }}
            >
              <div className="grid gap-1.5">
                <Label htmlFor="nu-name">Full Name</Label>
                <Input
                  id="nu-name"
                  placeholder="Alice Pratama"
                  value={newDisplayName}
                  onChange={(e) => setNewDisplayName(e.target.value)}
                  required
                />
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="grid gap-1.5">
                  <Label htmlFor="nu-username">Username</Label>
                  <Input
                    id="nu-username"
                    autoComplete="off"
                    className="font-mono"
                    placeholder="alice"
                    value={newUsername}
                    onChange={(e) => setNewUsername(e.target.value)}
                    required
                  />
                </div>
                <div className="grid gap-1.5">
                  <Label htmlFor="nu-email">Email</Label>
                  <Input
                    id="nu-email"
                    type="email"
                    placeholder="alice@company.com"
                    value={newEmail}
                    onChange={(e) => setNewEmail(e.target.value)}
                    required
                  />
                </div>
              </div>

              <div className="grid gap-1.5">
                <Label htmlFor="nu-password">Initial / Temporary Password</Label>
                <div className="relative">
                  <Input
                    id="nu-password"
                    type={showNewUserPw ? "text" : "password"}
                    autoComplete="new-password"
                    className="pr-10"
                    placeholder="Minimum 8 characters"
                    value={newUserPassword}
                    onChange={(e) => setNewUserPassword(e.target.value)}
                    minLength={8}
                    required
                  />
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    className="absolute top-1/2 right-1 -translate-y-1/2 text-muted-foreground"
                    onClick={() => setShowNewUserPw((v) => !v)}
                    aria-label={showNewUserPw ? "Hide password" : "Show password"}
                  >
                    {showNewUserPw ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
                  </Button>
                </div>
              </div>

              <div className="grid gap-2">
                <Label>Assign RBAC Teams</Label>
                <div className="flex flex-col gap-2 rounded-lg border bg-muted/30 p-3">
                  {teams.map((t) => (
                    <div key={t.id} className="flex items-center gap-2">
                      <Checkbox
                        id={`nu-team-${t.id}`}
                        checked={newUserTeamIds.includes(t.id)}
                        onCheckedChange={(checked) =>
                          setNewUserTeamIds((prev) =>
                            checked === true
                              ? [...prev, t.id]
                              : prev.filter((id) => id !== t.id)
                          )
                        }
                      />
                      <Label htmlFor={`nu-team-${t.id}`} className="cursor-pointer font-medium">
                        <span>{t.name}</span>
                        <span className="text-[11px] font-normal text-muted-foreground">
                          ({t.privileges.length} privs)
                        </span>
                      </Label>
                    </div>
                  ))}
                </div>
              </div>

              <div className="flex items-center gap-2">
                <Checkbox
                  id="nu-must-change-pw"
                  checked={newUserMustChange}
                  onCheckedChange={(checked) => setNewUserMustChange(checked === true)}
                />
                <Label
                  htmlFor="nu-must-change-pw"
                  className="cursor-pointer font-normal text-muted-foreground"
                >
                  Require password change on first sign-in
                </Label>
              </div>

              <Button
                type="submit"
                size="sm"
                className="w-fit"
                disabled={busy || newUserTeamIds.length === 0 || newUserPassword.length < 8}
              >
                <UserPlus className="size-3.5" aria-hidden="true" />
                <span>Create User</span>
              </Button>
            </form>
          </CardContent>
        </Card>

        <Card className="lg:col-span-7">
          <CardHeader>
            <CardTitle className="text-sm">Control Plane Users ({users.length})</CardTitle>
            <CardDescription>Manage team assignments, password resets, and account status.</CardDescription>
          </CardHeader>
          <CardContent>
            {users.length === 0 ? (
              <div className="rounded-lg border border-dashed py-10 text-center text-xs text-muted-foreground">
                No user accounts found.
              </div>
            ) : (
              <div className="rounded-md border">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>User</TableHead>
                      <TableHead>Teams</TableHead>
                      <TableHead>Status</TableHead>
                      <TableHead className="text-right">Actions</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {users.map((u) => {
                      const isLocked = Boolean(
                        u.lockedUntil && new Date(u.lockedUntil).getTime() > Date.now()
                      );
                      const isSelf = u.username === activeActor;
                      return (
                        <TableRow key={u.id}>
                          <TableCell>
                            <div className="flex items-center gap-1.5 font-semibold text-foreground">
                              <span>{u.displayName}</span>
                              {isSelf && (
                                <Badge variant="secondary" className="text-[10px]">
                                  You
                                </Badge>
                              )}
                            </div>
                            <div className="font-mono text-[11px] text-muted-foreground">
                              @{u.username} · {u.email}
                            </div>
                          </TableCell>
                          <TableCell>
                            <div className="flex flex-wrap gap-1">
                              {u.teams.map((t) => (
                                <Badge key={t.id} variant="outline" className="text-[10px]">
                                  {t.name}
                                </Badge>
                              ))}
                            </div>
                          </TableCell>
                          <TableCell>
                            <div className="flex flex-wrap gap-1">
                              <Badge
                                variant={u.status === "ACTIVE" ? "success" : "destructive"}
                                className="text-[10px]"
                              >
                                {u.status}
                              </Badge>
                              {isLocked && (
                                <Badge variant="warning" className="text-[10px]">
                                  LOCKED
                                </Badge>
                              )}
                              {u.mustChangePassword && (
                                <Badge variant="warning" className="text-[10px]">
                                  Pw Reset Req
                                </Badge>
                              )}
                            </div>
                          </TableCell>
                          <TableCell className="text-right">
                            <div className="inline-flex flex-wrap justify-end gap-1">
                              {onUpdateUser && (
                                <>
                                  <Tooltip>
                                    <TooltipTrigger asChild>
                                      <Button
                                        type="button"
                                        size="xs"
                                        variant="outline"
                                        disabled={busy}
                                        onClick={() => {
                                          setEditTeamsTarget(u);
                                          setEditTeamIds(u.teamIds);
                                        }}
                                      >
                                        <Shield className="size-3" aria-hidden="true" />
                                        <span>Teams</span>
                                      </Button>
                                    </TooltipTrigger>
                                    <TooltipContent>Edit assigned RBAC teams</TooltipContent>
                                  </Tooltip>

                                  <Tooltip>
                                    <TooltipTrigger asChild>
                                      <Button
                                        type="button"
                                        size="xs"
                                        variant="outline"
                                        disabled={busy}
                                        onClick={() => {
                                          setResetTarget(u);
                                          setResetPasswordValue("");
                                          setResetMustChange(true);
                                        }}
                                      >
                                        <KeyRound className="size-3" aria-hidden="true" />
                                        <span>Reset Pw</span>
                                      </Button>
                                    </TooltipTrigger>
                                    <TooltipContent>Reset user password</TooltipContent>
                                  </Tooltip>

                                  {isLocked && (
                                    <Tooltip>
                                      <TooltipTrigger asChild>
                                        <Button
                                          type="button"
                                          size="xs"
                                          variant="outline"
                                          disabled={busy}
                                          onClick={() => void onUpdateUser(u.id, { unlock: true })}
                                        >
                                          <LockOpen className="size-3" aria-hidden="true" />
                                          <span>Unlock</span>
                                        </Button>
                                      </TooltipTrigger>
                                      <TooltipContent>Unlock brute-force lockout</TooltipContent>
                                    </Tooltip>
                                  )}

                                  {!isSelf && (
                                    <Tooltip>
                                      <TooltipTrigger asChild>
                                        <Button
                                          type="button"
                                          size="xs"
                                          variant="outline"
                                          disabled={busy}
                                          onClick={() =>
                                            void onUpdateUser(u.id, {
                                              status: u.status === "ACTIVE" ? "DISABLED" : "ACTIVE",
                                            })
                                          }
                                        >
                                          {u.status === "ACTIVE" ? (
                                            <>
                                              <UserX className="size-3" aria-hidden="true" />
                                              <span>Disable</span>
                                            </>
                                          ) : (
                                            <>
                                              <UserCheck className="size-3" aria-hidden="true" />
                                              <span>Enable</span>
                                            </>
                                          )}
                                        </Button>
                                      </TooltipTrigger>
                                      <TooltipContent>
                                        {u.status === "ACTIVE"
                                          ? "Disable account"
                                          : "Re-enable account"}
                                      </TooltipContent>
                                    </Tooltip>
                                  )}
                                </>
                              )}
                              {onDeleteUser && !isSelf && (
                                <ConfirmAlertDialog
                                  trigger={
                                    <Button
                                      type="button"
                                      size="icon-sm"
                                      variant="outline"
                                      className="border-red-200 text-red-700 hover:bg-red-50 hover:text-red-800"
                                      disabled={busy}
                                      aria-label={`Delete user @${u.username}`}
                                    >
                                      <Trash2 className="size-3" aria-hidden="true" />
                                    </Button>
                                  }
                                  title={`Delete user @${u.username}?`}
                                  description="This permanently removes the user account and terminates their active Control Plane sessions."
                                  confirmLabel="Delete User"
                                  disabled={busy}
                                  onConfirm={() => onDeleteUser(u.id)}
                                />
                              )}
                            </div>
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Reset Password Dialog */}
      <Dialog
        open={Boolean(resetTarget && onUpdateUser)}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setResetTarget(null);
        }}
      >
        <DialogContent className="sm:max-w-md" aria-label="Reset User Password">
          <DialogHeader>
            <DialogTitle>Reset Password for @{resetTarget?.username}</DialogTitle>
            <DialogDescription>
              Assign a new temporary password. This also clears any brute-force lockout.
            </DialogDescription>
          </DialogHeader>
          <form
            className="flex flex-col gap-4"
            onSubmit={async (e) => {
              e.preventDefault();
              if (!resetTarget || !onUpdateUser) return;
              const ok = await onUpdateUser(resetTarget.id, {
                resetPassword: resetPasswordValue,
                mustChangePassword: resetMustChange,
              });
              if (ok) {
                setResetTarget(null);
                setResetPasswordValue("");
              }
            }}
          >
            <div className="grid gap-1.5">
              <Label htmlFor="reset-pw-input">New Password</Label>
              <Input
                id="reset-pw-input"
                type="password"
                autoComplete="new-password"
                value={resetPasswordValue}
                onChange={(e) => setResetPasswordValue(e.target.value)}
                placeholder="Minimum 8 characters"
                minLength={8}
                required
              />
            </div>
            <div className="flex items-center gap-2">
              <Checkbox
                id="reset-must-change-pw"
                checked={resetMustChange}
                onCheckedChange={(checked) => setResetMustChange(checked === true)}
              />
              <Label
                htmlFor="reset-must-change-pw"
                className="cursor-pointer font-normal text-muted-foreground"
              >
                Require password change on next sign-in
              </Label>
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setResetTarget(null)}>
                Cancel
              </Button>
              <Button type="submit" disabled={busy || resetPasswordValue.length < 8}>
                Reset Password
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Edit Teams Dialog */}
      <Dialog
        open={Boolean(editTeamsTarget && onUpdateUser)}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setEditTeamsTarget(null);
        }}
      >
        <DialogContent className="sm:max-w-md" aria-label="Edit User Teams">
          <DialogHeader>
            <DialogTitle>RBAC Teams for @{editTeamsTarget?.username}</DialogTitle>
            <DialogDescription>Select which RBAC teams this user belongs to.</DialogDescription>
          </DialogHeader>
          <form
            className="flex flex-col gap-4"
            onSubmit={async (e) => {
              e.preventDefault();
              if (!editTeamsTarget || !onUpdateUser) return;
              const ok = await onUpdateUser(editTeamsTarget.id, {
                teamIds: editTeamIds,
              });
              if (ok) {
                setEditTeamsTarget(null);
              }
            }}
          >
            <div className="flex flex-col gap-2.5 rounded-lg border bg-muted/30 p-3">
              {teams.map((t) => (
                <div key={t.id} className="flex items-center gap-2">
                  <Checkbox
                    id={`edit-team-${t.id}`}
                    checked={editTeamIds.includes(t.id)}
                    onCheckedChange={(checked) =>
                      setEditTeamIds((prev) =>
                        checked === true ? [...prev, t.id] : prev.filter((id) => id !== t.id)
                      )
                    }
                  />
                  <Label htmlFor={`edit-team-${t.id}`} className="cursor-pointer font-medium">
                    {t.name}
                  </Label>
                </div>
              ))}
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setEditTeamsTarget(null)}>
                Cancel
              </Button>
              <Button type="submit" disabled={busy || editTeamIds.length === 0}>
                Save Teams
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
