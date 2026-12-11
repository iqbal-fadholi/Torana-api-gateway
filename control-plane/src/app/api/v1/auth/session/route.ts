import { NextResponse } from "next/server";
import { resolveActorPrivileges } from "@/lib/rbac";
import {
  isDevActorSwitcherEnabled,
  resolveRequestIdentity,
} from "@/lib/session-auth";
import {
  findUserByUsername,
  isSetupRequired,
  sanitizeUser,
} from "@/lib/user-auth";

export async function GET(request: Request) {
  const devActorSwitcherEnabled = isDevActorSwitcherEnabled();
  const setupRequired = await isSetupRequired();
  const identity = resolveRequestIdentity(request);

  if (!identity.ok) {
    return NextResponse.json(
      {
        authenticated: false,
        mode: identity.reason,
        actor: null,
        user: null,
        privileges: [],
        mustChangePassword: false,
        setupRequired,
        devActorSwitcherEnabled,
      },
      { status: 200 }
    );
  }

  const dbUser = await findUserByUsername(identity.actor);
  if (identity.mode === "session" && dbUser && dbUser.status !== "ACTIVE") {
    return NextResponse.json(
      {
        authenticated: false,
        mode: "disabled",
        actor: null,
        user: null,
        privileges: [],
        mustChangePassword: false,
        setupRequired,
        devActorSwitcherEnabled,
      },
      { status: 200 }
    );
  }

  const privileges = await resolveActorPrivileges(
    identity.actor,
    identity.teamId
  );

  return NextResponse.json({
    authenticated: true,
    mode: identity.mode,
    actor: identity.actor,
    user: dbUser ? sanitizeUser(dbUser) : null,
    teamId: identity.teamId,
    privileges: Array.from(privileges),
    mustChangePassword: dbUser?.mustChangePassword ?? false,
    setupRequired,
    devActorSwitcherEnabled,
  });
}
