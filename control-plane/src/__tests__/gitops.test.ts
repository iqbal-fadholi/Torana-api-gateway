import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import yaml from "yaml";
import { GET as exportGitOps } from "@/app/api/v1/export/route";
import { POST as importGitOps } from "@/app/api/v1/import/route";
import { POST as resyncOpenApi } from "@/app/api/v1/openapi/resync/route";
import {
  aliases,
  apis,
  ensureDatabaseSchema,
  getDb,
  policies,
  routes,
  teamMembers,
  teams,
} from "@/db";
import { decryptAliasValue, encryptAliasValue } from "@/lib/crypto";

describe("M10-01 GitOps Declarative Export/Import (JSON/YAML) & OpenAPI Re-Sync", () => {
  const apiId = "api_m10_01_gitops";
  const oldRouteId = "rt_m10_01_old";
  const attachedPolId = "pol_m10_01_attached";
  const secretAliasId = "al_m10_01_secret";
  const publicAliasId = "al_m10_01_public";
  const secretPlaintext = "super-secret-upstream-token-999";

  beforeAll(async () => {
    await ensureDatabaseSchema();
    const db = getDb();

    await db.delete(policies).where(eq(policies.id, attachedPolId));
    await db.delete(routes).where(eq(routes.apiId, apiId));
    await db.delete(apis).where(eq(apis.id, apiId));
    await db.delete(aliases).where(eq(aliases.name, "M10_01_SECRET_KEY"));
    await db.delete(aliases).where(eq(aliases.name, "M10_01_PUBLIC_URL"));

    await db.insert(aliases).values([
      {
        id: secretAliasId,
        env: "DEV",
        name: "M10_01_SECRET_KEY",
        valueEncrypted: encryptAliasValue(secretPlaintext),
        isSecret: true,
      },
      {
        id: publicAliasId,
        env: "DEV",
        name: "M10_01_PUBLIC_URL",
        valueEncrypted: encryptAliasValue("http://127.0.0.1:9000"),
        isSecret: false,
      },
    ]);

    await db.insert(apis).values({
      id: apiId,
      name: "GitOps Orders",
      slug: "m10-01-gitops-orders",
      version: "1.0.0",
      protocol: "REST",
      basePath: "/v1/gitops-orders",
      status: "ACTIVE",
      tags: ["gitops"],
    });

    await db.insert(routes).values({
      id: oldRouteId,
      apiId,
      method: "GET",
      pathPattern: "/v1/gitops-orders",
      mockEnabled: false,
    });

    await db.insert(policies).values({
      id: attachedPolId,
      scopeType: "METHOD",
      scopeId: oldRouteId,
      stage: 4,
      policyType: "REQUEST_PROCESSING",
      configJson: { set_headers: { "X-Attached": "must-survive-resync" } },
      enabled: true,
      priority: 0,
    });
  });

  afterAll(async () => {
    const db = getDb();
    await db.delete(policies).where(eq(policies.id, attachedPolId));
    await db.delete(routes).where(eq(routes.apiId, apiId));
    await db.delete(apis).where(eq(apis.id, apiId));
    await db.delete(aliases).where(eq(aliases.name, "M10_01_SECRET_KEY"));
    await db.delete(aliases).where(eq(aliases.name, "M10_01_PUBLIC_URL"));
  });

  it("exports declarative JSON/YAML without leaking secret alias values and imports cleanly", async () => {
    // 1) JSON export never leaks secret plaintext
    const jsonRes = await exportGitOps(
      new Request("http://localhost/api/v1/export?format=json", {
        headers: { "x-actor-id": "admin" },
      })
    );
    expect(jsonRes.status).toBe(200);
    const jsonText = await jsonRes.text();
    expect(jsonText).not.toContain(secretPlaintext);

    const bundle = JSON.parse(jsonText) as {
      schemaVersion: string;
      apis: Array<{ id: string }>;
      aliases: Array<{ name: string; isSecret: boolean; value: string | null; placeholder: string }>;
    };
    expect(bundle.schemaVersion).toBe("gateway.gitops/v1");
    expect(bundle.apis.some((a) => a.id === apiId)).toBe(true);

    const exportedSecret = bundle.aliases.find((a) => a.name === "M10_01_SECRET_KEY");
    expect(exportedSecret).toEqual({
      env: "DEV",
      name: "M10_01_SECRET_KEY",
      isSecret: true,
      value: null,
      placeholder: "${alias.M10_01_SECRET_KEY}",
    });

    const exportedPublic = bundle.aliases.find((a) => a.name === "M10_01_PUBLIC_URL");
    expect(exportedPublic?.value).toBe("http://127.0.0.1:9000");

    // 2) YAML export & re-import (even after deleting DB records, bundle restores API + routes + policies without touching secret value)
    const yamlRes = await exportGitOps(
      new Request("http://localhost/api/v1/export?format=yaml", {
        headers: { "x-actor-id": "admin" },
      })
    );
    expect(yamlRes.status).toBe(200);
    expect(yamlRes.headers.get("content-type")).toContain("yaml");
    const yamlText = await yamlRes.text();
    expect(yamlText).not.toContain(secretPlaintext);

    const parsedYaml = yaml.parse(yamlText) as { schemaVersion: string };
    expect(parsedYaml.schemaVersion).toBe("gateway.gitops/v1");

    const db = getDb();
    await db.delete(policies).where(eq(policies.id, attachedPolId));
    await db.delete(routes).where(eq(routes.apiId, apiId));
    await db.delete(apis).where(eq(apis.id, apiId));

    const importRes = await importGitOps(
      new Request("http://localhost/api/v1/import", {
        method: "POST",
        headers: {
          "content-type": "application/yaml",
          "x-actor-id": "admin",
        },
        body: yamlText,
      })
    );
    expect(importRes.status).toBe(200);
    const importJson = (await importRes.json()) as {
      summary: {
        apisUpserted: number;
        routesUpserted: number;
        policiesUpserted: number;
        secretPlaceholdersPending: Array<{ env: string; name: string }>;
      };
    };
    expect(importJson.summary.apisUpserted).toBeGreaterThanOrEqual(1);
    expect(
      importJson.summary.secretPlaceholdersPending.some(
        (s) => s.name === "M10_01_SECRET_KEY"
      )
    ).toBe(true);

    // Existing secret ciphertext in PostgreSQL remains intact after importing null skeleton!
    const secretRow = await db
      .select()
      .from(aliases)
      .where(eq(aliases.id, secretAliasId))
      .limit(1);
    expect(decryptAliasValue(secretRow[0].valueEncrypted)).toBe(secretPlaintext);
  });

  it("resyncs OpenAPI routes cleanly while preserving existing route IDs and attached policies", async () => {
    const newOpenApiYaml = `
openapi: "3.0.3"
info:
  title: GitOps Orders v2
  version: "2.0.0"
servers:
  - url: http://127.0.0.1:9000/v1/gitops-orders
paths:
  /:
    get:
      summary: Existing GET preserved
  /{id}/cancel:
    post:
      summary: New POST route added
`;

    const resyncRes = await resyncOpenApi(
      new Request("http://localhost/api/v1/openapi/resync", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-actor-id": "admin",
        },
        body: JSON.stringify({
          apiId,
          spec: newOpenApiYaml,
          pruneRemovedRoutes: false,
        }),
      })
    );
    expect(resyncRes.status).toBe(200);

    const resyncJson = (await resyncRes.json()) as {
      data: {
        api: { version: string; name: string };
        preservedRouteIds: string[];
        addedRoutes: Array<{ id: string; method: string; pathPattern: string }>;
      };
    };

    expect(resyncJson.data.api.version).toBe("2.0.0");
    expect(resyncJson.data.preservedRouteIds).toContain(oldRouteId);
    expect(resyncJson.data.addedRoutes).toHaveLength(1);
    expect(resyncJson.data.addedRoutes[0].method).toBe("POST");
    expect(resyncJson.data.addedRoutes[0].pathPattern).toBe(
      "/v1/gitops-orders/{id}/cancel"
    );

    // Verify policy attached to oldRouteId survived intact
    const db = getDb();
    const attached = await db
      .select()
      .from(policies)
      .where(eq(policies.id, attachedPolId))
      .limit(1);
    expect(attached).toHaveLength(1);
    expect(attached[0].scopeId).toBe(oldRouteId);
  });

  it("enforces MANAGE_SECURITY privilege on YAML and wrapped bundle GitOps imports", async () => {
    const db = getDb();
    const apiDevTeamId = "team_m10_01_apidev";
    await db.delete(teamMembers).where(eq(teamMembers.teamId, apiDevTeamId));
    await db.delete(teams).where(eq(teams.id, apiDevTeamId));
    await db.insert(teams).values({
      id: apiDevTeamId,
      name: "M10-01 API Developers Only",
      privileges: ["MANAGE_APIS", "MANAGE_POLICIES"],
    });
    await db.insert(teamMembers).values({
      id: "tm_m10_01_dev",
      teamId: apiDevTeamId,
      actorId: "api-dev-no-sec",
      role: "DEVELOPER",
    });

    try {
      const yamlWithStage1 = yaml.stringify({
        schemaVersion: "gateway.gitops/v1",
        apis: [],
        policies: [
          {
            id: "pol_yaml_sec_test",
            scopeType: "GLOBAL",
            scopeId: null,
            stage: 1,
            policyType: "THREAT_PROTECTION",
            configJson: { ip_denylist: ["198.51.100.1"] },
            enabled: true,
            priority: 0,
          },
        ],
        policyTemplates: [],
        aliases: [],
      });

      const yamlDenyRes = await importGitOps(
        new Request("http://localhost/api/v1/import", {
          method: "POST",
          headers: {
            "content-type": "application/yaml",
            "x-actor-id": "api-dev-no-sec",
          },
          body: yamlWithStage1,
        })
      );
      expect(yamlDenyRes.status).toBe(403);

      const wrappedAliasRes = await importGitOps(
        new Request("http://localhost/api/v1/import", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-actor-id": "api-dev-no-sec",
          },
          body: JSON.stringify({
            bundle: yaml.stringify({
              schemaVersion: "gateway.gitops/v1",
              apis: [],
              policies: [],
              policyTemplates: [],
              aliases: [
                {
                  env: "DEV",
                  name: "UNAUTHORIZED_ALIAS",
                  isSecret: true,
                  value: "pwned-secret",
                },
              ],
            }),
          }),
        })
      );
      expect(wrappedAliasRes.status).toBe(403);
    } finally {
      await db.delete(teamMembers).where(eq(teamMembers.teamId, apiDevTeamId));
      await db.delete(teams).where(eq(teams.id, apiDevTeamId));
    }
  });
});
