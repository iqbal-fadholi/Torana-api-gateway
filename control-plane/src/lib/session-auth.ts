import crypto from "node:crypto";
import { getActorFromRequest } from "@/lib/api-helpers";

export const SESSION_COOKIE_NAME = "gw_session";
const DEFAULT_DEV_SESSION_SECRET = "gateway-control-plane-dev-session-secret";
const DEFAULT_SESSION_TTL_SECS = 60 * 60 * 24;

export interface SessionTokenPayload {
  sub: string;
  uid?: string | null;
  teamId?: string | null;
  iat: number;
  exp: number;
}

function getSessionSigningKey(): Buffer {
  const raw =
    process.env.CONTROL_PLANE_SESSION_SECRET?.trim() ||
    process.env.ALIAS_ENCRYPTION_KEY?.trim() ||
    DEFAULT_DEV_SESSION_SECRET;
  return crypto.createHash("sha256").update(raw, "utf8").digest();
}

export function isDevActorSwitcherEnabled(): boolean {
  const explicit = process.env.DEV_ACTOR_SWITCHER?.trim().toLowerCase();
  if (explicit === "true" || explicit === "1") return true;
  if (explicit === "false" || explicit === "0") return false;
  return process.env.NODE_ENV !== "production";
}

export function createSessionToken(params: {
  actor: string;
  uid?: string | null;
  teamId?: string | null;
  ttlSecs?: number;
}): { token: string; expiresAt: string; payload: SessionTokenPayload } {
  const now = Math.floor(Date.now() / 1000);
  const ttl = Math.max(60, params.ttlSecs ?? DEFAULT_SESSION_TTL_SECS);
  const payload: SessionTokenPayload = {
    sub: params.actor,
    uid: params.uid ?? null,
    teamId: params.teamId ?? null,
    iat: now,
    exp: now + ttl,
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload), "utf8").toString(
    "base64url"
  );
  const sig = crypto
    .createHmac("sha256", getSessionSigningKey())
    .update(payloadB64)
    .digest("base64url");

  return {
    token: `gw_sess_v1.${payloadB64}.${sig}`,
    expiresAt: new Date(payload.exp * 1000).toISOString(),
    payload,
  };
}

export function verifySessionToken(
  token: string
): { actor: string; teamId: string | null; payload: SessionTokenPayload } | null {
  const parts = token.trim().split(".");
  if (parts.length !== 3 || parts[0] !== "gw_sess_v1") {
    return null;
  }
  const [, payloadB64, providedSig] = parts;
  if (!payloadB64 || !providedSig) return null;

  const expectedSig = crypto
    .createHmac("sha256", getSessionSigningKey())
    .update(payloadB64)
    .digest("base64url");

  const providedBuf = Buffer.from(providedSig, "utf8");
  const expectedBuf = Buffer.from(expectedSig, "utf8");
  if (
    providedBuf.length !== expectedBuf.length ||
    !crypto.timingSafeEqual(providedBuf, expectedBuf)
  ) {
    return null;
  }

  try {
    const parsed = JSON.parse(
      Buffer.from(payloadB64, "base64url").toString("utf8")
    ) as Partial<SessionTokenPayload>;
    if (
      typeof parsed.sub !== "string" ||
      parsed.sub.trim().length === 0 ||
      typeof parsed.exp !== "number"
    ) {
      return null;
    }
    const now = Math.floor(Date.now() / 1000);
    if (parsed.exp <= now) {
      return null;
    }
    return {
      actor: parsed.sub,
      teamId: typeof parsed.teamId === "string" ? parsed.teamId : null,
      payload: parsed as SessionTokenPayload,
    };
  } catch {
    return null;
  }
}

export function extractSessionTokenFromRequest(
  request: Request
): { source: "bearer" | "cookie"; token: string } | null {
  const authHeader = request.headers.get("authorization");
  if (authHeader) {
    const [scheme, raw] = authHeader.trim().split(/\s+/, 2);
    if (scheme?.toLowerCase() === "bearer" && raw) {
      return { source: "bearer", token: raw };
    }
  }

  const cookieHeader = request.headers.get("cookie");
  if (cookieHeader) {
    for (const part of cookieHeader.split(";")) {
      const idx = part.indexOf("=");
      if (idx === -1) continue;
      const name = part.slice(0, idx).trim();
      const val = part.slice(idx + 1).trim();
      if (name === SESSION_COOKIE_NAME && val.length > 0) {
        return { source: "cookie", token: decodeURIComponent(val) };
      }
    }
  }

  return null;
}

export function verifyControlPlanePassword(candidatePassword: string): boolean {
  const configured =
    process.env.CONTROL_PLANE_ADMIN_PASSWORD?.trim() ||
    (process.env.NODE_ENV !== "production" ? "admin123" : "");
  if (!configured) {
    return false;
  }
  const candBuf = Buffer.from(candidatePassword, "utf8");
  const confBuf = Buffer.from(configured, "utf8");
  if (candBuf.length !== confBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(candBuf, confBuf);
}

export type ResolvedIdentity =
  | { ok: true; actor: string; teamId: string | null; mode: "session" | "dev-switcher" }
  | { ok: false; reason: "invalid_token" | "unauthenticated" };

export function resolveRequestIdentity(request: Request): ResolvedIdentity {
  const extracted = extractSessionTokenFromRequest(request);
  if (extracted) {
    const verified = verifySessionToken(extracted.token);
    if (!verified) {
      return { ok: false, reason: "invalid_token" };
    }
    return {
      ok: true,
      actor: verified.actor,
      teamId: request.headers.get("x-team-id")?.trim() || verified.teamId,
      mode: "session",
    };
  }

  if (isDevActorSwitcherEnabled()) {
    const { actor, teamId } = getActorFromRequest(request);
    return {
      ok: true,
      actor,
      teamId,
      mode: "dev-switcher",
    };
  }

  return { ok: false, reason: "unauthenticated" };
}
