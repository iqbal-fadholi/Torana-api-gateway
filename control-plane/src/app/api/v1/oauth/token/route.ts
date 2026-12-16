import crypto from "node:crypto";
import { eq, or } from "drizzle-orm";
import { NextResponse } from "next/server";
import { applications, ensureDatabaseSchema, getDb } from "@/db";
import { hashApiKey } from "@/lib/crypto";
import { signClientCredentialsJwt } from "@/lib/oauth-idp";

interface TokenRequestBody {
  grant_type?: string;
  client_id?: string;
  client_secret?: string;
  scope?: string;
  audience?: string;
  expires_in?: number;
}

function constantTimeHashEquals(candidateHash: string, storedHash: string): boolean {
  const a = Buffer.from(candidateHash, "utf8");
  const b = Buffer.from(storedHash, "utf8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

async function parseTokenRequest(request: Request): Promise<TokenRequestBody> {
  const ct = (request.headers.get("content-type") ?? "").toLowerCase();
  const out: TokenRequestBody = {};

  if (ct.includes("application/x-www-form-urlencoded")) {
    const raw = await request.text();
    const params = new URLSearchParams(raw);
    out.grant_type = params.get("grant_type") ?? undefined;
    out.client_id = params.get("client_id") ?? undefined;
    out.client_secret = params.get("client_secret") ?? undefined;
    out.scope = params.get("scope") ?? undefined;
    out.audience = params.get("audience") ?? undefined;
    const exp = params.get("expires_in");
    if (exp && !Number.isNaN(Number(exp))) {
      out.expires_in = Number(exp);
    }
  } else {
    try {
      const json = (await request.json()) as Record<string, unknown>;
      if (typeof json.grant_type === "string") out.grant_type = json.grant_type;
      if (typeof json.client_id === "string") out.client_id = json.client_id;
      if (typeof json.client_secret === "string") out.client_secret = json.client_secret;
      if (typeof json.scope === "string") out.scope = json.scope;
      if (typeof json.audience === "string") out.audience = json.audience;
      if (typeof json.expires_in === "number") out.expires_in = json.expires_in;
    } catch {
      // Fall through to Basic auth extraction / validation errors below
    }
  }

  const authHeader = request.headers.get("authorization") ?? "";
  if ((!out.client_id || !out.client_secret) && authHeader.toLowerCase().startsWith("basic ")) {
    try {
      const decoded = Buffer.from(authHeader.slice(6).trim(), "base64").toString("utf8");
      const sep = decoded.indexOf(":");
      if (sep > 0) {
        out.client_id = out.client_id ?? decoded.slice(0, sep);
        out.client_secret = out.client_secret ?? decoded.slice(sep + 1);
      }
    } catch {
      // Ignore malformed basic header
    }
  }

  return out;
}

export async function POST(request: Request) {
  const body = await parseTokenRequest(request);

  if (body.grant_type !== "client_credentials") {
    return NextResponse.json(
      {
        error: "unsupported_grant_type",
        error_description: "Only grant_type=client_credentials is supported",
      },
      { status: 400 }
    );
  }

  const clientId = body.client_id?.trim() ?? "";
  const clientSecret = body.client_secret?.trim() ?? "";
  if (!clientId || !clientSecret) {
    return NextResponse.json(
      {
        error: "invalid_client",
        error_description: "client_id and client_secret are required",
      },
      { status: 401 }
    );
  }

  await ensureDatabaseSchema();
  const db = getDb();
  const matched = await db
    .select()
    .from(applications)
    .where(or(eq(applications.id, clientId), eq(applications.oauthClientId, clientId)))
    .limit(1);

  const app = matched[0];
  if (!app) {
    return NextResponse.json(
      { error: "invalid_client", error_description: "Unknown OAuth2 client" },
      { status: 401 }
    );
  }

  if (app.status !== "ACTIVE") {
    return NextResponse.json(
      { error: "access_denied", error_description: "Consumer application is not ACTIVE" },
      { status: 403 }
    );
  }

  const candidateHash = hashApiKey(clientSecret);
  const nowMs = Date.now();
  const validHashes: string[] = [];
  if (app.apiKeyHash) validHashes.push(app.apiKeyHash);
  if (Array.isArray(app.apiKeyEntries)) {
    for (const entry of app.apiKeyEntries) {
      if (!entry || typeof entry.hash !== "string") continue;
      if (entry.expiresAt) {
        const expMs = Date.parse(entry.expiresAt);
        if (Number.isFinite(expMs) && expMs <= nowMs) continue;
      }
      validHashes.push(entry.hash);
    }
  }

  const secretMatches = validHashes.some((stored) =>
    constantTimeHashEquals(candidateHash, stored)
  );
  if (!secretMatches) {
    return NextResponse.json(
      { error: "invalid_client", error_description: "Invalid client_secret" },
      { status: 401 }
    );
  }

  const origin = new URL(request.url).origin;
  const issuer = process.env.GATEWAY_OAUTH_ISSUER?.trim() || origin;
  const { accessToken, expiresIn } = signClientCredentialsJwt({
    sub: app.id,
    clientId: app.id,
    scope: body.scope,
    issuer,
    audience: body.audience,
    expiresInSecs: body.expires_in,
  });

  return NextResponse.json(
    {
      access_token: accessToken,
      token_type: "Bearer",
      expires_in: expiresIn,
      scope: body.scope?.trim() || "",
      issuer,
      jwks_uri: `${origin}/.well-known/jwks.json`,
    },
    {
      status: 200,
      headers: {
        "Cache-Control": "no-store",
        Pragma: "no-cache",
      },
    }
  );
}
