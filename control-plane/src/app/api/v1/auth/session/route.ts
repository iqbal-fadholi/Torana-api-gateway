import { NextResponse } from "next/server";
import { resolveActorPrivileges } from "@/lib/rbac";
import {
  isDevActorSwitcherEnabled,
  resolveRequestIdentity,
} from "@/lib/session-auth";

export async function GET(request: Request) {
  const devActorSwitcherEnabled = isDevActorSwitcherEnabled();
  const identity = resolveRequestIdentity(request);

  if (!identity.ok) {
    return NextResponse.json(
      {
        authenticated: false,
        mode: identity.reason,
        actor: null,
        privileges: [],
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
    teamId: identity.teamId,
    privileges: Array.from(privileges),
    devActorSwitcherEnabled,
  });
}
