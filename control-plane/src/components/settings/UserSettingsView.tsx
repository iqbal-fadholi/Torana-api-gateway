"use client";

import { useEffect, useState } from "react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type {
  AuditLogRecord,
  EnvName,
  ManagedUserRecord,
  SessionInfoState,
  SnapshotRecord,
  TeamRecord,
  UserProfileRecord,
} from "../types";
import { AccountTab } from "./AccountTab";
import { AuditTab } from "./AuditTab";
import { SnapshotsTab, type SnapshotDiffResponse } from "./SnapshotsTab";
import { TeamsTab } from "./TeamsTab";
import { UsersTab } from "./UsersTab";

export type SettingsSubTab = "account" | "users" | "teams" | "snapshots" | "audit";

export interface UserSettingsViewProps {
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

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-6 p-6">
      <Tabs
        value={subTab}
        onValueChange={(v) => setSubTab(v as SettingsSubTab)}
        className="gap-6"
      >
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex flex-col gap-1">
            <h1 className="text-xl font-semibold tracking-tight text-foreground">
              User Settings, RBAC &amp; Snapshots
            </h1>
            <p className="text-xs text-muted-foreground">
              Manage your account security, Control Plane users, RBAC teams, snapshots, and audit
              logs.
            </p>
          </div>
          <TabsList className="flex-wrap h-auto">
            <TabsTrigger value="account">My Account</TabsTrigger>
            <TabsTrigger value="users">Users ({users.length})</TabsTrigger>
            <TabsTrigger value="teams">Teams &amp; RBAC ({teams.length})</TabsTrigger>
            <TabsTrigger value="snapshots">Snapshots ({snapshots.length})</TabsTrigger>
            <TabsTrigger value="audit">Audit Trail ({auditLogs.length})</TabsTrigger>
          </TabsList>
        </div>

        <TabsContent value="account" className="mt-0">
          <AccountTab
            activeActor={activeActor}
            currentUser={currentUser}
            privileges={privileges}
            sessionInfo={sessionInfo}
            busy={busy}
            onLogoutSession={onLogoutSession}
            onChangeOwnPassword={onChangeOwnPassword}
          />
        </TabsContent>

        <TabsContent value="users" className="mt-0">
          <UsersTab
            canManageSecurity={canManageSecurity}
            activeActor={activeActor}
            users={users}
            teams={teams}
            busy={busy}
            onCreateUser={onCreateUser}
            onUpdateUser={onUpdateUser}
            onDeleteUser={onDeleteUser}
          />
        </TabsContent>

        <TabsContent value="teams" className="mt-0">
          <TeamsTab
            activeActor={activeActor}
            onChangeActor={onChangeActor}
            sessionInfo={sessionInfo}
            teams={teams}
            busy={busy}
            onCreateTeam={onCreateTeam}
          />
        </TabsContent>

        <TabsContent value="snapshots" className="mt-0">
          <SnapshotsTab
            env={env}
            snapshots={snapshots}
            busy={busy}
            onRollbackSnapshot={onRollbackSnapshot}
            onLoadSnapshotDiff={onLoadSnapshotDiff}
          />
        </TabsContent>

        <TabsContent value="audit" className="mt-0">
          <AuditTab auditLogs={auditLogs} />
        </TabsContent>
      </Tabs>
    </div>
  );
}
