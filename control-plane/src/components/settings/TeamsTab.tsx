"use client";

import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type { SessionInfoState, TeamRecord } from "../types";

const PRIVILEGES = [
  "MANAGE_APIS",
  "MANAGE_POLICIES",
  "MANAGE_SECURITY",
  "MANAGE_PLANS",
  "VIEW_ANALYTICS",
];

interface TeamsTabProps {
  activeActor: string;
  onChangeActor: (actor: string) => void;
  sessionInfo?: SessionInfoState | null;
  teams: TeamRecord[];
  busy: boolean;
  onCreateTeam: (input: {
    name: string;
    privileges: string[];
    members: string[];
  }) => Promise<void>;
}

export function TeamsTab({
  activeActor,
  onChangeActor,
  sessionInfo,
  teams,
  busy,
  onCreateTeam,
}: TeamsTabProps) {
  const [teamName, setTeamName] = useState("");
  const [teamMember, setTeamMember] = useState("");
  const [teamPrivs, setTeamPrivs] = useState<string[]>([
    "MANAGE_APIS",
    "MANAGE_POLICIES",
    "VIEW_ANALYTICS",
  ]);

  return (
    <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
      <Card>
        <CardHeader>
          <CardTitle className="text-sm">Create RBAC Team</CardTitle>
          <CardDescription>
            Group functional privileges and assign team members for least-privilege control.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-5">
          {(sessionInfo?.devActorSwitcherEnabled ?? false) && (
            <>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="dev-actor-switcher">
                  <span>Dev Actor Switcher</span>
                  <code className="rounded bg-muted px-1 py-0.5 font-mono text-[11px]">x-actor-id</code>
                </Label>
                <Input
                  id="dev-actor-switcher"
                  className="font-mono"
                  value={activeActor}
                  onChange={(e) => onChangeActor(e.target.value)}
                  placeholder="admin"
                />
                <span className="text-[11px] text-muted-foreground">
                  Active only when <code className="font-mono">DEV_ACTOR_SWITCHER=true</code> for
                  local API RBAC testing.
                </span>
              </div>
              <Separator />
            </>
          )}

          <form
            className="flex flex-col gap-3.5"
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
            <div className="grid gap-1.5">
              <Label htmlFor="team-name">Team Name</Label>
              <Input
                id="team-name"
                placeholder="API Platform Engineers"
                value={teamName}
                onChange={(e) => setTeamName(e.target.value)}
                required
              />
            </div>

            <div className="grid gap-1.5">
              <Label htmlFor="team-member">Member Username / Actor ID (optional)</Label>
              <Input
                id="team-member"
                className="font-mono"
                placeholder="alice"
                value={teamMember}
                onChange={(e) => setTeamMember(e.target.value)}
              />
            </div>

            <div className="grid gap-2">
              <Label>Functional Privileges</Label>
              <div className="flex flex-wrap gap-3 rounded-lg border bg-muted/30 p-3">
                {PRIVILEGES.map((priv) => (
                  <div key={priv} className="flex items-center gap-2">
                    <Checkbox
                      id={`team-priv-${priv}`}
                      checked={teamPrivs.includes(priv)}
                      onCheckedChange={(checked) =>
                        setTeamPrivs((prev) =>
                          checked === true ? [...prev, priv] : prev.filter((p) => p !== priv)
                        )
                      }
                    />
                    <Label
                      htmlFor={`team-priv-${priv}`}
                      className="cursor-pointer font-mono font-normal"
                    >
                      {priv}
                    </Label>
                  </div>
                ))}
              </div>
            </div>

            <Button type="submit" size="sm" className="w-fit" disabled={busy}>
              Save Team
            </Button>
          </form>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-sm">Teams &amp; Privileges</CardTitle>
          <CardDescription>
            All RBAC teams enforcing access on{" "}
            <code className="font-mono">/api/v1/*</code> routes.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {teams.length === 0 ? (
            <div className="rounded-lg border border-dashed py-10 text-center text-xs text-muted-foreground">
              No RBAC teams found.
            </div>
          ) : (
            <div className="rounded-md border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Team</TableHead>
                    <TableHead>Privileges</TableHead>
                    <TableHead>Members</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {teams.map((t) => (
                    <TableRow key={t.id}>
                      <TableCell>
                        <div className="font-semibold text-foreground">{t.name}</div>
                        <div className="font-mono text-[11px] text-muted-foreground">{t.id}</div>
                      </TableCell>
                      <TableCell>
                        <div className="flex flex-wrap gap-1">
                          {t.privileges.map((p) => (
                            <Badge key={p} variant="secondary" className="font-mono text-[10px]">
                              {p}
                            </Badge>
                          ))}
                        </div>
                      </TableCell>
                      <TableCell className="font-mono">{t.members.join(", ") || "-"}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
