import {
  bigint,
  boolean,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import type { ConfigSnapshot } from "@/compiler/types";

export const apis = pgTable(
  "apis",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    slug: text("slug").notNull(),
    version: text("version").notNull().default("v1"),
    protocol: text("protocol").notNull().default("REST"),
    basePath: text("base_path").notNull(),
    status: text("status").notNull().default("DRAFT"),
    openapiSpecJson: jsonb("openapi_spec_json").$type<Record<string, unknown> | null>(),
    tags: jsonb("tags").$type<string[]>().notNull().default([]),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [uniqueIndex("apis_slug_version_idx").on(table.slug, table.version)]
);

export const routes = pgTable(
  "routes",
  {
    id: text("id").primaryKey(),
    apiId: text("api_id")
      .notNull()
      .references(() => apis.id, { onDelete: "cascade" }),
    method: text("method").notNull(),
    pathPattern: text("path_pattern").notNull(),
    mockEnabled: boolean("mock_enabled").notNull().default(false),
    mockResponseJson: jsonb("mock_response_json").$type<{
      status_code?: number;
      headers?: Record<string, string>;
      body?: unknown;
      rules?: Array<{
        match?: {
          source: "HEADER" | "QUERY" | "JWT_CLAIM";
          key: string;
          operator?: "EQUALS" | "PREFIX" | "REGEX" | "EXISTS";
          value?: string;
        };
        status_code?: number;
        headers?: Record<string, string>;
        body?: unknown;
      }>;
    } | null>(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("routes_api_method_path_idx").on(
      table.apiId,
      table.method,
      table.pathPattern
    ),
  ]
);

export const policies = pgTable("policies", {
  id: text("id").primaryKey(),
  scopeType: text("scope_type").notNull(),
  scopeId: text("scope_id"),
  stage: integer("stage").notNull(),
  policyType: text("policy_type").notNull(),
  configJson: jsonb("config_json").$type<Record<string, unknown>>().notNull(),
  enabled: boolean("enabled").notNull().default(true),
  priority: integer("priority").notNull().default(0),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const policyTemplates = pgTable("policy_templates", {
  id: text("id").primaryKey(),
  name: text("name").notNull().unique(),
  description: text("description").notNull().default(""),
  policiesJson: jsonb("policies_json")
    .$type<
      Array<{
        stage: number;
        policy_type: string;
        config_json: Record<string, unknown>;
        enabled?: boolean;
      }>
    >()
    .notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const aliases = pgTable(
  "aliases",
  {
    id: text("id").primaryKey(),
    env: text("env").notNull().default("DEV"),
    name: text("name").notNull(),
    valueEncrypted: text("value_encrypted").notNull(),
    isSecret: boolean("is_secret").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [uniqueIndex("aliases_env_name_idx").on(table.env, table.name)]
);

export const applications = pgTable("applications", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  ownerTeamId: text("owner_team_id"),
  apiKeyHash: text("api_key_hash"),
  apiKeyEntries: jsonb("api_key_entries")
    .$type<
      Array<{
        id: string;
        hash: string;
        createdAt: string;
        expiresAt: string | null;
      }>
    >()
    .notNull()
    .default([]),
  oauthClientId: text("oauth_client_id"),
  allowedIps: jsonb("allowed_ips").$type<string[]>().notNull().default([]),
  status: text("status").notNull().default("ACTIVE"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export interface SnapshotSourceState {
  version: 1;
  apis: Array<{
    id: string;
    name: string;
    slug: string;
    version: string;
    protocol: string;
    basePath: string;
    status: string;
    openapiSpecJson: Record<string, unknown> | null;
    tags: string[];
  }>;
  routes: Array<{
    id: string;
    apiId: string;
    method: string;
    pathPattern: string;
    mockEnabled: boolean;
    mockResponseJson: (typeof routes.$inferSelect)["mockResponseJson"];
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
  aliases: Array<{
    id: string;
    env: string;
    name: string;
    valueEncrypted: string;
    isSecret: boolean;
  }>;
  applications: Array<{
    id: string;
    name: string;
    ownerTeamId: string | null;
    apiKeyHash: string | null;
    apiKeyEntries: Array<{
      id: string;
      hash: string;
      createdAt: string;
      expiresAt: string | null;
    }>;
    oauthClientId: string | null;
    allowedIps: string[];
    status: string;
  }>;
  packages: Array<{
    id: string;
    name: string;
    description: string;
    apiIds: string[];
    status: string;
  }>;
  plans: Array<{
    id: string;
    packageId: string;
    name: string;
    rateLimitRpm: number;
    monthlyQuota: number;
    priceMonthlyCents: number;
    status: string;
  }>;
  subscriptions: Array<{
    id: string;
    applicationId: string;
    planId: string;
    status: string;
  }>;
}

export const configSnapshots = pgTable("config_snapshots", {
  version: bigint("version", { mode: "number" }).primaryKey(),
  checksumSha256: text("checksum_sha256").notNull(),
  payloadJson: jsonb("payload_json").$type<ConfigSnapshot>().notNull(),
  sourceStateJson: jsonb("source_state_json").$type<SnapshotSourceState | null>(),
  publishedBy: text("published_by").notNull().default("admin"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const auditLogs = pgTable("audit_logs", {
  id: text("id").primaryKey(),
  actor: text("actor").notNull(),
  teamId: text("team_id"),
  action: text("action").notNull(),
  resourceType: text("resource_type").notNull(),
  resourceId: text("resource_id").notNull(),
  detailsJson: jsonb("details_json").$type<Record<string, unknown> | null>(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const packages = pgTable("packages", {
  id: text("id").primaryKey(),
  name: text("name").notNull().unique(),
  description: text("description").notNull().default(""),
  apiIds: jsonb("api_ids").$type<string[]>().notNull().default([]),
  status: text("status").notNull().default("ACTIVE"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const plans = pgTable("plans", {
  id: text("id").primaryKey(),
  packageId: text("package_id")
    .notNull()
    .references(() => packages.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  rateLimitRpm: integer("rate_limit_rpm").notNull(),
  monthlyQuota: bigint("monthly_quota", { mode: "number" }).notNull(),
  priceMonthlyCents: integer("price_monthly_cents").notNull().default(0),
  status: text("status").notNull().default("ACTIVE"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const subscriptions = pgTable(
  "subscriptions",
  {
    id: text("id").primaryKey(),
    applicationId: text("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    planId: text("plan_id")
      .notNull()
      .references(() => plans.id, { onDelete: "cascade" }),
    status: text("status").notNull().default("ACTIVE"),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("subscriptions_app_plan_idx").on(table.applicationId, table.planId),
  ]
);

export const teams = pgTable("teams", {
  id: text("id").primaryKey(),
  name: text("name").notNull().unique(),
  privileges: jsonb("privileges").$type<string[]>().notNull().default([]),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const teamMembers = pgTable(
  "team_members",
  {
    id: text("id").primaryKey(),
    teamId: text("team_id")
      .notNull()
      .references(() => teams.id, { onDelete: "cascade" }),
    actorId: text("actor_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("team_members_team_actor_idx").on(table.teamId, table.actorId),
  ]
);

export const users = pgTable("users", {
  id: text("id").primaryKey(),
  username: text("username").notNull().unique(),
  email: text("email").notNull().unique(),
  displayName: text("display_name").notNull(),
  passwordHash: text("password_hash").notNull(),
  status: text("status").notNull().default("ACTIVE"),
  mustChangePassword: boolean("must_change_password").notNull().default(false),
  failedLoginAttempts: integer("failed_login_attempts").notNull().default(0),
  lockedUntil: timestamp("locked_until", { withTimezone: true }),
  lastLoginAt: timestamp("last_login_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});
