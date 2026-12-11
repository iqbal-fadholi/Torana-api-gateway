import { and, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { ensureDatabaseSchema, getDb, teamMembers, teams } from "@/db";
import { resolveRequestIdentity } from "@/lib/session-auth";
import { findUserByUsername } from "@/lib/user-auth";

export const ALL_FUNCTIONAL_PRIVILEGES = [
  "MANAGE_APIS",
  "MANAGE_POLICIES",
  "MANAGE_SECURITY",
  "MANAGE_PLANS",
  "VIEW_ANALYTICS",
] as const;

export type FunctionalPrivilege = (typeof ALL_FUNCTIONAL_PRIVILEGES)[number];

export function isSecuritySensitivePolicy(input: {
  stage?: number;
  policyType?: string;
}): boolean {
  if (input.stage === 1) return true;
  const pt = (input.policyType ?? "").toUpperCase();
  return pt.includes("THREAT") || pt.includes("IP_DENY");
}

export async function resolveActorPrivileges(
  actor: string,
  requestedTeamId: string | null
): Promise<Set<FunctionalPrivilege>> {
  await ensureDatabaseSchema();
  const db = getDb();
  const privileges = new Set<FunctionalPrivilege>();

  if (requestedTeamId) {
    const [team] = await db
      .select()
      .from(teams)
      .where(eq(teams.id, requestedTeamId))
      .limit(1);
    if (!team) {
      return privileges;
    }

    // When explicit x-actor-id is also supplied, require membership unless it matches team creator/member
    const explicitNonAdminActor = actor !== "admin";
    if (explicitNonAdminActor) {
      const [membership] = await db
        .select()
        .from(teamMembers)
        .where(
          and(
            eq(teamMembers.teamId, requestedTeamId),
            eq(teamMembers.actorId, actor)
          )
        )
        .limit(1);
      if (!membership) {
        return privileges;
      }
    }

    for (const priv of team.privileges) {
      if (ALL_FUNCTIONAL_PRIVILEGES.includes(priv as FunctionalPrivilege)) {
        privileges.add(priv as FunctionalPrivilege);
      }
    }
    return privileges;
  }

  const memberships = await db
    .select({
      privileges: teams.privileges,
    })
    .from(teamMembers)
    .innerJoin(teams, eq(teamMembers.teamId, teams.id))
    .where(eq(teamMembers.actorId, actor));

  for (const row of memberships) {
    for (const priv of row.privileges) {
      if (ALL_FUNCTIONAL_PRIVILEGES.includes(priv as FunctionalPrivilege)) {
        privileges.add(priv as FunctionalPrivilege);
      }
    }
  }
  return privileges;
}

export async function requirePrivilege(
  request: Request,
  required: FunctionalPrivilege | readonly FunctionalPrivilege[]
): Promise<
  | {
      ok: true;
      actor: string;
      teamId: string | null;
      privileges: Set<FunctionalPrivilege>;
    }
  | { ok: false; response: NextResponse }
> {
  const identity = resolveRequestIdentity(request);
  if (!identity.ok) {
    return {
      ok: false,
      response: NextResponse.json(
        {
          error:
            identity.reason === "invalid_token"
              ? "Unauthorized: invalid or expired Control Plane session token"
              : "Unauthorized: Control Plane login required (DEV_ACTOR_SWITCHER is disabled)",
        },
        { status: 401 }
      ),
    };
  }

  const { actor, teamId } = identity;

  if (identity.mode === "session") {
    const dbUser = await findUserByUsername(actor);
    if (dbUser && dbUser.status !== "ACTIVE") {
      return {
        ok: false,
        response: NextResponse.json(
          { error: "Unauthorized: Control Plane user account is disabled" },
          { status: 401 }
        ),
      };
    }
  }

  const requiredList = Array.isArray(required) ? required : [required];
  const privileges = await resolveActorPrivileges(actor, teamId);

  const authorized = requiredList.some((priv) => privileges.has(priv));
  if (!authorized) {
    return {
      ok: false,
      response: NextResponse.json(
        {
          error: `Forbidden: missing required privilege (${requiredList.join(" | ")})`,
          actor,
          requiredPrivileges: requiredList,
        },
        { status: 403 }
      ),
    };
  }

  return { ok: true, actor, teamId, privileges };
}
