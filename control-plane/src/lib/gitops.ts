import { and, eq } from "drizzle-orm";
import yaml from "yaml";
import { ensureDatabaseSchema, getDb } from "@/db";
import { aliases, apis, policies, policyTemplates, routes } from "@/db/schema";
import { newId, recordAuditLog } from "@/lib/api-helpers";
import { decryptAliasValue, encryptAliasValue } from "@/lib/crypto";
import { parseOpenApiSpec } from "@/lib/openapi";
import { gitopsBundleSchema } from "@/lib/validation";

export interface GitOpsBundle {
  schemaVersion: "gateway.gitops/v1";
  exportedAt: string;
  apis: Array<{
    id: string;
    name: string;
    slug: string;
    version: string;
    protocol: string;
    basePath: string;
    status: string;
    tags: string[];
    routes: Array<{
      id: string;
      method: string;
      pathPattern: string;
      mockEnabled: boolean;
      mockResponseJson: unknown;
    }>;
  }>;
  policies: Array<{
    id: string;
    scopeType: string;
    scopeId: string | null;
    stage: number;
    policyType: string;
    configJson: Record<string, unknown>;
    enabled: boolean;
    priority: number;
  }>;
  policyTemplates: Array<{
    id: string;
    name: string;
    description: string;
    policiesJson: Array<{
      stage: number;
      policy_type: string;
      config_json: Record<string, unknown>;
      enabled?: boolean;
    }>;
  }>;
  aliases: Array<{
    env: string;
    name: string;
    isSecret: boolean;
    value: string | null;
    placeholder: string;
  }>;
}

export async function exportGitOpsBundle(
  format: "json" | "yaml" = "json"
): Promise<{ bundle: GitOpsBundle; serialized: string }> {
  await ensureDatabaseSchema();
  const db = getDb();

  const [apiRows, routeRows, policyRows, templateRows, aliasRows] = await Promise.all([
    db.select().from(apis),
    db.select().from(routes),
    db.select().from(policies),
    db.select().from(policyTemplates),
    db.select().from(aliases),
  ]);

  const sortedApis = [...apiRows].sort((a, b) => a.slug.localeCompare(b.slug) || a.id.localeCompare(b.id));

  const bundle: GitOpsBundle = {
    schemaVersion: "gateway.gitops/v1",
    exportedAt: new Date().toISOString(),
    apis: sortedApis.map((api) => ({
      id: api.id,
      name: api.name,
      slug: api.slug,
      version: api.version,
      protocol: api.protocol,
      basePath: api.basePath,
      status: api.status,
      tags: [...api.tags],
      routes: routeRows
        .filter((r) => r.apiId === api.id)
        .sort(
          (a, b) =>
            a.pathPattern.localeCompare(b.pathPattern) ||
            a.method.localeCompare(b.method) ||
            a.id.localeCompare(b.id)
        )
        .map((r) => ({
          id: r.id,
          method: r.method,
          pathPattern: r.pathPattern,
          mockEnabled: r.mockEnabled,
          mockResponseJson: r.mockResponseJson ?? null,
        })),
    })),
    policies: [...policyRows]
      .sort(
        (a, b) =>
          a.stage - b.stage ||
          a.scopeType.localeCompare(b.scopeType) ||
          (a.scopeId ?? "").localeCompare(b.scopeId ?? "") ||
          a.id.localeCompare(b.id)
      )
      .map((p) => ({
        id: p.id,
        scopeType: p.scopeType,
        scopeId: p.scopeId ?? null,
        stage: p.stage,
        policyType: p.policyType,
        configJson: p.configJson,
        enabled: p.enabled,
        priority: p.priority,
      })),
    policyTemplates: [...templateRows]
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((t) => ({
        id: t.id,
        name: t.name,
        description: t.description,
        policiesJson: t.policiesJson,
      })),
    aliases: [...aliasRows]
      .sort((a, b) => a.env.localeCompare(b.env) || a.name.localeCompare(b.name))
      .map((a) => ({
        env: a.env,
        name: a.name,
        isSecret: a.isSecret,
        // Hard security invariant: secret alias plaintext values are NEVER exported
        value: a.isSecret ? null : decryptAliasValue(a.valueEncrypted),
        placeholder: `\${alias.${a.name}}`,
      })),
  };

  const serialized =
    format === "yaml" ? yaml.stringify(bundle) : JSON.stringify(bundle, null, 2);
  return { bundle, serialized };
}

export function parseGitOpsBundleInput(rawInput: unknown) {
  let candidate: unknown = rawInput;
  if (typeof candidate === "string") {
    const rawText = candidate;
    try {
      candidate = JSON.parse(rawText) as unknown;
    } catch {
      candidate = yaml.parse(rawText) as unknown;
    }
  } else if (
    candidate &&
    typeof candidate === "object" &&
    "bundle" in (candidate as Record<string, unknown>)
  ) {
    const inner = (candidate as { bundle: unknown }).bundle;
    if (typeof inner === "string") {
      try {
        candidate = JSON.parse(inner) as unknown;
      } catch {
        candidate = yaml.parse(inner) as unknown;
      }
    } else {
      candidate = inner;
    }
  }

  const parsed = gitopsBundleSchema.safeParse(candidate);
  if (!parsed.success) {
    return {
      ok: false as const,
      errors: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`),
    };
  }

  return {
    ok: true as const,
    bundle: parsed.data,
  };
}

export async function importGitOpsBundle(params: {
  rawInput: unknown;
  actor: string;
  teamId?: string | null;
}) {
  const parsed = parseGitOpsBundleInput(params.rawInput);
  if (!parsed.ok) {
    return parsed;
  }

  await ensureDatabaseSchema();
  const db = getDb();
  const bundle = parsed.bundle;
  let apisUpserted = 0;
  let routesUpserted = 0;
  let policiesUpserted = 0;
  let templatesUpserted = 0;
  let aliasesUpserted = 0;
  const secretPlaceholdersPending: Array<{ env: string; name: string }> = [];

  for (const apiItem of bundle.apis) {
    await db
      .insert(apis)
      .values({
        id: apiItem.id,
        name: apiItem.name,
        slug: apiItem.slug,
        version: apiItem.version,
        protocol: apiItem.protocol,
        basePath: apiItem.basePath,
        status: apiItem.status,
        tags: apiItem.tags,
      })
      .onConflictDoUpdate({
        target: apis.id,
        set: {
          name: apiItem.name,
          slug: apiItem.slug,
          version: apiItem.version,
          protocol: apiItem.protocol,
          basePath: apiItem.basePath,
          status: apiItem.status,
          tags: apiItem.tags,
          updatedAt: new Date(),
        },
      });
    apisUpserted += 1;

    for (const rt of apiItem.routes) {
      await db
        .insert(routes)
        .values({
          id: rt.id,
          apiId: apiItem.id,
          method: rt.method,
          pathPattern: rt.pathPattern,
          mockEnabled: rt.mockEnabled,
          mockResponseJson: (rt.mockResponseJson ?? null) as
            | (typeof routes.$inferInsert)["mockResponseJson"]
            | null,
        })
        .onConflictDoUpdate({
          target: routes.id,
          set: {
            apiId: apiItem.id,
            method: rt.method,
            pathPattern: rt.pathPattern,
            mockEnabled: rt.mockEnabled,
            mockResponseJson: (rt.mockResponseJson ?? null) as
              | (typeof routes.$inferInsert)["mockResponseJson"]
              | null,
            updatedAt: new Date(),
          },
        });
      routesUpserted += 1;
    }
  }

  for (const pol of bundle.policies) {
    await db
      .insert(policies)
      .values({
        id: pol.id,
        scopeType: pol.scopeType,
        scopeId: pol.scopeId ?? null,
        stage: pol.stage,
        policyType: pol.policyType,
        configJson: pol.configJson,
        enabled: pol.enabled,
        priority: pol.priority,
      })
      .onConflictDoUpdate({
        target: policies.id,
        set: {
          scopeType: pol.scopeType,
          scopeId: pol.scopeId ?? null,
          stage: pol.stage,
          policyType: pol.policyType,
          configJson: pol.configJson,
          enabled: pol.enabled,
          priority: pol.priority,
          updatedAt: new Date(),
        },
      });
    policiesUpserted += 1;
  }

  for (const tpl of bundle.policyTemplates) {
    await db
      .insert(policyTemplates)
      .values({
        id: tpl.id,
        name: tpl.name,
        description: tpl.description,
        policiesJson: tpl.policiesJson,
      })
      .onConflictDoUpdate({
        target: policyTemplates.id,
        set: {
          name: tpl.name,
          description: tpl.description,
          policiesJson: tpl.policiesJson,
          updatedAt: new Date(),
        },
      });
    templatesUpserted += 1;
  }

  for (const al of bundle.aliases) {
    if (typeof al.value === "string" && al.value.length > 0) {
      const envVal = al.env ?? "DEV";
      const existing = await db
        .select()
        .from(aliases)
        .where(and(eq(aliases.env, envVal), eq(aliases.name, al.name)))
        .limit(1);

      const encrypted = encryptAliasValue(al.value);
      if (existing[0]) {
        await db
          .update(aliases)
          .set({
            valueEncrypted: encrypted,
            isSecret: al.isSecret,
            updatedAt: new Date(),
          })
          .where(eq(aliases.id, existing[0].id));
      } else {
        await db.insert(aliases).values({
          id: newId("al"),
          env: envVal,
          name: al.name,
          valueEncrypted: encrypted,
          isSecret: al.isSecret,
        });
      }
      aliasesUpserted += 1;
    } else {
      secretPlaceholdersPending.push({ env: al.env ?? "DEV", name: al.name });
    }
  }

  await recordAuditLog({
    actor: params.actor,
    teamId: params.teamId ?? null,
    action: "IMPORT_GITOPS_BUNDLE",
    resourceType: "gitops_bundle",
    resourceId: bundle.schemaVersion,
    details: {
      apisUpserted,
      routesUpserted,
      policiesUpserted,
      templatesUpserted,
      aliasesUpserted,
      secretPlaceholdersPending,
    },
  });

  return {
    ok: true as const,
    summary: {
      apisUpserted,
      routesUpserted,
      policiesUpserted,
      templatesUpserted,
      aliasesUpserted,
      secretPlaceholdersPending,
    },
  };
}

export async function resyncOpenApiApi(params: {
  apiId: string;
  spec: Record<string, unknown> | string;
  basePath?: string;
  upstreamUrl?: string;
  pruneRemovedRoutes?: boolean;
  actor: string;
  teamId?: string | null;
}) {
  await ensureDatabaseSchema();
  const db = getDb();

  const existingApiRows = await db
    .select()
    .from(apis)
    .where(eq(apis.id, params.apiId))
    .limit(1);
  if (!existingApiRows[0]) {
    return { ok: false as const, status: 404, error: "API not found" };
  }
  const existingApi = existingApiRows[0];

  const parsedSpec = parseOpenApiSpec(params.spec, {
    slug: existingApi.slug,
    basePath: params.basePath ?? existingApi.basePath,
    upstreamUrl: params.upstreamUrl,
  });

  const [updatedApi] = await db
    .update(apis)
    .set({
      name: parsedSpec.title,
      version: parsedSpec.version,
      basePath: parsedSpec.basePath,
      openapiSpecJson: parsedSpec.rawSpec,
      updatedAt: new Date(),
    })
    .where(eq(apis.id, existingApi.id))
    .returning();

  const existingRoutes = await db
    .select()
    .from(routes)
    .where(eq(routes.apiId, existingApi.id));

  const existingByKey = new Map(
    existingRoutes.map((r) => [`${r.method.toUpperCase()}:${r.pathPattern}`, r])
  );
  const incomingKeys = new Set<string>();

  const preservedRouteIds: string[] = [];
  const addedRoutes: Array<typeof routes.$inferSelect> = [];
  const removedRouteIds: string[] = [];

  for (const incoming of parsedSpec.routes) {
    const key = `${incoming.method.toUpperCase()}:${incoming.pathPattern}`;
    incomingKeys.add(key);

    const existing = existingByKey.get(key);
    if (existing) {
      // Preserve existing route.id so all attached METHOD / RESOURCE policies remain intact!
      preservedRouteIds.push(existing.id);
    } else {
      const [inserted] = await db
        .insert(routes)
        .values({
          id: newId("rt"),
          apiId: existingApi.id,
          method: incoming.method,
          pathPattern: incoming.pathPattern,
          mockEnabled: false,
          mockResponseJson: null,
        })
        .returning();
      addedRoutes.push(inserted);
    }
  }

  if (params.pruneRemovedRoutes) {
    for (const oldRoute of existingRoutes) {
      const key = `${oldRoute.method.toUpperCase()}:${oldRoute.pathPattern}`;
      if (!incomingKeys.has(key)) {
        await db.delete(routes).where(eq(routes.id, oldRoute.id));
        removedRouteIds.push(oldRoute.id);
      }
    }
  }

  await recordAuditLog({
    actor: params.actor,
    teamId: params.teamId ?? null,
    action: "RESYNC_OPENAPI",
    resourceType: "api",
    resourceId: existingApi.id,
    details: {
      preservedRouteCount: preservedRouteIds.length,
      addedRouteCount: addedRoutes.length,
      removedRouteCount: removedRouteIds.length,
    },
  });

  return {
    ok: true as const,
    data: {
      api: updatedApi,
      preservedRouteIds,
      addedRoutes,
      removedRouteIds,
    },
  };
}
