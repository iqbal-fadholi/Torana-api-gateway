import crypto from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { GET as getJwks } from "@/app/.well-known/jwks.json/route";
import { POST as createApplication } from "@/app/api/v1/applications/route";
import { POST as issueOAuthToken } from "@/app/api/v1/oauth/token/route";
import { compileSnapshotFromInputs } from "@/compiler";
import { applications, ensureDatabaseSchema, getDb } from "@/db";

describe("M12-04 Built-in OAuth2 client_credentials IDP, JWKS & Stage 3 Introspection", () => {
  const createdAppIds: string[] = [];

  beforeAll(async () => {
    await ensureDatabaseSchema();
  });

  afterAll(async () => {
    const db = getDb();
    for (const id of createdAppIds) {
      await db.delete(applications).where(eq(applications.id, id));
    }
  });

  it("issues RS256 JWT via POST /api/v1/oauth/token and verifies signature using GET /.well-known/jwks.json", async () => {
    // 1) Register a Consumer Application with oauthClientId
    const createRes = await createApplication(
      new Request("http://localhost:3000/api/v1/applications", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-actor-id": "admin",
        },
        body: JSON.stringify({
          name: "M12-04 OAuth2 Test Client",
          oauthClientId: "m12_client_billing",
        }),
      })
    );
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as {
      data: { id: string; apiKey: string; oauthClientId: string };
    };
    createdAppIds.push(created.data.id);

    // 2) Reject wrong client_secret with 401
    const badRes = await issueOAuthToken(
      new Request("http://localhost:3000/api/v1/oauth/token", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "client_credentials",
          client_id: "m12_client_billing",
          client_secret: "wrong-secret",
        }).toString(),
      })
    );
    expect(badRes.status).toBe(401);

    // 3) Exchange valid client_credentials for an RS256 JWT
    const tokenRes = await issueOAuthToken(
      new Request("http://localhost:3000/api/v1/oauth/token", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "client_credentials",
          client_id: "m12_client_billing",
          client_secret: created.data.apiKey,
          scope: "orders:read orders:write",
          audience: "orders-api",
        }).toString(),
      })
    );
    expect(tokenRes.status).toBe(200);
    const tokenJson = (await tokenRes.json()) as {
      access_token: string;
      token_type: string;
      expires_in: number;
      scope: string;
      jwks_uri: string;
    };
    expect(tokenJson.token_type).toBe("Bearer");
    expect(tokenJson.scope).toBe("orders:read orders:write");
    expect(tokenJson.jwks_uri).toBe("http://localhost:3000/.well-known/jwks.json");

    // 4) Fetch public JWK from /.well-known/jwks.json and cryptographically verify RS256 signature
    const jwksRes = await getJwks();
    expect(jwksRes.status).toBe(200);
    const jwks = (await jwksRes.json()) as { keys: Array<Record<string, unknown>> };
    expect(jwks.keys.length).toBeGreaterThanOrEqual(1);

    const [encodedHeader, encodedPayload, encodedSig] = tokenJson.access_token.split(".");
    const header = JSON.parse(Buffer.from(encodedHeader, "base64url").toString("utf8")) as {
      alg: string;
      kid: string;
    };
    const payload = JSON.parse(Buffer.from(encodedPayload, "base64url").toString("utf8")) as {
      sub: string;
      client_id: string;
      scope: string;
      aud: string;
    };
    expect(header.alg).toBe("RS256");
    expect(payload.sub).toBe(created.data.id);
    expect(payload.client_id).toBe(created.data.id);
    expect(payload.scope).toBe("orders:read orders:write");
    expect(payload.aud).toBe("orders-api");

    const matchingJwk = jwks.keys.find((k) => k.kid === header.kid);
    expect(matchingJwk).toBeDefined();
    const publicKey = crypto.createPublicKey({
      key: matchingJwk as crypto.JsonWebKey,
      format: "jwk",
    });
    const verified = crypto.verify(
      "RSA-SHA256",
      Buffer.from(`${encodedHeader}.${encodedPayload}`, "utf8"),
      publicKey,
      Buffer.from(encodedSig, "base64url")
    );
    expect(verified).toBe(true);
  });

  it("compiles Stage 3 OAuth2 introspection_uri, introspection_auth_header, and invalid_token_status", () => {
    const compiled = compileSnapshotFromInputs({
      version: 50,
      env: "DEV",
      apis: [
        {
          id: "api_oauth",
          name: "OAuth API",
          slug: "oauth-api",
          version: "v1",
          protocol: "REST",
          basePath: "/v1",
          status: "ACTIVE",
        },
      ],
      routes: [
        {
          id: "rt_oauth",
          apiId: "api_oauth",
          method: "GET",
          pathPattern: "/v1/secure",
          mockEnabled: false,
          mockResponseJson: null,
        },
      ],
      policies: [
        {
          id: "pol_auth",
          scopeType: "API",
          scopeId: "api_oauth",
          stage: 3,
          policyType: "IDENTIFY_AND_AUTHORIZE",
          configJson: {
            methods: ["OAUTH2"],
            lookup_mode: "REGISTERED_APPS",
            introspection_uri: "http://idp.internal/oauth2/introspect",
            introspection_auth_header: "Basic ${alias.IDP_BASIC}",
            introspection_cache_ttl_secs: 45,
            invalid_token_status: 403,
            allowed_app_ids: ["app_1"],
          },
          enabled: true,
          priority: 0,
        },
        {
          id: "pol_rt",
          scopeType: "API",
          scopeId: "api_oauth",
          stage: 5,
          policyType: "ROUTING",
          configJson: {
            strategy: "STRAIGHT_THROUGH",
            connect_timeout_ms: 1000,
            read_timeout_ms: 2000,
            upstreams: [{ url: "http://127.0.0.1:9000", weight: 1 }],
          },
          enabled: true,
          priority: 0,
        },
      ],
      applications: [],
      aliases: [{ env: "DEV", name: "IDP_BASIC", value: "dXNlcjpwYXNz" }],
    });

    expect(compiled.routes[0].effective_policy.identify_and_authorize).toEqual({
      methods: ["OAUTH2"],
      lookup_mode: "REGISTERED_APPS",
      introspection_uri: "http://idp.internal/oauth2/introspect",
      introspection_auth_header: "Basic dXNlcjpwYXNz",
      introspection_cache_ttl_secs: 45,
      invalid_token_status: 403,
      allowed_app_ids: ["app_1"],
    });
  });
});
