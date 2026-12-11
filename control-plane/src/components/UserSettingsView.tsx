"use client";

import { useEffect, useState } from "react";
import {
  Eye,
  EyeOff,
  GitCompare,
  KeyRound,
  LockOpen,
  LogOut,
  RotateCcw,
  Shield,
  Trash2,
  UserCheck,
  UserPlus,
  UserX,
} from "lucide-react";
import type { DiffLine } from "@/lib/policy-designer-helpers";
import type {
  AuditLogRecord,
  EnvName,
  ManagedUserRecord,
  SessionInfoState,
  SnapshotRecord,
  TeamRecord,
  UserProfileRecord,
} from "./types";

const PRIVILEGES = [
  "MANAGE_APIS",
  "MANAGE_POLICIES",
  "MANAGE_SECURITY",
  "MANAGE_PLANS",
  "VIEW_ANALYTICS",
];

export type SettingsSubTab = "account" | "users" | "teams" | "snapshots" | "audit";

interface SnapshotDiffResponse {
  from: { label: string; version: number | null };
  to: { label: string; version: number | null };
  summary: { added: number; removed: number; hasChanges: boolean };
  lines: DiffLine[];
}

interface UserSettingsViewProps {
  env: EnvName;
  activeActor: string;
  currentUser?: UserProfileRecord | null;
  privileges?: string[];
  onChangeActor: (actor: string) => void;
  sessionInfo?: SessionInfoState | null;
  onLogoutSession?: () => Promise<void>;
  onChangeOwnPassword?: (input: {
    currentPassword: string;
    newPassword: string;
  }) => Promise<boolean>;
  users?: ManagedUserRecord[];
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
  teams: TeamRecord[];
  snapshots: SnapshotRecord[];
  auditLogs: AuditLogRecord[];
  busy: boolean;
  initialSubTab?: SettingsSubTab;
  onCreateTeam: (input: {
    name: string;
    privileges: string[];
    members: string[];
  }) => Promise<void>;
  onRollbackSnapshot?: (version: number) => Promise<void>;
  onLoadSnapshotDiff?: (
    fromVer: number | null,
    toTarget: number | "draft"
  ) => Promise<SnapshotDiffResponse | null>;
}

export default function UserSettingsView({
  env,
  activeActor,
  currentUser,
  privileges = [],
  onChangeActor,
  sessionInfo,
  onLogoutSession,
  onChangeOwnPassword,
  users = [],
  onCreateUser,
  onUpdateUser,
  onDeleteUser,
  teams,
  snapshots,
  auditLogs,
  busy,
  initialSubTab = "account",
  onCreateTeam,
  onRollbackSnapshot,
  onLoadSnapshotDiff,
}: UserSettingsViewProps) {
  const canManageSecurity = privileges.includes("MANAGE_SECURITY");
  const [subTab, setSubTab] = useState<SettingsSubTab>(initialSubTab);

  useEffect(() => {
    setSubTab(initialSubTab);
  }, [initialSubTab]);

  // Own password form
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmNewPassword, setConfirmNewPassword] = useState("");
  const [showOwnPw, setShowOwnPw] = useState(false);
  const [ownPwError, setOwnPwError] = useState<string | null>(null);

  // Create user form
  const [newDisplayName, setNewDisplayName] = useState("");
  const [newUsername, setNewUsername] = useState("");
  const [newEmail, setNewEmail] = useState("");
  const [newUserPassword, setNewUserPassword] = useState("");
  const [showNewUserPw, setShowNewUserPw] = useState(false);
  const [newUserTeamIds, setNewUserTeamIds] = useState<string[]>(() =>
    teams[0] ? [teams[0].id] : []
  );
  const [newUserMustChange, setNewUserMustChange] = useState(true);

  useEffect(() => {
    if (newUserTeamIds.length === 0 && teams.length > 0) {
      setNewUserTeamIds([teams[0].id]);
    }
  }, [newUserTeamIds.length, teams]);

  // Reset password modal state
  const [resetTarget, setResetTarget] = useState<ManagedUserRecord | null>(null);
  const [resetPasswordValue, setResetPasswordValue] = useState("");
  const [resetMustChange, setResetMustChange] = useState(true);

  // Edit teams modal state
  const [editTeamsTarget, setEditTeamsTarget] = useState<ManagedUserRecord | null>(null);
  const [editTeamIds, setEditTeamIds] = useState<string[]>([]);

  // Create team form
  const [teamName, setTeamName] = useState("");
  const [teamMember, setTeamMember] = useState("");
  const [teamPrivs, setTeamPrivs] = useState<string[]>([
    "MANAGE_APIS",
    "MANAGE_POLICIES",
    "VIEW_ANALYTICS",
  ]);

  // Snapshot viewer/diff
  const [selectedSnapshot, setSelectedSnapshot] = useState<SnapshotRecord | null>(
    snapshots[0] ?? null
  );
  const [snapshotMode, setSnapshotMode] = useState<"payload" | "diff">("payload");
  const [compareTarget, setCompareTarget] = useState<string>("draft");
  const [diffResult, setDiffResult] = useState<SnapshotDiffResponse | null>(null);
  const [diffLoading, setDiffLoading] = useState(false);

  async function handleInspectDiff(fromVer: number | null, nextTarget: string) {
    if (!onLoadSnapshotDiff) return;
    setDiffLoading(true);
    try {
      const targetArg: number | "draft" =
        nextTarget === "draft" ? "draft" : Number(nextTarget);
      const res = await onLoadSnapshotDiff(fromVer, targetArg);
      setDiffResult(res);
      setSnapshotMode("diff");
    } finally {
      setDiffLoading(false);
    }
  }

  return (
    <div className="gw-page">
      <div className="gw-page-header">
        <div>
          <h1>User Settings, RBAC &amp; Snapshots</h1>
          <p>
            Manage your account security, Control Plane users, RBAC teams, snapshots, and audit logs.
          </p>
        </div>
        <div className="gw-subtabs" style={{ marginBottom: 0 }}>
          <button
            type="button"
            className={`gw-subtab ${subTab === "account" ? "active" : ""}`}
            onClick={() => setSubTab("account")}
          >
            My Account
          </button>
          <button
            type="button"
            className={`gw-subtab ${subTab === "users" ? "active" : ""}`}
            onClick={() => setSubTab("users")}
          >
            Users ({users.length})
          </button>
          <button
            type="button"
            className={`gw-subtab ${subTab === "teams" ? "active" : ""}`}
            onClick={() => setSubTab("teams")}
          >
            Teams &amp; RBAC ({teams.length})
          </button>
          <button
            type="button"
            className={`gw-subtab ${subTab === "snapshots" ? "active" : ""}`}
            onClick={() => setSubTab("snapshots")}
          >
            Snapshots ({snapshots.length})
          </button>
          <button
            type="button"
            className={`gw-subtab ${subTab === "audit" ? "active" : ""}`}
            onClick={() => setSubTab("audit")}
          >
            Audit Trail ({auditLogs.length})
          </button>
        </div>
      </div>

      {subTab === "account" && (
        <div className="gw-grid-2">
          <section className="gw-card">
            <h2 className="gw-card-title">Signed-In Profile &amp; Session</h2>
            <div className="gw-account-summary">
              <div className="gw-account-row">
                <span className="gw-account-label">Display Name</span>
                <strong>{currentUser?.displayName ?? activeActor}</strong>
              </div>
              <div className="gw-account-row">
                <span className="gw-account-label">Username (Actor ID)</span>
                <code className="gw-mono">{currentUser?.username ?? activeActor}</code>
              </div>
              {currentUser?.email && (
                <div className="gw-account-row">
                  <span className="gw-account-label">Email</span>
                  <span>{currentUser.email}</span>
                </div>
              )}
              <div className="gw-account-row">
                <span className="gw-account-label">Session Mode</span>
                <span className="gw-badge ok">
                  {sessionInfo?.mode ?? "session"}
                </span>
              </div>
              {currentUser?.lastLoginAt && (
                <div className="gw-account-row">
                  <span className="gw-account-label">Last Sign In</span>
                  <span className="gw-mono" style={{ fontSize: "12px", color: "var(--text-muted)" }}>
                    {new Date(currentUser.lastLoginAt).toLocaleString()}
                  </span>
                </div>
              )}
              <div className="gw-account-row" style={{ alignItems: "flex-start" }}>
                <span className="gw-account-label">Privileges</span>
                <div style={{ display: "flex", flexWrap: "wrap", gap: "4px", justifyContent: "flex-end" }}>
                  {privileges.length === 0 ? (
                    <span className="gw-badge warn">None</span>
                  ) : (
                    privileges.map((priv) => (
                      <span key={priv} className="gw-badge">
                        {priv}
                      </span>
                    ))
                  )}
                </div>
              </div>
            </div>

            {onLogoutSession && (
              <div style={{ marginTop: "16px", paddingTop: "14px", borderTop: "1px solid var(--border)" }}>
                <button
                  type="button"
                  className="gw-btn danger"
                  disabled={busy}
                  onClick={() => void onLogoutSession()}
                >
                  <LogOut size={14} aria-hidden="true" />
                  <span>Sign Out of Control Plane</span>
                </button>
              </div>
            )}
          </section>

          <section className="gw-card">
            <h2 className="gw-card-title">Change Password</h2>
            <p className="gw-field-hint" style={{ marginTop: 0, marginBottom: "14px" }}>
              Update your personal Control Plane password. Passwords are stored with per-user salted <code>scrypt</code> hashes.
            </p>
            {ownPwError && (
              <div className="gw-auth-alert error" role="alert" style={{ marginBottom: "12px" }}>
                <span>{ownPwError}</span>
              </div>
            )}
            <form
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
              <div className="gw-field">
                <label>Current Password</label>
                <div className="gw-password-wrap">
                  <input
                    type={showOwnPw ? "text" : "password"}
                    className="gw-input gw-password-input"
                    value={currentPassword}
                    onChange={(e) => setCurrentPassword(e.target.value)}
                    placeholder="Enter current password"
                    required
                  />
                  <button
                    type="button"
                    className="gw-password-toggle"
                    onClick={() => setShowOwnPw((v) => !v)}
                    aria-label={showOwnPw ? "Hide passwords" : "Show passwords"}
                  >
                    {showOwnPw ? <EyeOff size={14} /> : <Eye size={14} />}
                  </button>
                </div>
              </div>
              <div className="gw-field">
                <label>New Password</label>
                <input
                  type={showOwnPw ? "text" : "password"}
                  className="gw-input"
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder="Minimum 8 characters"
                  minLength={8}
                  required
                />
              </div>
              <div className="gw-field">
                <label>Confirm New Password</label>
                <input
                  type={showOwnPw ? "text" : "password"}
                  className="gw-input"
                  value={confirmNewPassword}
                  onChange={(e) => setConfirmNewPassword(e.target.value)}
                  placeholder="Re-enter new password"
                  required
                />
              </div>
              <button
                type="submit"
                className="gw-btn dark"
                disabled={busy || !currentPassword || newPassword.length < 8}
              >
                <KeyRound size={14} aria-hidden="true" />
                <span>Update Password</span>
              </button>
            </form>
          </section>
        </div>
      )}

      {subTab === "users" && (
        !canManageSecurity ? (
          <section className="gw-card">
            <h2 className="gw-card-title">User Management</h2>
            <div className="gw-empty">
              Requires <code>MANAGE_SECURITY</code> privilege to view or manage Control Plane users.
            </div>
          </section>
        ) : (
          <div className="gw-grid-2" style={{ gridTemplateColumns: "minmax(320px, 0.9fr) minmax(420px, 1.4fr)" }}>
            <section className="gw-card">
              <h2 className="gw-card-title">Create Control Plane User</h2>
              <form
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
                <div className="gw-field">
                  <label>Full Name</label>
                  <input
                    className="gw-input"
                    placeholder="Alice Pratama"
                    value={newDisplayName}
                    onChange={(e) => setNewDisplayName(e.target.value)}
                    required
                  />
                </div>
                <div className="gw-grid-2">
                  <div className="gw-field">
                    <label>Username</label>
                    <input
                      className="gw-input gw-mono"
                      placeholder="alice"
                      value={newUsername}
                      onChange={(e) => setNewUsername(e.target.value)}
                      required
                    />
                  </div>
                  <div className="gw-field">
                    <label>Email</label>
                    <input
                      type="email"
                      className="gw-input"
                      placeholder="alice@company.com"
                      value={newEmail}
                      onChange={(e) => setNewEmail(e.target.value)}
                      required
                    />
                  </div>
                </div>
                <div className="gw-field">
                  <label>Initial / Temporary Password</label>
                  <div className="gw-password-wrap">
                    <input
                      type={showNewUserPw ? "text" : "password"}
                      className="gw-input gw-password-input"
                      placeholder="Minimum 8 characters"
                      value={newUserPassword}
                      onChange={(e) => setNewUserPassword(e.target.value)}
                      minLength={8}
                      required
                    />
                    <button
                      type="button"
                      className="gw-password-toggle"
                      onClick={() => setShowNewUserPw((v) => !v)}
                      aria-label={showNewUserPw ? "Hide password" : "Show password"}
                    >
                      {showNewUserPw ? <EyeOff size={14} /> : <Eye size={14} />}
                    </button>
                  </div>
                </div>

                <div className="gw-field">
                  <label>Assign RBAC Teams</label>
                  <div style={{ display: "flex", flexDirection: "column", gap: "6px", marginTop: "4px" }}>
                    {teams.map((t) => (
                      <label
                        key={t.id}
                        style={{
                          display: "inline-flex",
                          alignItems: "center",
                          gap: "8px",
                          fontSize: "13px",
                          fontWeight: 500,
                        }}
                      >
                        <input
                          type="checkbox"
                          checked={newUserTeamIds.includes(t.id)}
                          onChange={(e) =>
                            setNewUserTeamIds((prev) =>
                              e.target.checked
                                ? [...prev, t.id]
                                : prev.filter((id) => id !== t.id)
                            )
                          }
                        />
                        <span>{t.name}</span>
                        <span style={{ fontSize: "11px", color: "var(--text-muted)" }}>
                          ({t.privileges.length} privs)
                        </span>
                      </label>
                    ))}
                  </div>
                </div>

                <div className="gw-field">
                  <label className="gw-auth-checkbox">
                    <input
                      type="checkbox"
                      checked={newUserMustChange}
                      onChange={(e) => setNewUserMustChange(e.target.checked)}
                    />
                    <span>Require password change on first sign-in</span>
                  </label>
                </div>

                <button
                  type="submit"
                  className="gw-btn dark"
                  disabled={busy || newUserTeamIds.length === 0 || newUserPassword.length < 8}
                >
                  <UserPlus size={14} aria-hidden="true" />
                  <span>Create User</span>
                </button>
              </form>
            </section>

            <section className="gw-card">
              <h2 className="gw-card-title">Control Plane Users ({users.length})</h2>
              {users.length === 0 ? (
                <div className="gw-empty">No user accounts found.</div>
              ) : (
                <div className="gw-table-wrap">
                  <table className="gw-table">
                    <thead>
                      <tr>
                        <th>User</th>
                        <th>Teams</th>
                        <th>Status</th>
                        <th>Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {users.map((u) => {
                        const isLocked = Boolean(
                          u.lockedUntil && new Date(u.lockedUntil).getTime() > Date.now()
                        );
                        const isSelf = u.username === activeActor;
                        return (
                          <tr key={u.id}>
                            <td>
                              <strong>
                                {u.displayName}{" "}
                                {isSelf && <span className="gw-badge">You</span>}
                              </strong>
                              <div className="gw-mono" style={{ fontSize: "12px", color: "var(--text-muted)" }}>
                                @{u.username} · {u.email}
                              </div>
                            </td>
                            <td>
                              <div style={{ display: "flex", flexWrap: "wrap", gap: "4px" }}>
                                {u.teams.map((t) => (
                                  <span key={t.id} className="gw-badge">
                                    {t.name}
                                  </span>
                                ))}
                              </div>
                            </td>
                            <td>
                              <div style={{ display: "flex", flexWrap: "wrap", gap: "4px" }}>
                                <span
                                  className={`gw-badge ${u.status === "ACTIVE" ? "ok" : "err"}`}
                                >
                                  {u.status}
                                </span>
                                {isLocked && (
                                  <span className="gw-badge warn">LOCKED</span>
                                )}
                                {u.mustChangePassword && (
                                  <span className="gw-badge warn">Pw Reset Req</span>
                                )}
                              </div>
                            </td>
                            <td>
                              <div style={{ display: "flex", flexWrap: "wrap", gap: "4px" }}>
                                {onUpdateUser && (
                                  <>
                                    <button
                                      type="button"
                                      className="gw-btn sm"
                                      disabled={busy}
                                      title="Edit assigned RBAC teams"
                                      onClick={() => {
                                        setEditTeamsTarget(u);
                                        setEditTeamIds(u.teamIds);
                                      }}
                                    >
                                      <Shield size={12} aria-hidden="true" />
                                      Teams
                                    </button>
                                    <button
                                      type="button"
                                      className="gw-btn sm"
                                      disabled={busy}
                                      title="Reset user password"
                                      onClick={() => {
                                        setResetTarget(u);
                                        setResetPasswordValue("");
                                        setResetMustChange(true);
                                      }}
                                    >
                                      <KeyRound size={12} aria-hidden="true" />
                                      Reset Pw
                                    </button>
                                    {isLocked && (
                                      <button
                                        type="button"
                                        className="gw-btn sm"
                                        disabled={busy}
                                        title="Unlock brute-force lockout"
                                        onClick={() => void onUpdateUser(u.id, { unlock: true })}
                                      >
                                        <LockOpen size={12} aria-hidden="true" />
                                        Unlock
                                      </button>
                                    )}
                                    {!isSelf && (
                                      <button
                                        type="button"
                                        className="gw-btn sm"
                                        disabled={busy}
                                        title={
                                          u.status === "ACTIVE"
                                            ? "Disable account"
                                            : "Re-enable account"
                                        }
                                        onClick={() =>
                                          void onUpdateUser(u.id, {
                                            status:
                                              u.status === "ACTIVE" ? "DISABLED" : "ACTIVE",
                                          })
                                        }
                                      >
                                        {u.status === "ACTIVE" ? (
                                          <>
                                            <UserX size={12} aria-hidden="true" />
                                            Disable
                                          </>
                                        ) : (
                                          <>
                                            <UserCheck size={12} aria-hidden="true" />
                                            Enable
                                          </>
                                        )}
                                      </button>
                                    )}
                                  </>
                                )}
                                {onDeleteUser && !isSelf && (
                                  <button
                                    type="button"
                                    className="gw-btn sm danger"
                                    disabled={busy}
                                    title="Delete user"
                                    onClick={() => void onDeleteUser(u.id)}
                                  >
                                    <Trash2 size={12} aria-hidden="true" />
                                  </button>
                                )}
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          </div>
        )
      )}

      {subTab === "teams" && (
        <div className="gw-grid-2">
          <section className="gw-card">
            {(sessionInfo?.devActorSwitcherEnabled ?? false) && (
              <div className="gw-field" style={{ paddingBottom: "14px", borderBottom: "1px solid var(--border)" }}>
                <label>Dev Actor Switcher (`x-actor-id`)</label>
                <input
                  className="gw-input gw-mono"
                  value={activeActor}
                  onChange={(e) => onChangeActor(e.target.value)}
                  placeholder="admin"
                />
                <div className="gw-field-hint">
                  Active only when <code>DEV_ACTOR_SWITCHER=true</code> for local API RBAC testing.
                </div>
              </div>
            )}

            <h2 className="gw-card-title">Create RBAC Team</h2>
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                await onCreateTeam({
                  name: teamName,
                  privileges: teamPrivs,
                  members: teamMember.trim() ? [teamMember.trim()] : [],
                });
                setTeamName("");
                setTeamMember("");
              }}
            >
              <div className="gw-field">
                <label>Team Name</label>
                <input
                  className="gw-input"
                  placeholder="API Platform Engineers"
                  value={teamName}
                  onChange={(e) => setTeamName(e.target.value)}
                  required
                />
              </div>
              <div className="gw-field">
                <label>Member Username / Actor ID (optional)</label>
                <input
                  className="gw-input gw-mono"
                  placeholder="alice"
                  value={teamMember}
                  onChange={(e) => setTeamMember(e.target.value)}
                />
              </div>
              <div className="gw-field">
                <label>Functional Privileges</label>
                <div style={{ display: "flex", flexWrap: "wrap", gap: "10px", marginTop: "4px" }}>
                  {PRIVILEGES.map((priv) => (
                    <label
                      key={priv}
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        gap: "5px",
                        fontSize: "12px",
                        fontWeight: 500,
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={teamPrivs.includes(priv)}
                        onChange={(e) =>
                          setTeamPrivs((prev) =>
                            e.target.checked
                              ? [...prev, priv]
                              : prev.filter((p) => p !== priv)
                          )
                        }
                      />
                      {priv}
                    </label>
                  ))}
                </div>
              </div>
              <button type="submit" className="gw-btn dark" disabled={busy}>
                Save Team
              </button>
            </form>
          </section>

          <section className="gw-card">
            <h2 className="gw-card-title">Teams &amp; Privileges</h2>
            {teams.length === 0 ? (
              <div className="gw-empty">No RBAC teams found.</div>
            ) : (
              <div className="gw-table-wrap">
                <table className="gw-table">
                  <thead>
                    <tr>
                      <th>Team</th>
                      <th>Privileges</th>
                      <th>Members</th>
                    </tr>
                  </thead>
                  <tbody>
                    {teams.map((t) => (
                      <tr key={t.id}>
                        <td>
                          <strong>{t.name}</strong>
                          <div className="gw-mono" style={{ color: "var(--text-muted)" }}>
                            {t.id}
                          </div>
                        </td>
                        <td>
                          <div style={{ display: "flex", flexWrap: "wrap", gap: "4px" }}>
                            {t.privileges.map((p) => (
                              <span key={p} className="gw-badge">
                                {p}
                              </span>
                            ))}
                          </div>
                        </td>
                        <td className="gw-mono">{t.members.join(", ") || "-"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      )}

      {subTab === "snapshots" && (
        <div className="gw-grid-2">
          <section className="gw-card">
            <h2 className="gw-card-title">Published Config Snapshots</h2>
            {snapshots.length === 0 ? (
              <div className="gw-empty">No snapshots published yet.</div>
            ) : (
              <div className="gw-table-wrap">
                <table className="gw-table">
                  <thead>
                    <tr>
                      <th>Version</th>
                      <th>Published By</th>
                      <th>SHA-256 Checksum</th>
                      <th>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {snapshots.map((snap) => (
                      <tr
                        key={snap.version}
                        className={`clickable ${selectedSnapshot?.version === snap.version ? "selected" : ""}`}
                        onClick={() => {
                          setSelectedSnapshot(snap);
                          if (snapshotMode === "diff") {
                            void handleInspectDiff(snap.version, compareTarget);
                          }
                        }}
                      >
                        <td>
                          <span className="gw-badge ok">v{snap.version}</span>
                        </td>
                        <td>{snap.publishedBy}</td>
                        <td className="gw-mono">{snap.checksumSha256.slice(0, 18)}...</td>
                        <td onClick={(e) => e.stopPropagation()}>
                          <div style={{ display: "flex", gap: "6px" }}>
                            {onLoadSnapshotDiff && (
                              <button
                                type="button"
                                className="gw-btn sm"
                                disabled={busy || diffLoading}
                                onClick={() => {
                                  setSelectedSnapshot(snap);
                                  void handleInspectDiff(snap.version, compareTarget);
                                }}
                              >
                                <GitCompare size={12} strokeWidth={2} aria-hidden="true" />
                                Diff
                              </button>
                            )}
                            {onRollbackSnapshot && (
                              <button
                                type="button"
                                className="gw-btn sm"
                                disabled={busy}
                                onClick={() => void onRollbackSnapshot(snap.version)}
                              >
                                <RotateCcw size={12} strokeWidth={2} aria-hidden="true" />
                                Rollback
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section className="gw-card">
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: "8px",
                marginBottom: "10px",
              }}
            >
              <h2 className="gw-card-title" style={{ marginBottom: 0 }}>
                {snapshotMode === "diff"
                  ? `Snapshot Diff (${diffResult ? `${diffResult.from.label} -> ${diffResult.to.label}` : env})`
                  : selectedSnapshot
                    ? `Snapshot v${selectedSnapshot.version} Payload`
                    : "Snapshot Payload"}
              </h2>
              <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                {onLoadSnapshotDiff && snapshots.length > 0 && (
                  <select
                    aria-label="Compare Target"
                    className="gw-select"
                    style={{ padding: "4px 8px", fontSize: "12px" }}
                    value={compareTarget}
                    onChange={(e) => {
                      const next = e.target.value;
                      setCompareTarget(next);
                      const fromVer = selectedSnapshot?.version ?? snapshots[0]?.version ?? null;
                      void handleInspectDiff(fromVer, next);
                    }}
                  >
                    <option value="draft">Draft ({env})</option>
                    {snapshots.map((s) => (
                      <option key={s.version} value={String(s.version)}>
                        v{s.version}
                      </option>
                    ))}
                  </select>
                )}
                <button
                  type="button"
                  className={`gw-btn sm ${snapshotMode === "payload" ? "dark" : ""}`}
                  onClick={() => setSnapshotMode("payload")}
                >
                  Payload
                </button>
                {onLoadSnapshotDiff && (
                  <button
                    type="button"
                    className={`gw-btn sm ${snapshotMode === "diff" ? "dark" : ""}`}
                    disabled={diffLoading}
                    onClick={() => {
                      const fromVer = selectedSnapshot?.version ?? snapshots[0]?.version ?? null;
                      void handleInspectDiff(fromVer, compareTarget);
                    }}
                  >
                    {diffLoading ? "Diffing..." : "Diff"}
                  </button>
                )}
              </div>
            </div>

            {snapshotMode === "diff" ? (
              diffResult ? (
                diffResult.summary.hasChanges ? (
                  <>
                    <div className="gw-field-hint" style={{ marginBottom: "8px" }}>
                      +{diffResult.summary.added} added / -{diffResult.summary.removed} removed
                    </div>
                    <div className="gw-diff-view" style={{ maxHeight: "430px", overflowY: "auto" }}>
                      {diffResult.lines.map((entry, idx) => (
                        <div key={idx} className={`gw-diff-line ${entry.kind}`}>
                          <span className="gw-diff-marker">
                            {entry.kind === "add" ? "+" : entry.kind === "remove" ? "-" : " "}
                          </span>
                          <span className="gw-diff-code">{entry.text}</span>
                        </div>
                      ))}
                    </div>
                  </>
                ) : (
                  <div className="gw-diff-empty">No differences between selected versions.</div>
                )
              ) : (
                <div className="gw-empty">Click Diff to compare versions or draft changes.</div>
              )
            ) : selectedSnapshot ? (
              <pre className="gw-pre">
                {JSON.stringify(selectedSnapshot.payloadJson, null, 2)}
              </pre>
            ) : (
              <div className="gw-empty">Select a snapshot version to inspect its compiled JSON.</div>
            )}
          </section>
        </div>
      )}

      {subTab === "audit" && (
        <section className="gw-card">
          <h2 className="gw-card-title">Control Plane Audit Trail</h2>
          {auditLogs.length === 0 ? (
            <div className="gw-empty">No audit log events recorded yet.</div>
          ) : (
            <div className="gw-table-wrap">
              <table className="gw-table">
                <thead>
                  <tr>
                    <th>Actor</th>
                    <th>Action</th>
                    <th>Resource</th>
                    <th>Timestamp</th>
                  </tr>
                </thead>
                <tbody>
                  {auditLogs.map((log) => (
                    <tr key={log.id}>
                      <td>{log.actor}</td>
                      <td>
                        <span className="gw-badge">{log.action}</span>
                      </td>
                      <td className="gw-mono">
                        {log.resourceType}:{log.resourceId}
                      </td>
                      <td className="gw-mono" style={{ color: "var(--text-muted)" }}>
                        {new Date(log.createdAt).toLocaleString()}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {resetTarget && onUpdateUser && (
        <div className="gw-modal-backdrop" role="dialog" aria-modal="true" aria-label="Reset User Password">
          <div className="gw-modal" style={{ maxWidth: "440px" }}>
            <div className="gw-modal-header">
              <div>
                <h2>Reset Password for @{resetTarget.username}</h2>
                <p className="gw-field-hint">
                  Assign a new temporary password. This also clears any brute-force lockout.
                </p>
              </div>
              <button
                type="button"
                className="gw-icon-btn"
                onClick={() => setResetTarget(null)}
                aria-label="Close"
              >
                ×
              </button>
            </div>
            <form
              onSubmit={async (e) => {
                e.preventDefault();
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
              <div className="gw-field">
                <label>New Password</label>
                <input
                  type="password"
                  className="gw-input"
                  value={resetPasswordValue}
                  onChange={(e) => setResetPasswordValue(e.target.value)}
                  placeholder="Minimum 8 characters"
                  minLength={8}
                  required
                />
              </div>
              <div className="gw-field">
                <label className="gw-auth-checkbox">
                  <input
                    type="checkbox"
                    checked={resetMustChange}
                    onChange={(e) => setResetMustChange(e.target.checked)}
                  />
                  <span>Require password change on next sign-in</span>
                </label>
              </div>
              <div className="gw-modal-footer">
                <button
                  type="button"
                  className="gw-btn"
                  onClick={() => setResetTarget(null)}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="gw-btn dark"
                  disabled={busy || resetPasswordValue.length < 8}
                >
                  Reset Password
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {editTeamsTarget && onUpdateUser && (
        <div className="gw-modal-backdrop" role="dialog" aria-modal="true" aria-label="Edit User Teams">
          <div className="gw-modal" style={{ maxWidth: "440px" }}>
            <div className="gw-modal-header">
              <div>
                <h2>RBAC Teams for @{editTeamsTarget.username}</h2>
                <p className="gw-field-hint">
                  Select which RBAC teams this user belongs to.
                </p>
              </div>
              <button
                type="button"
                className="gw-icon-btn"
                onClick={() => setEditTeamsTarget(null)}
                aria-label="Close"
              >
                ×
              </button>
            </div>
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                const ok = await onUpdateUser(editTeamsTarget.id, {
                  teamIds: editTeamIds,
                });
                if (ok) {
                  setEditTeamsTarget(null);
                }
              }}
            >
              <div className="gw-field">
                <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
                  {teams.map((t) => (
                    <label
                      key={t.id}
                      style={{ display: "inline-flex", alignItems: "center", gap: "8px", fontSize: "13px" }}
                    >
                      <input
                        type="checkbox"
                        checked={editTeamIds.includes(t.id)}
                        onChange={(e) =>
                          setEditTeamIds((prev) =>
                            e.target.checked
                              ? [...prev, t.id]
                              : prev.filter((id) => id !== t.id)
                          )
                        }
                      />
                      <span>{t.name}</span>
                    </label>
                  ))}
                </div>
              </div>
              <div className="gw-modal-footer">
                <button
                  type="button"
                  className="gw-btn"
                  onClick={() => setEditTeamsTarget(null)}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="gw-btn dark"
                  disabled={busy || editTeamIds.length === 0}
                >
                  Save Teams
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
