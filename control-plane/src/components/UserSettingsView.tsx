"use client";

import { useState } from "react";
import { GitCompare, RotateCcw } from "lucide-react";
import type { DiffLine } from "@/lib/policy-designer-helpers";
import type {
  AuditLogRecord,
  EnvName,
  SessionInfoState,
  SnapshotRecord,
  TeamRecord,
} from "./types";

const PRIVILEGES = [
  "MANAGE_APIS",
  "MANAGE_POLICIES",
  "MANAGE_SECURITY",
  "MANAGE_PLANS",
  "VIEW_ANALYTICS",
];

interface SnapshotDiffResponse {
  from: { label: string; version: number | null };
  to: { label: string; version: number | null };
  summary: { added: number; removed: number; hasChanges: boolean };
  lines: DiffLine[];
}

interface UserSettingsViewProps {
  env: EnvName;
  activeActor: string;
  onChangeActor: (actor: string) => void;
  sessionInfo?: SessionInfoState | null;
  onLoginSession?: (input: { actorId: string; password: string }) => Promise<void>;
  onLogoutSession?: () => Promise<void>;
  teams: TeamRecord[];
  snapshots: SnapshotRecord[];
  auditLogs: AuditLogRecord[];
  busy: boolean;
  initialSubTab?: "teams" | "snapshots" | "audit";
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
  onChangeActor,
  sessionInfo,
  onLoginSession,
  onLogoutSession,
  teams,
  snapshots,
  auditLogs,
  busy,
  initialSubTab = "teams",
  onCreateTeam,
  onRollbackSnapshot,
  onLoadSnapshotDiff,
}: UserSettingsViewProps) {
  const [subTab, setSubTab] = useState<"teams" | "snapshots" | "audit">(initialSubTab);
  const [loginActor, setLoginActor] = useState(activeActor || "admin");
  const [loginPassword, setLoginPassword] = useState("");
  const [teamName, setTeamName] = useState("");
  const [teamMember, setTeamMember] = useState("");
  const [teamPrivs, setTeamPrivs] = useState<string[]>([
    "MANAGE_APIS",
    "MANAGE_POLICIES",
    "VIEW_ANALYTICS",
  ]);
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
          <h1>User Settings, RBAC & Snapshots</h1>
          <p>Manage team privileges, inspect published Data Plane snapshots, and review audit logs.</p>
        </div>
        <div className="gw-subtabs" style={{ marginBottom: 0 }}>
          <button
            type="button"
            className={`gw-subtab ${subTab === "teams" ? "active" : ""}`}
            onClick={() => setSubTab("teams")}
          >
            Teams & RBAC ({teams.length})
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

      {subTab === "teams" && (
        <div className="gw-grid-2">
          <section className="gw-card">
            <h2 className="gw-card-title">Control Plane Session & RBAC</h2>
            <div
              style={{
                paddingBottom: "14px",
                marginBottom: "14px",
                borderBottom: "1px solid var(--border)",
              }}
            >
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "8px" }}>
                <span style={{ fontSize: "0.84rem", fontWeight: 600 }}>
                  Session Mode:{" "}
                  <code>{sessionInfo?.mode ?? "dev-actor-header"}</code>
                </span>
                <span
                  className={`gw-badge ${sessionInfo?.authenticated ? "ok" : "warn"}`}
                >
                  {sessionInfo?.authenticated
                    ? `Signed in: ${sessionInfo.actor}`
                    : "Signed out"}
                </span>
              </div>

              {onLoginSession && (
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    await onLoginSession({ actorId: loginActor, password: loginPassword });
                    setLoginPassword("");
                  }}
                  style={{ display: "grid", gridTemplateColumns: "1fr 1fr auto", gap: "8px", alignItems: "end" }}
                >
                  <div className="gw-field" style={{ marginBottom: 0 }}>
                    <label>Actor ID</label>
                    <input
                      className="gw-input gw-mono"
                      value={loginActor}
                      onChange={(e) => setLoginActor(e.target.value)}
                      placeholder="admin"
                      required
                    />
                  </div>
                  <div className="gw-field" style={{ marginBottom: 0 }}>
                    <label>Password</label>
                    <input
                      type="password"
                      className="gw-input"
                      value={loginPassword}
                      onChange={(e) => setLoginPassword(e.target.value)}
                      placeholder="Control plane password"
                      required
                    />
                  </div>
                  <div style={{ display: "flex", gap: "6px" }}>
                    <button type="submit" className="gw-btn primary" disabled={busy}>
                      Sign In
                    </button>
                    {onLogoutSession && sessionInfo?.mode === "session" && (
                      <button
                        type="button"
                        className="gw-btn"
                        disabled={busy}
                        onClick={() => void onLogoutSession()}
                      >
                        Sign Out
                      </button>
                    )}
                  </div>
                </form>
              )}
            </div>

            {(sessionInfo?.devActorSwitcherEnabled ?? true) && (
              <div className="gw-field" style={{ paddingBottom: "14px", borderBottom: "1px solid var(--border)" }}>
                <label>Dev Actor Switcher (`x-actor-id`)</label>
                <input
                  className="gw-input gw-mono"
                  value={activeActor}
                  onChange={(e) => onChangeActor(e.target.value)}
                  placeholder="admin"
                />
                <div className="gw-field-hint">
                  Enabled only when <code>DEV_ACTOR_SWITCHER=true</code>. Switch actor ID to test RBAC enforcement (403 on restricted mutations).
                </div>
              </div>
            )}

            <h2 className="gw-card-title" style={{ marginTop: "14px" }}>
              Create RBAC Team
            </h2>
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
                <label>Member Actor ID (optional)</label>
                <input
                  className="gw-input gw-mono"
                  placeholder="dev-alice"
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
            <h2 className="gw-card-title">Teams & Privileges</h2>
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
    </div>
  );
}
