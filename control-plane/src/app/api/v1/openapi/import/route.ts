import { NextRequest, NextResponse } from "next/server";
import { ensureDatabaseSchema, getDb } from "@/db";
import { apis, policies, routes } from "@/db/schema";
import {
  handleDbError,
  newId,
  parseJsonBody,
  recordAuditLog,
} from "@/lib/api-helpers";
import { parseOpenApiSpec } from "@/lib/openapi";
import { requirePrivilege } from "@/lib/rbac";
import { openApiImportSchema } from "@/lib/validation";

export async function POST(request: NextRequest) {
  const auth = await requirePrivilege(request, "MANAGE_APIS");
  if (!auth.ok) return auth.response;

  await ensureDatabaseSchema();
  const parsed = await parseJsonBody(request, openApiImportSchema);
  if (!parsed.ok) return parsed.response;

  let spec;
  try {
    spec = parseOpenApiSpec(parsed.data.spec, {
      slug: parsed.data.slug,
      basePath: parsed.data.basePath,
      upstreamUrl: parsed.data.upstreamUrl,
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Invalid OpenAPI spec" },
      { status: 400 }
    );
  }

  const { actor, teamId } = auth;
  const db = getDb();

  try {
    const apiId = newId("api");
    const [createdApi] = await db
      .insert(apis)
      .values({
        id: apiId,
        name: spec.title,
        slug: spec.slug,
        version: spec.version,
        protocol: "REST",
        basePath: spec.basePath,
        status: parsed.data.status ?? "ACTIVE",
        openapiSpecJson: spec.rawSpec,
        tags: ["openapi-3"],
      })
      .returning();

    const routeRows = spec.routes.map((route) => ({
      id: newId("rt"),
      apiId,
      method: route.method,
      pathPattern: route.pathPattern,
      mockEnabled: false,
      mockResponseJson: null,
    }));

    const createdRoutes = await db.insert(routes).values(routeRows).returning();

    let createdRoutingPolicy = null;
    if ((parsed.data.createRoutingPolicy ?? true) && spec.upstreamUrl) {
      const [policy] = await db
        .insert(policies)
        .values({
          id: newId("pol"),
          scopeType: "API",
          scopeId: apiId,
          stage: 5,
          policyType: "ROUTING",
          configJson: {
            upstream_url: spec.upstreamUrl,
            timeout_ms: 5000,
          },
          enabled: true,
          priority: 0,
        })
        .returning();
      createdRoutingPolicy = policy;
    }

    await recordAuditLog({
      actor,
      teamId,
      action: "IMPORT_OPENAPI",
      resourceType: "api",
      resourceId: createdApi.id,
      details: {
        apiName: createdApi.name,
        routeCount: createdRoutes.length,
        upstreamUrl: spec.upstreamUrl,
      },
    });

    return NextResponse.json(
      {
        data: {
          api: createdApi,
          routes: createdRoutes,
          routingPolicy: createdRoutingPolicy,
        },
      },
      { status: 201 }
    );
  } catch (err) {
    return handleDbError(err);
  }
}
