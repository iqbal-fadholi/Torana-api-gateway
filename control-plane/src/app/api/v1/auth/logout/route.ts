import { NextResponse } from "next/server";
import { recordAuditLog } from "@/lib/api-helpers";
import { SESSION_COOKIE_NAME, resolveRequestIdentity } from "@/lib/session-auth";
import { shouldUseSecureCookie } from "@/lib/user-auth";

export async function POST(request: Request) {
  if (request) {
    try {
      const identity = resolveRequestIdentity(request);
      if (identity.ok && identity.mode === "session") {
        await recordAuditLog({
          actor: identity.actor,
          teamId: identity.teamId,
          action: "LOGOUT_SESSION",
          resourceType: "control_plane_session",
          resourceId: identity.actor,
        });
      }
    } catch {
      // Never block logout on audit log error
    }
  }

  const response = NextResponse.json({ authenticated: false });
  response.cookies.set(SESSION_COOKIE_NAME, "", {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    secure: shouldUseSecureCookie(request),
    maxAge: 0,
  });
  return response;
}
