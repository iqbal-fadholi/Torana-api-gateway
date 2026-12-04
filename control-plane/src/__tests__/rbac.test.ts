import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ne } from "drizzle-orm";
import { NextRequest } from "next/server";
import {
  aliases,
  apis,
  auditLogs,
  ensureDatabaseSchema,
  getDb,
  policies,
  teams,
} from "@/db";
import { POST as postTeam, GET as getTeams } from "@/app/api/v1/teams/route";
import { DELETE as deleteTeam } from "@/app/api/v1/teams/[id]/route";
import { POST as postApi } from "@/app/api/v1/apis/route";
import { POST as postPolicy } from "@/app/api/v1/policies/route";
import {
  DELETE as deletePolicy,
  PATCH as patchPolicy,
} from "@/app/api/v1/policies/[id]/route";
import { POST as postAlias } from "@/app/api/v1/aliases/route";
import {
  DELETE as deleteAlias,
  PATCH as patchAlias,
} from "@/app/api/v1/aliases/[id]/route";
import { GET as getAuditLogs } from "@/app/api/v1/audit-logs/route";

process.env.DATABASE_URL ??=
  "postgresql://gateway:gateway_dev_password@127.0.0.1:5432/gateway_cp";

function makeReq(
  url: string,
  method: string,
  body?: unknown,
  actorId?: string,
  teamId?: string
): NextRequest {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (actorId) headers["x-actor-id"] = actorId;
  if (teamId) headers["x-team-id"] = teamId;
  return new NextRequest(url, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

async function resetTestRows() {
  const db = getDb();
  await db.delete(policies);
  await db.delete(aliases);
  await db.delete(apis);
  await db.delete(auditLogs);
  await db.delete(teams).where(ne(teams.id, "team_platform_admin"));
}

describe("M6-02 RBAC (Teams & Functional Privileges) & Audit Trail", () => {
  beforeAll(async () => {
    await ensureDatabaseSchema();
    await resetTestRows();
  });

  afterAll(async () => {
    await resetTestRows();
  });

  it("rejects sensitive mutations (Threat Protection & Aliases) with 403 for actors lacking MANAGE_SECURITY and allows Security team", async () => {
    // 1. Seed non-security API Developer team & Security Ops team
    const devTeamRes = await postTeam(
      makeReq("http://localhost/api/v1/teams", "POST", {
        name: "API Developers",
        privileges: ["MANAGE_APIS", "MANAGE_POLICIES"],
        members: ["dev-alice"],
      })
    );
    expect(devTeamRes.status).toBe(201);
    const devTeamId = ((await devTeamRes.json()) as { data: { id: string } }).data.id;

    const secTeamRes = await postTeam(
      makeReq("http://localhost/api/v1/teams", "POST", {
        name: "Security Ops",
        privileges: ["MANAGE_SECURITY", "VIEW_ANALYTICS"],
        members: ["sec-bob"],
      })
    );
    expect(secTeamRes.status).toBe(201);
    const secTeamId = ((await secTeamRes.json()) as { data: { id: string } }).data.id;

    // 2. Non-privileged developer CAN create an API and a Stage 5 Routing policy
    const apiRes = await postApi(
      makeReq(
        "http://localhost/api/v1/apis",
        "POST",
        {
          name: "RBAC Orders API",
          slug: "rbac-orders",
          basePath: "/rbac-orders",
          status: "ACTIVE",
        },
        "dev-alice"
      )
    );
    expect(apiRes.status).toBe(201);
    const apiId = ((await apiRes.json()) as { data: { id: string } }).data.id;

    const routingPolRes = await postPolicy(
      makeReq(
        "http://localhost/api/v1/policies",
        "POST",
        {
          scopeType: "API",
          scopeId: apiId,
          stage: 5,
          policyType: "ROUTING",
          configJson: { upstream_url: "http://127.0.0.1:9000" },
        },
        "dev-alice"
      )
    );
    expect(routingPolRes.status).toBe(201);

    // 3. Developer WITHOUT MANAGE_SECURITY is REJECTED (403) when mutating Stage 1 Threat Protection or Aliases
    const blockedThreatPost = await postPolicy(
      makeReq(
        "http://localhost/api/v1/policies",
        "POST",
        {
          scopeType: "GLOBAL",
          stage: 1,
          policyType: "THREAT_PROTECTION",
          configJson: { max_body_bytes: 2048 },
        },
        "dev-alice"
      )
    );
    expect(blockedThreatPost.status).toBe(403);

    const blockedAliasPost = await postAlias(
      makeReq(
        "http://localhost/api/v1/aliases",
        "POST",
        {
          env: "PROD",
          name: "DB_SECRET",
          value: "s3cr3t",
          isSecret: true,
        },
        "dev-alice"
      )
    );
    expect(blockedAliasPost.status).toBe(403);

    // 4. Unknown actor with no team membership gets 403 across endpoints
    const rogueReq = await postApi(
      makeReq(
        "http://localhost/api/v1/apis",
        "POST",
        { name: "Rogue", slug: "rogue", basePath: "/rogue" },
        "rogue-user"
      )
    );
    expect(rogueReq.status).toBe(403);

    // 5. Security Ops member (MANAGE_SECURITY) SUCCEEDS creating, updating, and deleting Threat Protection & Aliases
    const threatRes = await postPolicy(
      makeReq(
        "http://localhost/api/v1/policies",
        "POST",
        {
          scopeType: "GLOBAL",
          stage: 1,
          policyType: "THREAT_PROTECTION",
          configJson: { max_body_bytes: 4096 },
        },
        "sec-bob"
      )
    );
    expect(threatRes.status).toBe(201);
    const threatId = ((await threatRes.json()) as { data: { id: string } }).data.id;

    // Developer STILL cannot tamper with or delete the Threat Protection policy (403)
    expect(
      (
        await patchPolicy(
          makeReq(
            `http://localhost/api/v1/policies/${threatId}`,
            "PATCH",
            { enabled: false },
            "dev-alice"
          ),
          { params: Promise.resolve({ id: threatId }) }
        )
      ).status
    ).toBe(403);
    expect(
      (
        await deletePolicy(
          makeReq(`http://localhost/api/v1/policies/${threatId}`, "DELETE", undefined, "dev-alice"),
          { params: Promise.resolve({ id: threatId }) }
        )
      ).status
    ).toBe(403);

    // Security Ops CAN update/delete it & create/update/delete aliases
    const aliasRes = await postAlias(
      makeReq(
        "http://localhost/api/v1/aliases",
        "POST",
        { env: "PROD", name: "JWT_PUBLIC_KEY", value: "pem-value", isSecret: false },
        "sec-bob"
      )
    );
    expect(aliasRes.status).toBe(201);
    const aliasId = ((await aliasRes.json()) as { data: { id: string } }).data.id;

    expect(
      (
        await patchAlias(
          makeReq(
            `http://localhost/api/v1/aliases/${aliasId}`,
            "PATCH",
            { value: "pem-v2" },
            "sec-bob"
          ),
          { params: Promise.resolve({ id: aliasId }) }
        )
      ).status
    ).toBe(200);

    expect(
      (
        await deleteAlias(
          makeReq(`http://localhost/api/v1/aliases/${aliasId}`, "DELETE", undefined, "sec-bob"),
          { params: Promise.resolve({ id: aliasId }) }
        )
      ).status
    ).toBe(200);

    // Team list shows both teams + platform admin
    const teamsRes = await getTeams(makeReq("http://localhost/api/v1/teams", "GET", undefined, "sec-bob"));
    expect(teamsRes.status).toBe(200);

    // Verify all successful mutations are recorded in audit_logs with actor attribution
    const auditsRes = await getAuditLogs(
      makeReq("http://localhost/api/v1/audit-logs", "GET", undefined, "sec-bob")
    );
    expect(auditsRes.status).toBe(200);
    const logs = ((await auditsRes.json()) as {
      data: Array<{ actor: string; action: string; resourceId: string }>;
    }).data;

    expect(logs.some((l) => l.actor === "dev-alice" && l.action === "CREATE_API")).toBe(true);
    expect(logs.some((l) => l.actor === "dev-alice" && l.action === "CREATE_POLICY")).toBe(true);
    expect(logs.some((l) => l.actor === "sec-bob" && l.action === "CREATE_POLICY")).toBe(true);
    expect(logs.some((l) => l.actor === "sec-bob" && l.action === "CREATE_ALIAS")).toBe(true);
    expect(logs.some((l) => l.actor === "sec-bob" && l.action === "DELETE_ALIAS")).toBe(true);

    // Clean up test teams
    await deleteTeam(makeReq(`http://localhost/api/v1/teams/${devTeamId}`, "DELETE"), {
      params: Promise.resolve({ id: devTeamId }),
    });
    await deleteTeam(makeReq(`http://localhost/api/v1/teams/${secTeamId}`, "DELETE"), {
      params: Promise.resolve({ id: secTeamId }),
    });
  });
});
