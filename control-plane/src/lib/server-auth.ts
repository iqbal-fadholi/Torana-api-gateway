import { cookies } from "next/headers";
import { resolveActorPrivileges } from "@/lib/rbac";
import { SESSION_COOKIE_NAME, verifySessionToken } from "@/lib/session-auth";
import {
  findUserByUsername,
  isSetupRequired,
  sanitizeUser,
  type PublicUser,
} from "@/lib/user-auth";

export type ServerAuthState =
  | { kind: "setup_required" }
  | { kind: "unauthenticated"; reason?: "missing" | "invalid" | "disabled" }
  | {
      kind: "authenticated";
      actor: string;
      user: PublicUser | null;
      teamId: string | null;
      privileges: string[];
      mustChangePassword: boolean;
    };

export async function getServerAuthState(): Promise<ServerAuthState> {
  const setupRequired = await isSetupRequired();
  if (setupRequired) {
    return { kind: "setup_required" };
  }

  const cookieStore = await cookies();
  const rawToken = cookieStore.get(SESSION_COOKIE_NAME)?.value;
  if (!rawToken) {
    return { kind: "unauthenticated", reason: "missing" };
  }

  const verified = verifySessionToken(rawToken);
  if (!verified) {
    return { kind: "unauthenticated", reason: "invalid" };
  }

  const dbUser = await findUserByUsername(verified.actor);
  if (!dbUser) {
    return { kind: "unauthenticated", reason: "invalid" };
  }
  if (dbUser.status !== "ACTIVE") {
    return { kind: "unauthenticated", reason: "disabled" };
  }

  const privileges = await resolveActorPrivileges(dbUser.username, verified.teamId);
  if (privileges.size === 0) {
    return { kind: "unauthenticated", reason: "disabled" };
  }

  return {
    kind: "authenticated",
    actor: dbUser.username,
    user: sanitizeUser(dbUser),
    teamId: verified.teamId,
    privileges: Array.from(privileges),
    mustChangePassword: dbUser.mustChangePassword,
  };
}
