import { z } from "zod";

export const httpMethodSchema = z.enum([
  "GET",
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
  "OPTIONS",
  "HEAD",
]);

export const apiProtocolSchema = z.enum(["REST", "WEBSOCKET", "GRAPHQL", "GRPC"]);
export const apiStatusSchema = z.enum(["DRAFT", "ACTIVE", "DEPRECATED"]);
export const policyScopeSchema = z.enum(["GLOBAL", "API", "RESOURCE", "METHOD"]);
export const aliasEnvSchema = z.enum(["DEV", "STAGING", "PROD"]);
export const appStatusSchema = z.enum(["ACTIVE", "SUSPENDED"]);

export const createApiSchema = z.object({
  id: z.string().min(1).optional(),
  name: z.string().min(1).max(120),
  slug: z
    .string()
    .min(1)
    .max(80)
    .regex(/^[a-z0-9-]+$/),
  version: z.string().min(1).max(20).default("v1"),
  protocol: apiProtocolSchema.default("REST"),
  basePath: z.string().min(1).startsWith("/"),
  status: apiStatusSchema.default("DRAFT"),
  openapiSpecJson: z.record(z.unknown()).nullable().optional(),
  tags: z.array(z.string().min(1)).default([]),
});

export const updateApiSchema = createApiSchema
  .omit({ id: true })
  .partial()
  .refine((data) => Object.keys(data).length > 0, {
    message: "At least one field must be provided",
  });

export const mockRuleMatchSchema = z.object({
  source: z.enum(["HEADER", "QUERY", "JWT_CLAIM"]),
  key: z.string().min(1),
  operator: z.enum(["EQUALS", "PREFIX", "REGEX", "EXISTS"]).optional(),
  value: z.string().optional(),
});

export const mockRuleSchema = z.object({
  match: mockRuleMatchSchema.optional(),
  status_code: z.number().int().min(100).max(599).optional(),
  headers: z.record(z.string()).optional(),
  body: z.unknown().optional(),
});

export const mockResponseSchema = z
  .object({
    status_code: z.number().int().min(100).max(599).optional(),
    headers: z.record(z.string()).optional(),
    body: z.unknown().optional(),
    rules: z.array(mockRuleSchema).optional(),
  })
  .nullable()
  .optional();

export const createRouteSchema = z.object({
  id: z.string().min(1).optional(),
  apiId: z.string().min(1),
  method: httpMethodSchema,
  pathPattern: z.string().min(1).startsWith("/"),
  mockEnabled: z.boolean().default(false),
  mockResponseJson: mockResponseSchema,
});

export const updateRouteSchema = createRouteSchema
  .omit({ id: true, apiId: true })
  .partial()
  .refine((data) => Object.keys(data).length > 0, {
    message: "At least one field must be provided",
  });

export const createPolicySchema = z.object({
  id: z.string().min(1).optional(),
  scopeType: policyScopeSchema,
  scopeId: z.string().min(1).nullable().optional(),
  stage: z.number().int().min(1).max(8),
  policyType: z.string().min(1).max(80),
  configJson: z.record(z.unknown()),
  enabled: z.boolean().default(true),
  priority: z.number().int().default(0),
});

export const updatePolicySchema = createPolicySchema
  .omit({ id: true })
  .partial()
  .refine((data) => Object.keys(data).length > 0, {
    message: "At least one field must be provided",
  });

export const createPolicyTemplateSchema = z.object({
  id: z.string().min(1).optional(),
  name: z.string().min(1).max(120),
  description: z.string().max(500).default(""),
  policiesJson: z
    .array(
      z.object({
        stage: z.number().int().min(1).max(8),
        policy_type: z.string().min(1),
        config_json: z.record(z.unknown()),
        enabled: z.boolean().optional(),
      })
    )
    .min(1),
});

export const createAliasSchema = z.object({
  id: z.string().min(1).optional(),
  env: aliasEnvSchema.default("DEV"),
  name: z
    .string()
    .min(1)
    .max(80)
    .regex(/^[A-Z0-9_]+$/),
  value: z.string().min(1),
  isSecret: z.boolean().default(false),
});

export const updateAliasSchema = z
  .object({
    env: aliasEnvSchema.optional(),
    name: z
      .string()
      .min(1)
      .max(80)
      .regex(/^[A-Z0-9_]+$/)
      .optional(),
    value: z.string().min(1).optional(),
    isSecret: z.boolean().optional(),
  })
  .refine((data) => Object.keys(data).length > 0, {
    message: "At least one field must be provided",
  });

export const createApplicationSchema = z.object({
  id: z.string().min(1).optional(),
  name: z.string().min(1).max(120),
  ownerTeamId: z.string().min(1).nullable().optional(),
  apiKey: z.string().min(8).optional(),
  oauthClientId: z.string().min(1).nullable().optional(),
  allowedIps: z.array(z.string().min(1)).default([]),
  status: appStatusSchema.default("ACTIVE"),
});

export const updateApplicationSchema = z
  .object({
    name: z.string().min(1).max(120).optional(),
    ownerTeamId: z.string().min(1).nullable().optional(),
    rotateApiKey: z.boolean().optional(),
    gracePeriodSeconds: z.number().int().min(0).max(31_536_000).optional(),
    gracePeriodHours: z.number().min(0).max(8_760).optional(),
    revokeKeyId: z.string().min(1).optional(),
    oauthClientId: z.string().min(1).nullable().optional(),
    allowedIps: z.array(z.string().min(1)).optional(),
    status: appStatusSchema.optional(),
  })
  .refine((data) => Object.keys(data).length > 0, {
    message: "At least one field must be provided",
  });

export const publishSnapshotSchema = z.object({
  env: aliasEnvSchema.default("DEV"),
  publishedBy: z.string().min(1).default("admin"),
  releaseNote: z.string().trim().max(500).optional(),
});

export const discardDraftTargetSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("GLOBAL_SECURITY") }),
  z.object({ kind: z.literal("ROUTE"), routeId: z.string().min(1) }),
  z.object({ kind: z.literal("APPLICATION"), appId: z.string().min(1) }),
]);

export const discardDraftSchema = z.object({
  env: aliasEnvSchema.optional(),
  target: discardDraftTargetSchema.optional(),
});

export const promoteSnapshotSchema = z.object({
  sourceEnv: aliasEnvSchema.default("DEV"),
  targetEnv: aliasEnvSchema,
  action: z.enum(["preflight", "promote"]).default("preflight"),
  publishedBy: z.string().min(1).optional(),
});

export const openApiResyncSchema = z.object({
  apiId: z.string().min(1),
  spec: z.union([z.record(z.unknown()), z.string().min(1)]),
  basePath: z.string().min(1).startsWith("/").optional(),
  upstreamUrl: z.string().min(1).optional(),
  pruneRemovedRoutes: z.boolean().default(false),
});

export const gitopsBundleSchema = z.object({
  schemaVersion: z.literal("gateway.gitops/v1").default("gateway.gitops/v1"),
  exportedAt: z.string().optional(),
  apis: z
    .array(
      z.object({
        id: z.string().min(1),
        name: z.string().min(1),
        slug: z.string().min(1),
        version: z.string().min(1).default("v1"),
        protocol: apiProtocolSchema.default("REST"),
        basePath: z.string().min(1).startsWith("/"),
        status: apiStatusSchema.default("ACTIVE"),
        tags: z.array(z.string()).default([]),
        routes: z
          .array(
            z.object({
              id: z.string().min(1),
              method: httpMethodSchema,
              pathPattern: z.string().min(1).startsWith("/"),
              mockEnabled: z.boolean().default(false),
              mockResponseJson: mockResponseSchema.optional(),
            })
          )
          .default([]),
      })
    )
    .default([]),
  policies: z
    .array(
      z.object({
        id: z.string().min(1),
        scopeType: policyScopeSchema,
        scopeId: z.string().nullable().optional(),
        stage: z.number().int().min(1).max(8),
        policyType: z.string().min(1),
        configJson: z.record(z.unknown()),
        enabled: z.boolean().default(true),
        priority: z.number().int().default(0),
      })
    )
    .default([]),
  policyTemplates: z
    .array(
      z.object({
        id: z.string().min(1),
        name: z.string().min(1),
        description: z.string().default(""),
        policiesJson: z.array(
          z.object({
            stage: z.number().int().min(1).max(8),
            policy_type: z.string().min(1),
            config_json: z.record(z.unknown()),
            enabled: z.boolean().optional(),
          })
        ),
      })
    )
    .default([]),
  aliases: z
    .array(
      z.object({
        env: aliasEnvSchema.default("DEV"),
        name: z.string().min(1).regex(/^[A-Z0-9_]+$/),
        isSecret: z.boolean().default(false),
        value: z.string().nullable().optional(),
        placeholder: z.string().optional(),
      })
    )
    .default([]),
});

export const executePlaygroundSchema = z.object({
  method: httpMethodSchema,
  path: z.string().min(1).startsWith("/"),
  targetUrl: z.string().url().optional(),
  headers: z.record(z.string()).optional(),
  apiKey: z.string().optional(),
  bearerToken: z.string().optional(),
  body: z.string().optional(),
  timeoutMs: z.number().int().min(500).max(30000).optional(),
});

export const openApiImportSchema = z.object({
  spec: z.union([z.record(z.unknown()), z.string().min(1)]),
  slug: z
    .string()
    .min(1)
    .max(80)
    .regex(/^[a-z0-9-]+$/)
    .optional(),
  basePath: z.string().min(1).startsWith("/").optional(),
  status: apiStatusSchema.default("ACTIVE"),
  upstreamUrl: z.string().min(1).optional(),
  createRoutingPolicy: z.boolean().default(true),
});

export const packageStatusSchema = z.enum(["ACTIVE", "ARCHIVED"]);
export const subscriptionStatusSchema = z.enum(["ACTIVE", "SUSPENDED", "CANCELLED"]);

export const createPackageSchema = z.object({
  id: z.string().min(1).optional(),
  name: z.string().min(1).max(120),
  description: z.string().max(500).default(""),
  apiIds: z.array(z.string().min(1)).default([]),
  status: packageStatusSchema.default("ACTIVE"),
});

export const updatePackageSchema = createPackageSchema
  .omit({ id: true })
  .partial()
  .refine((data) => Object.keys(data).length > 0, {
    message: "At least one field must be provided",
  });

export const createPlanSchema = z.object({
  id: z.string().min(1).optional(),
  packageId: z.string().min(1),
  name: z.string().min(1).max(120),
  rateLimitRpm: z.number().int().min(1),
  monthlyQuota: z.number().int().min(1),
  priceMonthlyCents: z.number().int().min(0).default(0),
  status: packageStatusSchema.default("ACTIVE"),
});

export const updatePlanSchema = createPlanSchema
  .omit({ id: true, packageId: true })
  .partial()
  .refine((data) => Object.keys(data).length > 0, {
    message: "At least one field must be provided",
  });

export const createSubscriptionSchema = z.object({
  id: z.string().min(1).optional(),
  applicationId: z.string().min(1),
  planId: z.string().min(1),
  status: subscriptionStatusSchema.default("ACTIVE"),
});

export const updateSubscriptionSchema = z
  .object({
    planId: z.string().min(1).optional(),
    status: subscriptionStatusSchema.optional(),
  })
  .refine((data) => Object.keys(data).length > 0, {
    message: "At least one field must be provided",
  });

export const functionalPrivilegeSchema = z.enum([
  "MANAGE_APIS",
  "MANAGE_POLICIES",
  "MANAGE_SECURITY",
  "MANAGE_PLANS",
  "VIEW_ANALYTICS",
]);

export const createTeamSchema = z.object({
  id: z.string().min(1).optional(),
  name: z.string().min(1).max(120),
  privileges: z.array(functionalPrivilegeSchema).min(1),
  members: z.array(z.string().min(1)).default([]),
});

export const updateTeamSchema = z
  .object({
    name: z.string().min(1).max(120).optional(),
    privileges: z.array(functionalPrivilegeSchema).min(1).optional(),
    members: z.array(z.string().min(1)).optional(),
  })
  .refine((data) => Object.keys(data).length > 0, {
    message: "At least one field must be provided",
  });

export const analyticsEventInputSchema = z.object({
  api_id: z.string().min(1),
  route_id: z.string().min(1).default("rt_custom"),
  consumer_id: z.string().min(1).default("anonymous"),
  method: z.string().min(1).default("GET"),
  path: z.string().min(1).default("/"),
  status: z.number().int().min(100).max(599),
  latency_ms: z.number().min(0),
  timestamp_ms: z.number().int().optional(),
});

export const ingestAnalyticsSchema = z.object({
  prefix: z.string().min(1).max(40).default("gw"),
  events: z.array(analyticsEventInputSchema).min(1).max(1000),
});

export const usernameSchema = z
  .string()
  .trim()
  .min(3, "Username must be at least 3 characters")
  .max(40, "Username must be at most 40 characters")
  .regex(
    /^[a-zA-Z0-9._-]+$/,
    "Username may only contain letters, numbers, dots, underscores, and hyphens"
  );

export const userStatusSchema = z.enum(["ACTIVE", "DISABLED"]);

export const setupAdminSchema = z.object({
  username: usernameSchema,
  email: z.string().trim().email("Valid email address is required").max(160),
  displayName: z.string().trim().min(2, "Display name is required").max(100),
  password: z
    .string()
    .min(8, "Password must be at least 8 characters")
    .max(128, "Password must be at most 128 characters"),
});

export const loginAuthSchema = z
  .object({
    identifier: z.string().trim().min(1).optional(),
    actorId: z.string().trim().min(1).optional(),
    password: z.string().min(1, "Password is required").max(128),
    rememberMe: z.boolean().optional().default(false),
    teamId: z.string().min(1).nullable().optional(),
    ttlSecs: z.number().int().min(60).max(604800).optional(),
  })
  .refine(
    (data) => Boolean((data.identifier ?? data.actorId)?.trim()),
    { message: "Username or email is required", path: ["identifier"] }
  );

export const changePasswordSchema = z
  .object({
    currentPassword: z.string().min(1, "Current password is required").max(128),
    newPassword: z
      .string()
      .min(8, "New password must be at least 8 characters")
      .max(128, "New password must be at most 128 characters"),
  })
  .refine((data) => data.currentPassword !== data.newPassword, {
    message: "New password must be different from your current password",
    path: ["newPassword"],
  });

export const createUserSchema = z.object({
  username: usernameSchema,
  email: z.string().trim().email("Valid email address is required").max(160),
  displayName: z.string().trim().min(2, "Display name is required").max(100),
  password: z
    .string()
    .min(8, "Password must be at least 8 characters")
    .max(128, "Password must be at most 128 characters"),
  teamIds: z.array(z.string().min(1)).min(1, "Assign at least one RBAC team"),
  mustChangePassword: z.boolean().default(true),
  status: userStatusSchema.default("ACTIVE"),
});

export const updateUserSchema = z
  .object({
    displayName: z.string().trim().min(2).max(100).optional(),
    email: z.string().trim().email().max(160).optional(),
    status: userStatusSchema.optional(),
    teamIds: z.array(z.string().min(1)).min(1).optional(),
    resetPassword: z
      .string()
      .min(8, "Password must be at least 8 characters")
      .max(128)
      .optional(),
    mustChangePassword: z.boolean().optional(),
    unlock: z.boolean().optional(),
  })
  .refine((data) => Object.keys(data).length > 0, {
    message: "At least one field must be provided",
  });
