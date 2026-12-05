import { NextResponse } from "next/server";
import { z } from "zod";
import { parseJsonBody, recordAuditLog } from "@/lib/api-helpers";
import { resolveActorPrivileges } from "@/lib/rbac";
import {
  SESSION_COOKIE_NAME,
  createSessionToken,
  verifyControlPlanePassword,
} from "@/lib/session-auth";

const loginSchema = z.object({
  actorId: z.string().min(1).default("admin"),
  password: z.string().min(1),
  teamId: z.string().min(1).nullable().optional(),
  ttlSecs: z.number().int().min(60).max(604800).optional(),
});

export async function POST(request: Request) {
  const parsed = await parseJsonBody(request, loginSchema);
  if (!parsed.ok) return parsed.response;

  if (!verifyControlPlanePassword(parsed.data.password)) {
    return NextResponse.json(
      { error: "Invalid Control Plane credentials" },
      { status: 401 }
    );
  }

  const actorId = parsed.data.actorId ?? "admin";
  const teamId = parsed.data.teamId ?? null;

  const privileges = await resolveActorPrivileges(actorId, teamId);
  if (privileges.size === 0) {
    return NextResponse.json(
      { error: `Actor '${actorId}' has no active team privileges` },
      { status: 403 }
    );
  }

  const { token, expiresAt } = createSessionToken({
    actor: actorId,
    teamId,
    ttlSecs: parsed.data.ttlSecs,
  });

  await recordAuditLog({
    actor: actorId,
    teamId,
    action: "LOGIN_SESSION",
    resourceType: "control_plane_session",
    resourceId: actorId,
    details: { expiresAt },
  });

  const response = NextResponse.json({
    authenticated: true,
    actor: actorId,
    teamId,
    privileges: Array.from(privileges),
    token,
    expiresAt,
  });

  response.cookies.set(SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    secure: process.env.NODE_ENV === "production",
    maxAge: parsed.data.ttlSecs ?? 86400,
  });

  return response;
}
