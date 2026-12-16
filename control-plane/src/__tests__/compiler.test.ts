import { eq } from "drizzle-orm";
import Redis from "ioredis";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  compileSnapshotFromInputs,
  computeSnapshotChecksum,
  PolicyCompileError,
  publishSnapshotFromDatabase,
  type CompilerApiInput,
  type CompilerPolicyInput,
  type CompilerRouteInput,
} from "@/compiler";
import { GET as getInternalSnapshot } from "@/app/internal/config/snapshot/route";
import {
  aliases,
  apis,
  configSnapshots,
  ensureDatabaseSchema,
  getDb,
  policies,
  routes,
} from "@/db";
import { encryptAliasValue } from "@/lib/crypto";
import { CONFIG_UPDATED_CHANNEL } from "@/lib/redis";

describe("M5-02 Policy Compiler (4-level precedence, conflicts, alias resolver & Redis publish)", () => {
  const testApi: CompilerApiInput = {
    id: "api_orders_test",
    basePath: "/v1/orders",
    status: "ACTIVE",
  };

  const testRoute: CompilerRouteInput = {
    id: "rt_orders_get",
    apiId: "api_orders_test",
    method: "GET",
    pathPattern: "/v1/orders/{id}",
    mockEnabled: false,
    mockResponseJson: null,
  };

  function baseRoutingPolicy(scopeType: CompilerPolicyInput["scopeType"], scopeId: string | null): CompilerPolicyInput {
    return {
      id: `pol_rt_${scopeType}_${Math.random()}`,
      scopeType,
      scopeId,
      stage: 5,
      policyType: "ROUTING",
      configJson: {
        strategy: "STRAIGHT_THROUGH",
        connect_timeout_ms: 2000,
        read_timeout_ms: 5000,
        upstreams: [{ url: "${alias.ORDERS_BACKEND_URL}", weight: 1 }],
      },
      enabled: true,
      priority: 0,
    };
  }

  it("merges policies following Global > Method > Resource > API precedence", () => {
    const allPolicies: CompilerPolicyInput[] = [
      baseRoutingPolicy("API", testApi.id),
      {
        id: "pol_auth_api",
        scopeType: "API",
        scopeId: testApi.id,
        stage: 3,
        policyType: "IDENTIFY_AND_AUTHORIZE",
        configJson: {
          methods: ["API_KEY"],
          lookup_mode: "REGISTERED_APPS",
          allowed_app_ids: ["app_api"],
        },
        enabled: true,
        priority: 0,
      },
      {
        id: "pol_auth_res",
        scopeType: "RESOURCE",
        scopeId: `${testApi.id}:${testRoute.pathPattern}`,
        stage: 3,
        policyType: "IDENTIFY_AND_AUTHORIZE",
        configJson: {
          methods: ["JWT"],
          lookup_mode: "REGISTERED_APPS",
          allowed_app_ids: ["app_resource"],
        },
        enabled: true,
        priority: 0,
      },
      {
        id: "pol_auth_method",
        scopeType: "METHOD",
        scopeId: testRoute.id,
        stage: 3,
        policyType: "IDENTIFY_AND_AUTHORIZE",
        configJson: {
          methods: ["API_KEY", "JWT"],
          lookup_mode: "GLOBAL_APPS",
          allowed_app_ids: ["app_method"],
        },
        enabled: true,
        priority: 0,
      },
      // Request headers merged low -> high so GLOBAL > METHOD > RESOURCE > API
      {
        id: "pol_req_api",
        scopeType: "API",
        scopeId: testApi.id,
        stage: 4,
        policyType: "REQUEST_PROCESSING",
        configJson: {
          set_headers: {
            "X-Level": "API",
            "X-Consumer": "${auth.application_id}",
          },
          strip_headers: ["X-Api-Strip"],
        },
        enabled: true,
        priority: 0,
      },
      {
        id: "pol_req_resource",
        scopeType: "RESOURCE",
        scopeId: testRoute.pathPattern,
        stage: 4,
        policyType: "REQUEST_PROCESSING",
        configJson: {
          set_headers: { "X-Level": "RESOURCE", "X-Env-Tag": "${alias.ENV_TAG}" },
        },
        enabled: true,
        priority: 0,
      },
      {
        id: "pol_req_method",
        scopeType: "METHOD",
        scopeId: testRoute.id,
        stage: 4,
        policyType: "REQUEST_PROCESSING",
        configJson: { set_headers: { "X-Level": "METHOD" } },
        enabled: true,
        priority: 0,
      },
      {
        id: "pol_req_global",
        scopeType: "GLOBAL",
        scopeId: null,
        stage: 4,
        policyType: "REQUEST_PROCESSING",
        configJson: { set_headers: { "X-Global-Override": "GLOBAL" } },
        enabled: true,
        priority: 0,
      },
    ];

    const devSnapshot = compileSnapshotFromInputs({
      version: 10,
      env: "DEV",
      apis: [testApi],
      routes: [testRoute],
      policies: allPolicies,
      aliases: [
        { env: "DEV", name: "ORDERS_BACKEND_URL", value: "http://orders-dev:8080" },
        { env: "DEV", name: "ENV_TAG", value: "dev-cluster" },
        { env: "PROD", name: "ORDERS_BACKEND_URL", value: "http://orders-prod:8080" },
        { env: "PROD", name: "ENV_TAG", value: "prod-cluster" },
      ],
      applications: [],
    });

    const compiled = devSnapshot.routes[0];
    // METHOD beat RESOURCE and API on stage 3 auth
    expect(compiled.effective_policy.identify_and_authorize?.lookup_mode).toBe("GLOBAL_APPS");
    expect(compiled.effective_policy.identify_and_authorize?.allowed_app_ids).toEqual([
      "app_method",
    ]);
    // METHOD beat RESOURCE and API on X-Level; runtime variable ${auth.application_id} preserved; ${alias.*} resolved
    expect(compiled.effective_policy.request_processing?.set_headers).toEqual({
      "X-Level": "METHOD",
      "X-Consumer": "${auth.application_id}",
      "X-Env-Tag": "dev-cluster",
      "X-Global-Override": "GLOBAL",
    });
    expect(compiled.effective_policy.routing.upstreams[0].url).toBe("http://orders-dev:8080");
    expect(devSnapshot.checksum).toBe(computeSnapshotChecksum(devSnapshot));

    // Verify GLOBAL overrides METHOD when both target stage 3 auth
    const withGlobalAuth = compileSnapshotFromInputs({
      version: 11,
      env: "PROD",
      apis: [testApi],
      routes: [testRoute],
      policies: [
        ...allPolicies,
        {
          id: "pol_auth_global",
          scopeType: "GLOBAL",
          scopeId: null,
          stage: 3,
          policyType: "IDENTIFY_AND_AUTHORIZE",
          configJson: {
            methods: ["JWT"],
            lookup_mode: "DEFAULT_APP",
            allowed_app_ids: [],
          },
          enabled: true,
          priority: 0,
        },
      ],
      aliases: [
        { env: "PROD", name: "ORDERS_BACKEND_URL", value: "http://orders-prod:8080" },
        { env: "PROD", name: "ENV_TAG", value: "prod-cluster" },
      ],
      applications: [],
    });
    expect(withGlobalAuth.routes[0].effective_policy.identify_and_authorize?.lookup_mode).toBe(
      "DEFAULT_APP"
    );
    expect(withGlobalAuth.routes[0].effective_policy.routing.upstreams[0].url).toBe(
      "http://orders-prod:8080"
    );

    // Verify Stage 2 Transport (require_https + optional on_plain_http) follows GLOBAL > API precedence
    const withTransport = compileSnapshotFromInputs({
      version: 12,
      env: "PROD",
      apis: [testApi],
      routes: [testRoute],
      policies: [
        baseRoutingPolicy("API", testApi.id),
        {
          id: "pol_tp_api",
          scopeType: "API",
          scopeId: testApi.id,
          stage: 2,
          policyType: "TRANSPORT",
          configJson: { require_https: true, on_plain_http: "REJECT_403" },
          enabled: true,
          priority: 0,
        },
        {
          id: "pol_tp_global",
          scopeType: "GLOBAL",
          scopeId: null,
          stage: 2,
          policyType: "TRANSPORT",
          configJson: { require_https: true, on_plain_http: "REDIRECT_308" },
          enabled: true,
          priority: 0,
        },
      ],
      aliases: [{ env: "PROD", name: "ORDERS_BACKEND_URL", value: "http://orders-prod:8080" }],
      applications: [],
    });
    expect(withTransport.routes[0].effective_policy.transport).toEqual({
      require_https: true,
      on_plain_http: "REDIRECT_308",
    });

    // Verify Stage 5 conditions[], path_rewrite, and outbound_auth with ${alias.*} resolution
    const withAdvancedRouting = compileSnapshotFromInputs({
      version: 13,
      env: "PROD",
      apis: [testApi],
      routes: [testRoute],
      policies: [
        {
          id: "pol_rt_adv",
          scopeType: "API",
          scopeId: testApi.id,
          stage: 5,
          policyType: "ROUTING",
          configJson: {
            strategy: "CONDITIONAL",
            connect_timeout_ms: 1500,
            read_timeout_ms: 4000,
            path_rewrite: {
              pattern: "^/v1/orders/(.*)$",
              replacement: "/api/v2/orders/$1",
            },
            conditions: [
              {
                match: { source: "HEADER", key: "X-Tier", operator: "EQUALS", value: "vip" },
                upstreams: [{ url: "${alias.VIP_BACKEND_URL}", weight: 1 }],
              },
              {
                canary_percent: 10,
                upstreams: [{ url: "${alias.CANARY_BACKEND_URL}", weight: 1 }],
              },
            ],
            outbound_auth: {
              auth_type: "BEARER",
              value: "${alias.UPSTREAM_TOKEN}",
            },
            upstreams: [{ url: "${alias.ORDERS_BACKEND_URL}", weight: 1 }],
          },
          enabled: true,
          priority: 0,
        },
      ],
      aliases: [
        { env: "PROD", name: "ORDERS_BACKEND_URL", value: "http://orders-prod:8080" },
        { env: "PROD", name: "VIP_BACKEND_URL", value: "http://orders-vip:8080" },
        { env: "PROD", name: "CANARY_BACKEND_URL", value: "http://orders-canary:8080" },
        { env: "PROD", name: "UPSTREAM_TOKEN", value: "prod-secret-token" },
      ],
      applications: [],
    });
    const advRouting = withAdvancedRouting.routes[0].effective_policy.routing;
    expect(advRouting.path_rewrite).toEqual({
      pattern: "^/v1/orders/(.*)$",
      replacement: "/api/v2/orders/$1",
    });
    expect(advRouting.conditions?.[0].upstreams[0].url).toBe("http://orders-vip:8080");
    expect(advRouting.conditions?.[1].canary_percent).toBe(10);
    expect(advRouting.outbound_auth).toEqual({
      auth_type: "BEARER",
      value: "prod-secret-token",
    });

    // Verify Stage 5 retry, circuit_breaker, and WEBSOCKET protocol compilation
    const withResilienceAndWs = compileSnapshotFromInputs({
      version: 14,
      env: "PROD",
      apis: [{ id: "api_ws", basePath: "/ws", status: "ACTIVE", protocol: "WEBSOCKET" }],
      routes: [
        {
          id: "rt_ws_chat",
          apiId: "api_ws",
          method: "GET",
          pathPattern: "/ws/chat",
          mockEnabled: false,
          mockResponseJson: null,
        },
      ],
      policies: [
        {
          id: "pol_ws_rt",
          scopeType: "API",
          scopeId: "api_ws",
          stage: 5,
          policyType: "ROUTING",
          configJson: {
            strategy: "STRAIGHT_THROUGH",
            retry: { max_retries: 2, backoff_ms: 50, retry_on_statuses: [502, 503, 504] },
            circuit_breaker: { failure_threshold: 3, open_duration_ms: 5000 },
            upstreams: [{ url: "http://ws-backend:8080", weight: 1 }],
          },
          enabled: true,
          priority: 0,
        },
      ],
      aliases: [],
      applications: [],
    });
    expect(withResilienceAndWs.routes[0].protocol).toBe("WEBSOCKET");
    expect(withResilienceAndWs.routes[0].effective_policy.routing.retry).toEqual({
      max_retries: 2,
      backoff_ms: 50,
      retry_on_statuses: [502, 503, 504],
    });
    expect(withResilienceAndWs.routes[0].effective_policy.routing.circuit_breaker).toEqual({
      failure_threshold: 3,
      open_duration_ms: 5000,
    });

    // Verify Stage 3 extended auth (BASIC, IP allowlist, required_scopes, required_claims)
    const withExtendedAuth = compileSnapshotFromInputs({
      version: 15,
      env: "PROD",
      apis: [testApi],
      routes: [testRoute],
      policies: [
        baseRoutingPolicy("API", testApi.id),
        {
          id: "pol_ext_auth",
          scopeType: "METHOD",
          scopeId: testRoute.id,
          stage: 3,
          policyType: "IDENTIFY_AND_AUTHORIZE",
          configJson: {
            methods: ["JWT", "BASIC", "IP"],
            lookup_mode: "REGISTERED_APPS",
            jwks_uri: "https://auth.internal/.well-known/jwks.json",
            allowed_app_ids: ["app_1"],
            basic_users: { svc: "${alias.BASIC_HASH}" },
            allowed_ips: ["10.0.0.0/8"],
            required_scopes: ["orders:read"],
            required_claims: { role: "admin" },
          },
          enabled: true,
          priority: 0,
        },
      ],
      aliases: [
        { env: "PROD", name: "ORDERS_BACKEND_URL", value: "http://orders-prod:8080" },
        { env: "PROD", name: "BASIC_HASH", value: "sha256:abcd" },
      ],
      applications: [],
    });
    expect(withExtendedAuth.routes[0].effective_policy.identify_and_authorize).toEqual({
      methods: ["JWT", "BASIC", "IP"],
      lookup_mode: "REGISTERED_APPS",
      jwks_uri: "https://auth.internal/.well-known/jwks.json",
      allowed_app_ids: ["app_1"],
      basic_users: { svc: "sha256:abcd" },
      allowed_ips: ["10.0.0.0/8"],
      required_scopes: ["orders:read"],
      required_claims: { role: "admin" },
    });

    // Verify compiler omits auth-type-irrelevant fields and blank jwt_issuer/jwt_audience
    const jwtOnlyClean = compileSnapshotFromInputs({
      version: 16,
      env: "PROD",
      apis: [testApi],
      routes: [testRoute],
      policies: [
        baseRoutingPolicy("API", testApi.id),
        {
          id: "pol_jwt_stale",
          scopeType: "METHOD",
          scopeId: testRoute.id,
          stage: 3,
          policyType: "IDENTIFY_AND_AUTHORIZE",
          configJson: {
            methods: ["JWT"],
            lookup_mode: "GLOBAL_APPS",
            api_key_header: "X-API-Key",
            jwks_uri: "https://auth.internal/.well-known/jwks.json",
            jwt_issuer: "",
            jwt_audience: "   ",
            basic_users: { stale: "sha256:1234" },
          },
          enabled: true,
          priority: 0,
        },
      ],
      aliases: [{ env: "PROD", name: "ORDERS_BACKEND_URL", value: "http://orders-prod:8080" }],
      applications: [],
    });
    expect(jwtOnlyClean.routes[0].effective_policy.identify_and_authorize).toEqual({
      methods: ["JWT"],
      lookup_mode: "GLOBAL_APPS",
      jwks_uri: "https://auth.internal/.well-known/jwks.json",
      allowed_app_ids: [],
    });

    const ipOnlyClean = compileSnapshotFromInputs({
      version: 17,
      env: "PROD",
      apis: [testApi],
      routes: [testRoute],
      policies: [
        baseRoutingPolicy("API", testApi.id),
        {
          id: "pol_ip_stale",
          scopeType: "METHOD",
          scopeId: testRoute.id,
          stage: 3,
          policyType: "IDENTIFY_AND_AUTHORIZE",
          configJson: {
            methods: ["IP"],
            lookup_mode: "REGISTERED_APPS",
            api_key_header: "X-API-Key",
            jwks_uri: "https://auth.internal/.well-known/jwks.json",
            allowed_app_ids: ["app_1"],
            allowed_ips: ["10.0.0.0/8"],
          },
          enabled: true,
          priority: 0,
        },
      ],
      aliases: [{ env: "PROD", name: "ORDERS_BACKEND_URL", value: "http://orders-prod:8080" }],
      applications: [],
    });
    expect(ipOnlyClean.routes[0].effective_policy.identify_and_authorize).toEqual({
      methods: ["IP"],
      lookup_mode: "DEFAULT_APP",
      allowed_app_ids: [],
      allowed_ips: ["10.0.0.0/8"],
    });
  });

  it("rejects >1 active Routing policy and Traffic Optimization / Monitor SLA without Identify & Authorize", () => {
    // >1 active Routing policy
    expect(() =>
      compileSnapshotFromInputs({
        version: 1,
        env: "DEV",
        apis: [testApi],
        routes: [testRoute],
        policies: [
          baseRoutingPolicy("API", testApi.id),
          baseRoutingPolicy("METHOD", testRoute.id),
        ],
        aliases: [{ env: "DEV", name: "ORDERS_BACKEND_URL", value: "http://127.0.0.1:9000" }],
        applications: [],
      })
    ).toThrowError(PolicyCompileError);

    // Traffic Optimization without Identify & Authorize
    expect(() =>
      compileSnapshotFromInputs({
        version: 1,
        env: "DEV",
        apis: [testApi],
        routes: [testRoute],
        policies: [
          baseRoutingPolicy("API", testApi.id),
          {
            id: "pol_rl_no_auth",
            scopeType: "API",
            scopeId: testApi.id,
            stage: 6,
            policyType: "TRAFFIC_OPTIMIZATION",
            configJson: {
              rate_limits: [{ key_by: "APPLICATION", limit: 60, window_secs: 60 }],
            },
            enabled: true,
            priority: 0,
          },
        ],
        aliases: [{ env: "DEV", name: "ORDERS_BACKEND_URL", value: "http://127.0.0.1:9000" }],
        applications: [],
      })
    ).toThrowError(PolicyCompileError);

    // Monitor SLA without Identify & Authorize
    expect(() =>
      compileSnapshotFromInputs({
        version: 1,
        env: "DEV",
        apis: [testApi],
        routes: [testRoute],
        policies: [
          baseRoutingPolicy("API", testApi.id),
          {
            id: "pol_sla_no_auth",
            scopeType: "API",
            scopeId: testApi.id,
            stage: 6,
            policyType: "MONITOR_SLA",
            configJson: { sla_ms: 250 },
            enabled: true,
            priority: 0,
          },
        ],
        aliases: [{ env: "DEV", name: "ORDERS_BACKEND_URL", value: "http://127.0.0.1:9000" }],
        applications: [],
      })
    ).toThrowError(PolicyCompileError);
  });

  describe("Database persistence and Redis Pub/Sub publish", () => {
    const suffix = Date.now().toString(36);
    const apiId = `api_pub_${suffix}`;
    const routeId = `rt_pub_${suffix}`;
    const policyId = `pol_pub_${suffix}`;
    const aliasId = `al_pub_${suffix}`;
    let publishedVersion = 0;

    beforeAll(async () => {
      await ensureDatabaseSchema();
      const db = getDb();
      await db.insert(apis).values({
        id: apiId,
        name: "Publish Test API",
        slug: `pub-test-${suffix}`,
        version: "v1",
        protocol: "REST",
        basePath: `/v1/pub-${suffix}`,
        status: "ACTIVE",
        tags: [],
      });
      await db.insert(routes).values({
        id: routeId,
        apiId,
        method: "GET",
        pathPattern: `/v1/pub-${suffix}/items`,
        mockEnabled: false,
      });
      await db.insert(aliases).values({
        id: aliasId,
        env: "DEV",
        name: `PUB_UPSTREAM_${suffix.toUpperCase()}`,
        valueEncrypted: encryptAliasValue("http://127.0.0.1:9000"),
        isSecret: false,
      });
      await db.insert(policies).values({
        id: policyId,
        scopeType: "API",
        scopeId: apiId,
        stage: 5,
        policyType: "ROUTING",
        configJson: {
          strategy: "STRAIGHT_THROUGH",
          connect_timeout_ms: 1500,
          read_timeout_ms: 4000,
          upstreams: [{ url: `\${alias.PUB_UPSTREAM_${suffix.toUpperCase()}}`, weight: 1 }],
        },
        enabled: true,
        priority: 0,
      });
    });

    afterAll(async () => {
      const db = getDb();
      await db.delete(policies).where(eq(policies.id, policyId));
      await db.delete(aliases).where(eq(aliases.id, aliasId));
      await db.delete(apis).where(eq(apis.id, apiId));
      if (publishedVersion > 0) {
        await db
          .delete(configSnapshots)
          .where(eq(configSnapshots.version, publishedVersion));
      }
    });

    it("stores compiled snapshot in PostgreSQL and publishes version to Redis Pub/Sub", async () => {
      const sub = new Redis(process.env.REDIS_URL ?? "redis://127.0.0.1:6379");
      const receivedVersions: number[] = [];

      await new Promise<void>((resolve, reject) => {
        sub.subscribe(CONFIG_UPDATED_CHANNEL, (err) => {
          if (err) reject(err);
          else resolve();
        });
      });

      const messagePromise = new Promise<void>((resolve) => {
        sub.on("message", (_channel, payload) => {
          const parsed = JSON.parse(payload) as { version?: number };
          if (typeof parsed.version === "number") {
            receivedVersions.push(parsed.version);
            resolve();
          }
        });
      });

      const { snapshot } = await publishSnapshotFromDatabase({
        env: "DEV",
        publishedBy: "test-admin",
      });
      publishedVersion = snapshot.version;

      await Promise.race([
        messagePromise,
        new Promise((_, reject) =>
          setTimeout(() => reject(new Error("Timed out waiting for Redis Pub/Sub event")), 3000)
        ),
      ]);

      sub.disconnect();

      expect(receivedVersions).toContain(snapshot.version);
      expect(
        snapshot.routes.some(
          (r) =>
            r.route_id === routeId &&
            r.effective_policy.routing.upstreams[0].url === "http://127.0.0.1:9000"
        )
      ).toBe(true);

      // Verify Data Plane internal endpoint serves the published snapshot
      const internalResp = await getInternalSnapshot(
        new Request(`http://localhost/internal/config/snapshot?version=${snapshot.version}`)
      );
      expect(internalResp.status).toBe(200);
      const served = (await internalResp.json()) as { version: number; checksum: string };
      expect(served.version).toBe(snapshot.version);
      expect(served.checksum).toBe(snapshot.checksum);
    });

    it("compiles Stage 4 set_query/strip_query and Stage 7 set_headers/mask_response_body/mask_fields", () => {
      const deepPolicies: CompilerPolicyInput[] = [
        baseRoutingPolicy("API", testApi.id),
        {
          id: "pol_req_api",
          scopeType: "API",
          scopeId: testApi.id,
          stage: 4,
          policyType: "REQUEST_PROCESSING",
          configJson: {
            set_query: { version: "1", tenant: "${request.headers.X-Tenant}" },
            strip_query: ["debug"],
          },
          enabled: true,
          priority: 0,
        },
        {
          id: "pol_req_method",
          scopeType: "METHOD",
          scopeId: testRoute.id,
          stage: 4,
          policyType: "REQUEST_PROCESSING",
          configJson: {
            set_query: { version: "2" },
            strip_query: ["trace"],
          },
          enabled: true,
          priority: 0,
        },
        {
          id: "pol_resp_method",
          scopeType: "METHOD",
          scopeId: testRoute.id,
          stage: 7,
          policyType: "RESPONSE_PROCESSING",
          configJson: {
            cors: {
              allow_origins: ["https://spa.example.com"],
              allow_methods: ["GET", "POST"],
              allow_headers: ["Content-Type", "X-API-Key"],
              max_age_secs: 7200,
            },
            set_headers: {
              "Strict-Transport-Security": "max-age=31536000",
              "X-Content-Type-Options": "nosniff",
            },
            mask_response_body: true,
            mask_fields: ["card_number", "ssn"],
          },
          enabled: true,
          priority: 0,
        },
      ];

      const compiled = compileSnapshotFromInputs({
        version: 42,
        env: "DEV",
        apis: [testApi],
        routes: [testRoute],
        policies: deepPolicies,
        applications: [],
        aliases: [
          { env: "DEV", name: "ORDERS_BACKEND_URL", value: "http://127.0.0.1:9000" },
        ],
      });

      const rt = compiled.routes[0];
      expect(rt.effective_policy.request_processing).toEqual({
        set_headers: undefined,
        strip_headers: undefined,
        set_query: { version: "2", tenant: "${request.headers.X-Tenant}" },
        strip_query: ["debug", "trace"],
      });
      expect(rt.effective_policy.response_processing).toEqual({
        cors: {
          allow_origins: ["https://spa.example.com"],
          allow_methods: ["GET", "POST"],
          allow_headers: ["Content-Type", "X-API-Key"],
          max_age_secs: 7200,
        },
        strip_headers: ["Server", "X-Powered-By"],
        set_headers: {
          "Strict-Transport-Security": "max-age=31536000",
          "X-Content-Type-Options": "nosniff",
        },
        mask_response_body: true,
        mask_fields: ["card_number", "ssn"],
      });
    });

    it("compiles mock.rules[] and Stage 8 custom_responses following policy precedence", () => {
      const customRoute: CompilerRouteInput = {
        ...testRoute,
        mockEnabled: true,
        mockResponseJson: {
          status_code: 200,
          body: { status: "default" },
          rules: [
            {
              match: { source: "QUERY", key: "scenario", operator: "EQUALS", value: "not_found" },
              status_code: 404,
              body: { error: "not_found" },
            },
          ],
        },
      };

      const compiled = compileSnapshotFromInputs({
        version: 43,
        env: "DEV",
        apis: [testApi],
        routes: [customRoute],
        policies: [
          baseRoutingPolicy("API", testApi.id),
          {
            id: "pol_err_api",
            scopeType: "API",
            scopeId: testApi.id,
            stage: 8,
            policyType: "ERROR_HANDLING",
            configJson: {
              hide_upstream_details: true,
              custom_responses: {
                "401": { title: "API Auth Needed", detail: "Missing key" },
                "504": { title: "Upstream Slow" },
              },
            },
            enabled: true,
            priority: 0,
          },
          {
            id: "pol_err_method",
            scopeType: "METHOD",
            scopeId: customRoute.id,
            stage: 8,
            policyType: "ERROR_HANDLING",
            configJson: {
              custom_responses: {
                "401": {
                  type: "https://api.acme.test/errors/method-auth",
                  title: "Route Auth Needed",
                },
              },
            },
            enabled: true,
            priority: 0,
          },
        ],
        applications: [],
        aliases: [
          { env: "DEV", name: "ORDERS_BACKEND_URL", value: "http://127.0.0.1:9000" },
        ],
      });

      const rt = compiled.routes[0];
      expect(rt.mock.enabled).toBe(true);
      expect(rt.mock.rules).toHaveLength(1);
      expect(rt.mock.rules?.[0].status_code).toBe(404);
      expect(rt.effective_policy.error_handling.custom_responses).toEqual({
        "401": {
          type: "https://api.acme.test/errors/method-auth",
          title: "Route Auth Needed",
          detail: "Missing key",
        },
        "504": { title: "Upstream Slow" },
      });
    });

    it("compiles Stage 1 ip_allowlist and Stage 4 request_processing.validation (M12-01)", () => {
      const compiled = compileSnapshotFromInputs({
        version: 44,
        env: "DEV",
        apis: [testApi],
        routes: [testRoute],
        policies: [
          {
            id: "pol_tp_wl",
            scopeType: "GLOBAL",
            scopeId: null,
            stage: 1,
            policyType: "THREAT_PROTECTION",
            configJson: {
              trust_x_forwarded_for: true,
              ip_allowlist: ["10.0.0.0/8", "192.168.1.5"],
            },
            enabled: true,
            priority: 0,
          },
          {
            id: "pol_val",
            scopeType: "API",
            scopeId: testApi.id,
            stage: 4,
            policyType: "REQUEST_PROCESSING",
            configJson: {
              validation: {
                required_headers: ["X-Tenant-Id"],
                required_query: ["limit"],
                query_params: {
                  limit: { param_type: "integer", min: 1, max: 100 },
                },
                body_allowed_content_types: ["application/json"],
                body_required_fields: ["amount", "customer.email"],
              },
            },
            enabled: true,
            priority: 0,
          },
          {
            id: "pol_rt",
            scopeType: "API",
            scopeId: testApi.id,
            stage: 5,
            policyType: "ROUTING",
            configJson: {
              strategy: "STRAIGHT_THROUGH",
              connect_timeout_ms: 1000,
              read_timeout_ms: 2000,
              upstreams: [{ url: "${alias.ORDERS_BACKEND_URL}", weight: 1 }],
            },
            enabled: true,
            priority: 0,
          },
        ],
        applications: [],
        aliases: [
          { env: "DEV", name: "ORDERS_BACKEND_URL", value: "http://127.0.0.1:9000" },
        ],
      });

      expect(compiled.global_threat_protection.ip_allowlist).toEqual([
        "10.0.0.0/8",
        "192.168.1.5",
      ]);
      expect(compiled.routes[0].effective_policy.request_processing?.validation).toEqual({
        required_headers: ["X-Tenant-Id"],
        required_query: ["limit"],
        query_params: {
          limit: { param_type: "integer", min: 1, max: 100 },
        },
        body_allowed_content_types: ["application/json"],
        body_required_fields: ["amount", "customer.email"],
      });
    });

    it("compiles Stage 6 adaptive throttling and cache vary/cache-control (M12-02)", () => {
      const compiled = compileSnapshotFromInputs({
        version: 45,
        env: "DEV",
        apis: [testApi],
        routes: [testRoute],
        policies: [
          {
            id: "pol_tm_m12_02",
            scopeType: "API",
            scopeId: testApi.id,
            stage: 6,
            policyType: "TRAFFIC_MONITORING",
            configJson: {
              throttling: {
                key_by: "IP",
                soft_limit: 20,
                window_secs: 60,
                delay_ms: 50,
                max_delay_ms: 500,
              },
              cache: {
                enabled: true,
                ttl_secs: 45,
                vary_headers: ["Accept-Language", "Accept-Encoding"],
                respect_cache_control: true,
              },
            },
            enabled: true,
            priority: 0,
          },
          {
            id: "pol_rt",
            scopeType: "API",
            scopeId: testApi.id,
            stage: 5,
            policyType: "ROUTING",
            configJson: {
              strategy: "STRAIGHT_THROUGH",
              connect_timeout_ms: 1000,
              read_timeout_ms: 2000,
              upstreams: [{ url: "${alias.ORDERS_BACKEND_URL}", weight: 1 }],
            },
            enabled: true,
            priority: 0,
          },
        ],
        applications: [],
        aliases: [
          { env: "DEV", name: "ORDERS_BACKEND_URL", value: "http://127.0.0.1:9000" },
        ],
      });

      expect(compiled.routes[0].effective_policy.traffic_monitoring?.throttling).toEqual({
        key_by: "IP",
        soft_limit: 20,
        window_secs: 60,
        delay_ms: 50,
        max_delay_ms: 500,
      });
      expect(compiled.routes[0].effective_policy.traffic_monitoring?.cache).toEqual({
        enabled: true,
        ttl_secs: 45,
        vary_headers: ["Accept-Language", "Accept-Encoding"],
        respect_cache_control: true,
      });
    });

    it("compiles Stage 5 weighted traffic_split and service_discovery (M12-03)", () => {
      const compiled = compileSnapshotFromInputs({
        version: 46,
        env: "DEV",
        apis: [testApi],
        routes: [testRoute],
        policies: [
          {
            id: "pol_rt_m12_03",
            scopeType: "API",
            scopeId: testApi.id,
            stage: 5,
            policyType: "ROUTING",
            configJson: {
              strategy: "LOAD_BALANCER",
              algorithm: "LEAST_CONN",
              connect_timeout_ms: 1000,
              read_timeout_ms: 2000,
              upstreams: [{ url: "${alias.ORDERS_BACKEND_URL}", weight: 1 }],
              traffic_split: {
                sticky_by: "HEADER",
                sticky_header: "X-Canary-Key",
                splits: [
                  { name: "v1", weight: 80, upstreams: [{ url: "${alias.ORDERS_BACKEND_URL}", weight: 1 }] },
                  { name: "v2", weight: 20, upstreams: [{ url: "http://127.0.0.1:9002", weight: 1 }] },
                ],
              },
              service_discovery: {
                mode: "ACTIVE_HEALTH",
                health_check_path: "/health",
                refresh_interval_secs: 5,
                health_timeout_ms: 1000,
              },
            },
            enabled: true,
            priority: 0,
          },
        ],
        applications: [],
        aliases: [
          { env: "DEV", name: "ORDERS_BACKEND_URL", value: "http://127.0.0.1:9000" },
        ],
      });

      const rt = compiled.routes[0].effective_policy.routing;
      expect(rt.algorithm).toBe("LEAST_CONN");
      expect(rt.traffic_split).toEqual({
        sticky_by: "HEADER",
        sticky_header: "X-Canary-Key",
        splits: [
          { name: "v1", weight: 80, upstreams: [{ url: "http://127.0.0.1:9000", weight: 1 }] },
          { name: "v2", weight: 20, upstreams: [{ url: "http://127.0.0.1:9002", weight: 1 }] },
        ],
      });
      expect(rt.service_discovery).toEqual({
        mode: "ACTIVE_HEALTH",
        health_check_path: "/health",
        refresh_interval_secs: 5,
        health_timeout_ms: 1000,
      });
    });
  });
});
