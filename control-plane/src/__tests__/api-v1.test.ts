import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ensureDatabaseSchema, getDb, getPool } from "@/db";
import {
  GET as getApis,
  POST as postApi,
} from "@/app/api/v1/apis/route";
import {
  DELETE as deleteApi,
  GET as getApiById,
  PATCH as patchApi,
} from "@/app/api/v1/apis/[id]/route";
import {
  GET as getRoutes,
  POST as postRoute,
} from "@/app/api/v1/routes/route";
import {
  GET as getPolicies,
  POST as postPolicy,
} from "@/app/api/v1/policies/route";
import { DELETE as deletePolicy } from "@/app/api/v1/policies/[id]/route";
import {
  GET as getTemplates,
  POST as postTemplate,
} from "@/app/api/v1/policy-templates/route";
import { DELETE as deleteTemplate } from "@/app/api/v1/policy-templates/[id]/route";
import {
  GET as getAliases,
  POST as postAlias,
} from "@/app/api/v1/aliases/route";
import { DELETE as deleteAlias } from "@/app/api/v1/aliases/[id]/route";
import {
  GET as getApps,
  POST as postApp,
} from "@/app/api/v1/applications/route";
import {
  DELETE as deleteApp,
  PATCH as patchApp,
} from "@/app/api/v1/applications/[id]/route";
import { GET as getAuditLogs } from "@/app/api/v1/audit-logs/route";
import { GET as getSnapshots } from "@/app/api/v1/snapshots/route";
import { hashApiKey } from "@/lib/crypto";

function jsonReq(url: string, method: string, body?: unknown): Request {
  return new Request(url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

describe("M5-01 PostgreSQL Schema & /api/v1/* CRUD with Zod validation", () => {
  const createdIds = {
    apiId: "",
    policyId: "",
    templateId: "",
    aliasId: "",
    appId: "",
  };

  beforeAll(async () => {
    await ensureDatabaseSchema();
  });

  afterAll(async () => {
    const db = getDb();
    void db;
    if (createdIds.apiId) {
      await deleteApi(new Request("http://localhost"), {
        params: Promise.resolve({ id: createdIds.apiId }),
      });
    }
    if (createdIds.policyId) {
      await deletePolicy(new Request("http://localhost"), {
        params: Promise.resolve({ id: createdIds.policyId }),
      });
    }
    if (createdIds.templateId) {
      await deleteTemplate(new Request("http://localhost"), {
        params: Promise.resolve({ id: createdIds.templateId }),
      });
    }
    if (createdIds.aliasId) {
      await deleteAlias(new Request("http://localhost"), {
        params: Promise.resolve({ id: createdIds.aliasId }),
      });
    }
    if (createdIds.appId) {
      await deleteApp(new Request("http://localhost"), {
        params: Promise.resolve({ id: createdIds.appId }),
      });
    }
  });

  it("verifies all 8 core tables exist in PostgreSQL", async () => {
    const pool = getPool();
    const res = await pool.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'`
    );
    const names = res.rows.map((r) => r.table_name);
    for (const expected of [
      "apis",
      "routes",
      "policies",
      "policy_templates",
      "aliases",
      "applications",
      "config_snapshots",
      "audit_logs",
    ]) {
      expect(names).toContain(expected);
    }
  });

  it("rejects malformed payloads with Zod 400 errors", async () => {
    const badApi = await postApi(
      jsonReq("http://localhost/api/v1/apis", "POST", {
        name: "",
        slug: "INVALID SLUG!",
        basePath: "no-leading-slash",
      })
    );
    expect(badApi.status).toBe(400);
    const badJson = (await badApi.json()) as { error: string; issues: unknown[] };
    expect(badJson.error).toBe("Validation failed");
    expect(badJson.issues.length).toBeGreaterThan(0);

    const badPolicy = await postPolicy(
      jsonReq("http://localhost/api/v1/policies", "POST", {
        scopeType: "GLOBAL",
        stage: 99,
        policyType: "ROUTING",
        configJson: {},
      })
    );
    expect(badPolicy.status).toBe(400);

    const badAlias = await postAlias(
      jsonReq("http://localhost/api/v1/aliases", "POST", {
        env: "DEV",
        name: "lowercase-invalid",
        value: "abc",
      })
    );
    expect(badAlias.status).toBe(400);
  });

  it("supports full CRUD lifecycle across APIs, routes, policies, templates, aliases, applications, snapshots, and audit logs", async () => {
    const suffix = Date.now().toString(36);

    // 1. API CRUD
    const apiRes = await postApi(
      jsonReq("http://localhost/api/v1/apis", "POST", {
        name: "Orders API",
        slug: `orders-${suffix}`,
        version: "v1",
        protocol: "REST",
        basePath: "/v1/orders",
        status: "ACTIVE",
        tags: ["core", "commerce"],
      })
    );
    expect(apiRes.status).toBe(201);
    const apiCreated = ((await apiRes.json()) as { data: { id: string; slug: string } }).data;
    createdIds.apiId = apiCreated.id;

    const apisList = await getApis(new Request("http://localhost/api/v1/apis"));
    expect(apisList.status).toBe(200);

    const apiPatch = await patchApi(
      jsonReq(`http://localhost/api/v1/apis/${apiCreated.id}`, "PATCH", {
        name: "Orders API v1",
      }),
      { params: Promise.resolve({ id: apiCreated.id }) }
    );
    expect(apiPatch.status).toBe(200);

    const apiGet = await getApiById(new Request("http://localhost"), {
      params: Promise.resolve({ id: apiCreated.id }),
    });
    expect(apiGet.status).toBe(200);

    // 2. Route CRUD
    const routeRes = await postRoute(
      jsonReq("http://localhost/api/v1/routes", "POST", {
        apiId: apiCreated.id,
        method: "GET",
        pathPattern: "/v1/orders/{order_id}",
        mockEnabled: false,
      })
    );
    expect(routeRes.status).toBe(201);

    const routesList = await getRoutes(
      new Request(`http://localhost/api/v1/routes?apiId=${apiCreated.id}`)
    );
    expect(routesList.status).toBe(200);

    // 3. Policy CRUD
    const polRes = await postPolicy(
      jsonReq("http://localhost/api/v1/policies", "POST", {
        scopeType: "API",
        scopeId: apiCreated.id,
        stage: 5,
        policyType: "ROUTING",
        configJson: {
          strategy: "STRAIGHT_THROUGH",
          connect_timeout_ms: 2000,
          read_timeout_ms: 5000,
          upstreams: [{ url: "http://127.0.0.1:9000", weight: 1 }],
        },
      })
    );
    expect(polRes.status).toBe(201);
    createdIds.policyId = ((await polRes.json()) as { data: { id: string } }).data.id;
    expect((await getPolicies(new Request("http://localhost/api/v1/policies"))).status).toBe(200);

    // 4. Policy Template CRUD
    const tplRes = await postTemplate(
      jsonReq("http://localhost/api/v1/policy-templates", "POST", {
        name: `Public Standard ${suffix}`,
        description: "JWT + Rate Limit + CORS",
        policiesJson: [
          {
            stage: 3,
            policy_type: "IDENTIFY_AND_AUTHORIZE",
            config_json: { methods: ["API_KEY"], lookup_mode: "REGISTERED_APPS" },
          },
        ],
      })
    );
    expect(tplRes.status).toBe(201);
    createdIds.templateId = ((await tplRes.json()) as { data: { id: string } }).data.id;
    expect((await getTemplates(new Request("http://localhost/api/v1/policy-templates"))).status).toBe(200);

    // 5. Alias CRUD (secret masking)
    const aliasRes = await postAlias(
      jsonReq("http://localhost/api/v1/aliases", "POST", {
        env: "DEV",
        name: `UPSTREAM_SECRET_${suffix.toUpperCase()}`,
        value: "super-secret-value",
        isSecret: true,
      })
    );
    expect(aliasRes.status).toBe(201);
    const aliasCreated = ((await aliasRes.json()) as { data: { id: string; value: string } }).data;
    createdIds.aliasId = aliasCreated.id;
    expect(aliasCreated.value).toBe("********");

    const aliasesList = await getAliases(new Request("http://localhost/api/v1/aliases?env=DEV"));
    expect(aliasesList.status).toBe(200);

    // 6. Application CRUD + API Key SHA-256 hash & rotation
    const appRes = await postApp(
      jsonReq("http://localhost/api/v1/applications", "POST", {
        name: `Mobile App ${suffix}`,
        allowedIps: ["127.0.0.1"],
      })
    );
    expect(appRes.status).toBe(201);
    const appCreated = (
      (await appRes.json()) as { data: { id: string; apiKey: string; apiKeyHash: string } }
    ).data;
    createdIds.appId = appCreated.id;
    expect(appCreated.apiKey).toMatch(/^gw_live_/);
    expect(appCreated.apiKeyHash).toBe(hashApiKey(appCreated.apiKey));

    const appRotate = await patchApp(
      jsonReq(`http://localhost/api/v1/applications/${appCreated.id}`, "PATCH", {
        rotateApiKey: true,
      }),
      { params: Promise.resolve({ id: appCreated.id }) }
    );
    expect(appRotate.status).toBe(200);
    expect((await getApps(new Request("http://localhost/api/v1/applications"))).status).toBe(200);

    // 7. Snapshots & Audit logs readable
    expect((await getSnapshots(new Request("http://localhost/api/v1/snapshots"))).status).toBe(200);
    const auditRes = await getAuditLogs(new Request("http://localhost/api/v1/audit-logs"));
    expect(auditRes.status).toBe(200);
    const auditRows = ((await auditRes.json()) as { data: Array<{ resourceId: string }> }).data;
    expect(auditRows.some((row) => row.resourceId === apiCreated.id)).toBe(true);
  });
});
