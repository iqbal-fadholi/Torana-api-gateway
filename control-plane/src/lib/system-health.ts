import os from "node:os";
import { desc, sql } from "drizzle-orm";
import Redis from "ioredis";
import { auditLogs, configSnapshots, ensureDatabaseSchema, getDb, routes } from "@/db";
import { fetchAnalyticsSummary, type AnalyticsSummary } from "@/lib/analytics";

export interface DataPlaneHealth {
  status: "ONLINE" | "OFFLINE";
  adminUrl: string;
  configVersion: number | null;
  routesLoaded: number | null;
  uptimeSecs: number | null;
  rssMb: number | null;
  cpuUsagePct: number | null;
  memoryUsedMb: number | null;
  memoryTotalMb: number | null;
  redisConnected: boolean | null;
  upstreamHealthy: number | null;
  upstreamTotal: number | null;
  requestsTotal: number;
  upstreamErrorsTotal: number;
  cacheHitsTotal: number;
}

export interface DependencyHealth {
  status: "CONNECTED" | "DISCONNECTED";
  latencyMs: number | null;
  error?: string;
}

export type SnapshotSyncStatus = "IN_SYNC" | "OUT_OF_SYNC" | "NO_SNAPSHOT" | "UNKNOWN";

export interface SystemHealthSummary {
  checkedAt: string;
  dataPlane: DataPlaneHealth;
  redis: DependencyHealth;
  postgres: DependencyHealth;
  snapshotSync: {
    status: SnapshotSyncStatus;
    latestPublishedVersion: number | null;
    dataPlaneVersion: number | null;
  };
  resources: {
    cpuUsagePct: number;
    ramUsedGb: number;
    ramTotalGb: number;
    ramUsagePct: number;
    processRssMb: number | null;
    activeRoutes: number;
    upstreamHealthyCount: number;
    upstreamTotalCount: number;
  };
  trafficSummary?: {
    totalRequests: number;
    p95LatencyMs: number;
    errorRatePct: number;
  };
  recentActivities?: Array<{
    id: string;
    actor: string;
    action: string;
    resourceType: string;
    resourceId: string;
    createdAt: string;
  }>;
}

export function resolveDataPlaneAdminUrl(): string {
  const explicit = process.env.GATEWAY_ADMIN_URL?.trim();
  if (explicit) return explicit.replace(/\/$/, "");
  const addr = process.env.GATEWAY_ADMIN_ADDR?.trim();
  if (addr) {
    return addr.startsWith("http") ? addr.replace(/\/$/, "") : `http://${addr.replace(/\/$/, "")}`;
  }
  return "http://127.0.0.1:9090";
}

export function parsePrometheusMetricSummary(metricsText: string): {
  requestsTotal: number;
  upstreamErrorsTotal: number;
  cacheHitsTotal: number;
  configVersion: number | null;
  routesLoaded: number | null;
} {
  let requestsTotal = 0;
  let upstreamErrorsTotal = 0;
  let cacheHitsTotal = 0;
  let configVersion: number | null = null;
  let routesLoaded: number | null = null;

  for (const rawLine of metricsText.split("\n")) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const parts = line.split(/\s+/);
    if (parts.length < 2) continue;
    const value = Number(parts[parts.length - 1]);
    if (!Number.isFinite(value)) continue;

    if (line.startsWith("gateway_requests_total")) {
      requestsTotal += value;
    } else if (line.startsWith("gateway_upstream_errors_total")) {
      upstreamErrorsTotal = value;
    } else if (line.startsWith("gateway_cache_hits_total")) {
      cacheHitsTotal = value;
    } else if (line.startsWith("gateway_config_version")) {
      configVersion = value;
    } else if (line.startsWith("gateway_routes_loaded")) {
      routesLoaded = value;
    }
  }

  return {
    requestsTotal,
    upstreamErrorsTotal,
    cacheHitsTotal,
    configVersion,
    routesLoaded,
  };
}

export function extractUniqueUpstreamsFromSnapshot(payload: unknown): string[] {
  if (!payload || typeof payload !== "object") return [];
  const p = payload as {
    routes?: Array<{
      effective_policy?: {
        routing?: {
          upstreams?: Array<{ url?: string }>;
          conditions?: Array<{ upstreams?: Array<{ url?: string }> }>;
        };
      };
    }>;
  };
  const urls = new Set<string>();
  for (const rt of p.routes ?? []) {
    const routing = rt.effective_policy?.routing;
    for (const u of routing?.upstreams ?? []) {
      if (typeof u.url === "string" && u.url.trim()) {
        urls.add(u.url.trim());
      }
    }
    for (const cond of routing?.conditions ?? []) {
      for (const u of cond.upstreams ?? []) {
        if (typeof u.url === "string" && u.url.trim()) {
          urls.add(u.url.trim());
        }
      }
    }
  }
  return Array.from(urls);
}

export function computeSnapshotSyncStatus(params: {
  dataPlaneOnline: boolean;
  dataPlaneVersion: number | null;
  latestPublishedVersion: number | null;
}): SnapshotSyncStatus {
  if (!params.dataPlaneOnline || params.dataPlaneVersion === null) {
    return "UNKNOWN";
  }
  if (params.latestPublishedVersion === null) {
    return params.dataPlaneVersion === 0 ? "NO_SNAPSHOT" : "OUT_OF_SYNC";
  }
  return params.dataPlaneVersion === params.latestPublishedVersion ? "IN_SYNC" : "OUT_OF_SYNC";
}

async function probePostgres(): Promise<{
  health: DependencyHealth;
  activeRoutes: number;
  latestPublishedVersion: number | null;
  upstreamUrls: string[];
  recentActivities: Array<{
    id: string;
    actor: string;
    action: string;
    resourceType: string;
    resourceId: string;
    createdAt: string;
  }>;
}> {
  const start = performance.now();
  try {
    await ensureDatabaseSchema();
    const db = getDb();
    await db.execute(sql`SELECT 1`);
    const latencyMs = Math.round((performance.now() - start) * 10) / 10;

    const [routeCountRow] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(routes);
    const [latestSnap] = await db
      .select({
        version: configSnapshots.version,
        payloadJson: configSnapshots.payloadJson,
      })
      .from(configSnapshots)
      .orderBy(desc(configSnapshots.version))
      .limit(1);

    const recentRows = await db
      .select({
        id: auditLogs.id,
        actor: auditLogs.actor,
        action: auditLogs.action,
        resourceType: auditLogs.resourceType,
        resourceId: auditLogs.resourceId,
        createdAt: auditLogs.createdAt,
      })
      .from(auditLogs)
      .orderBy(desc(auditLogs.createdAt))
      .limit(5);

    const upstreamUrls = extractUniqueUpstreamsFromSnapshot(latestSnap?.payloadJson);
    return {
      health: { status: "CONNECTED", latencyMs },
      activeRoutes: Number(routeCountRow?.count ?? 0),
      latestPublishedVersion: latestSnap ? Number(latestSnap.version) : null,
      upstreamUrls,
      recentActivities: recentRows.map((row) => ({
        ...row,
        createdAt:
          row.createdAt instanceof Date ? row.createdAt.toISOString() : String(row.createdAt),
      })),
    };
  } catch (err) {
    return {
      health: {
        status: "DISCONNECTED",
        latencyMs: null,
        error: err instanceof Error ? err.message : "PostgreSQL unavailable",
      },
      activeRoutes: 0,
      latestPublishedVersion: null,
      upstreamUrls: [],
      recentActivities: [],
    };
  }
}

async function probeRedis(): Promise<DependencyHealth> {
  const start = performance.now();
  const redisUrl = process.env.REDIS_URL ?? "redis://127.0.0.1:6379";
  const client = new Redis(redisUrl, {
    lazyConnect: true,
    maxRetriesPerRequest: 1,
    connectTimeout: 1200,
  });
  try {
    await client.connect();
    const res = await Promise.race([
      client.ping(),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error("Redis ping timeout")), 1200)
      ),
    ]);
    if (res !== "PONG") {
      return { status: "DISCONNECTED", latencyMs: null, error: `Unexpected PING reply: ${res}` };
    }
    const latencyMs = Math.round((performance.now() - start) * 10) / 10;
    return { status: "CONNECTED", latencyMs };
  } catch (err) {
    return {
      status: "DISCONNECTED",
      latencyMs: null,
      error: err instanceof Error ? err.message : "Redis unavailable",
    };
  } finally {
    client.disconnect();
  }
}

interface AdminStatusJsonPayload {
  status?: string;
  uptime_secs?: number;
  active_snapshot_version?: number;
  config_version?: number;
  routes_loaded?: number;
  routes?: number;
  cpu_usage_pct?: number;
  memory_used_mb?: number;
  memory_total_mb?: number;
  process_rss_mb?: number | null;
  rss_mb?: number | null;
  redis_connected?: boolean;
  upstream_health?: { healthy?: number; total?: number };
}

async function fetchAdminStatusPayload(
  adminUrl: string,
  signal: AbortSignal
): Promise<{ statusJson: AdminStatusJsonPayload | null; metricsRes: Response | null }> {
  const [statusRes, metricsRes] = await Promise.all([
    fetch(`${adminUrl}/admin/status`, { signal, cache: "no-store" }),
    fetch(`${adminUrl}/metrics`, { signal, cache: "no-store" }).catch(() => null),
  ]);

  if (statusRes.ok) {
    return {
      statusJson: (await statusRes.json()) as AdminStatusJsonPayload,
      metricsRes,
    };
  }

  const fallbackHealthRes = await fetch(`${adminUrl}/health`, {
    signal,
    cache: "no-store",
  }).catch(() => null);

  if (fallbackHealthRes && fallbackHealthRes.ok) {
    return {
      statusJson: (await fallbackHealthRes.json()) as AdminStatusJsonPayload,
      metricsRes,
    };
  }

  return { statusJson: null, metricsRes };
}

async function probeDataPlane(adminUrl: string): Promise<DataPlaneHealth> {
  const offlineFallback: DataPlaneHealth = {
    status: "OFFLINE",
    adminUrl,
    configVersion: null,
    routesLoaded: null,
    uptimeSecs: null,
    rssMb: null,
    cpuUsagePct: null,
    memoryUsedMb: null,
    memoryTotalMb: null,
    redisConnected: null,
    upstreamHealthy: null,
    upstreamTotal: null,
    requestsTotal: 0,
    upstreamErrorsTotal: 0,
    cacheHitsTotal: 0,
  };

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 1200);
    const { statusJson, metricsRes } = await fetchAdminStatusPayload(
      adminUrl,
      controller.signal
    );
    clearTimeout(timer);

    if (!statusJson) {
      return offlineFallback;
    }

    const metricsText = metricsRes && metricsRes.ok ? await metricsRes.text() : "";
    const parsedMetrics = metricsText
      ? parsePrometheusMetricSummary(metricsText)
      : {
          requestsTotal: 0,
          upstreamErrorsTotal: 0,
          cacheHitsTotal: 0,
          configVersion: null,
          routesLoaded: null,
        };

    const configVersion =
      typeof statusJson.active_snapshot_version === "number"
        ? statusJson.active_snapshot_version
        : typeof statusJson.config_version === "number"
          ? statusJson.config_version
          : parsedMetrics.configVersion;

    const routesLoaded =
      typeof statusJson.routes_loaded === "number"
        ? statusJson.routes_loaded
        : typeof statusJson.routes === "number"
          ? statusJson.routes
          : parsedMetrics.routesLoaded;

    const rssMb =
      typeof statusJson.process_rss_mb === "number"
        ? statusJson.process_rss_mb
        : typeof statusJson.rss_mb === "number"
          ? statusJson.rss_mb
          : null;

    return {
      status: "ONLINE",
      adminUrl,
      configVersion,
      routesLoaded,
      uptimeSecs: typeof statusJson.uptime_secs === "number" ? statusJson.uptime_secs : null,
      rssMb,
      cpuUsagePct:
        typeof statusJson.cpu_usage_pct === "number" ? statusJson.cpu_usage_pct : null,
      memoryUsedMb:
        typeof statusJson.memory_used_mb === "number" ? statusJson.memory_used_mb : null,
      memoryTotalMb:
        typeof statusJson.memory_total_mb === "number" ? statusJson.memory_total_mb : null,
      redisConnected:
        typeof statusJson.redis_connected === "boolean" ? statusJson.redis_connected : null,
      upstreamHealthy:
        typeof statusJson.upstream_health?.healthy === "number"
          ? statusJson.upstream_health.healthy
          : null,
      upstreamTotal:
        typeof statusJson.upstream_health?.total === "number"
          ? statusJson.upstream_health.total
          : null,
      requestsTotal: parsedMetrics.requestsTotal,
      upstreamErrorsTotal: parsedMetrics.upstreamErrorsTotal,
      cacheHitsTotal: parsedMetrics.cacheHitsTotal,
    };
  } catch {
    return offlineFallback;
  }
}

export async function collectSystemHealth(
  customAdminUrl?: string
): Promise<SystemHealthSummary> {
  const adminUrl = (customAdminUrl ?? resolveDataPlaneAdminUrl()).replace(/\/$/, "");

  const [pgResult, redisHealth, dataPlane, analyticsSummary] = await Promise.all([
    probePostgres(),
    probeRedis(),
    probeDataPlane(adminUrl),
    fetchAnalyticsSummary("gw").catch((): AnalyticsSummary | null => null),
  ]);

  const cpuCores = Math.max(1, os.cpus().length);
  const load1m = os.loadavg()[0] ?? 0;
  const hostCpuPct = Math.min(100, Math.max(1, Math.round((load1m / cpuCores) * 100)));

  const totalMemBytes = os.totalmem();
  const freeMemBytes = os.freemem();
  const usedMemBytes = Math.max(0, totalMemBytes - freeMemBytes);
  const hostRamTotalGb = Math.round((totalMemBytes / 1024 ** 3) * 10) / 10;
  const hostRamUsedGb = Math.round((usedMemBytes / 1024 ** 3) * 10) / 10;
  const hostRamPct =
    totalMemBytes > 0 ? Math.min(100, Math.round((usedMemBytes / totalMemBytes) * 100)) : 0;

  const cpuUsagePct =
    dataPlane.status === "ONLINE" && dataPlane.cpuUsagePct !== null
      ? Math.round(dataPlane.cpuUsagePct * 10) / 10
      : hostCpuPct;

  const ramTotalGb =
    dataPlane.status === "ONLINE" &&
    dataPlane.memoryTotalMb !== null &&
    dataPlane.memoryTotalMb > 0
      ? Math.round((dataPlane.memoryTotalMb / 1024) * 10) / 10
      : hostRamTotalGb;
  const ramUsedGb =
    dataPlane.status === "ONLINE" &&
    dataPlane.memoryUsedMb !== null &&
    dataPlane.memoryUsedMb >= 0 &&
    dataPlane.memoryTotalMb &&
    dataPlane.memoryTotalMb > 0
      ? Math.round((dataPlane.memoryUsedMb / 1024) * 10) / 10
      : hostRamUsedGb;
  const ramUsagePct =
    dataPlane.status === "ONLINE" &&
    dataPlane.memoryUsedMb !== null &&
    dataPlane.memoryTotalMb &&
    dataPlane.memoryTotalMb > 0
      ? Math.min(100, Math.round((dataPlane.memoryUsedMb / dataPlane.memoryTotalMb) * 100))
      : hostRamPct;

  const activeRoutes =
    dataPlane.status === "ONLINE" && dataPlane.routesLoaded !== null
      ? dataPlane.routesLoaded
      : pgResult.activeRoutes;

  const upstreamTotalCount =
    dataPlane.status === "ONLINE" && dataPlane.upstreamTotal !== null && dataPlane.upstreamTotal > 0
      ? dataPlane.upstreamTotal
      : pgResult.upstreamUrls.length;
  const upstreamHealthyCount =
    dataPlane.status === "ONLINE"
      ? dataPlane.upstreamHealthy !== null && (dataPlane.upstreamTotal ?? 0) > 0
        ? dataPlane.upstreamHealthy
        : upstreamTotalCount
      : 0;

  const syncStatus = computeSnapshotSyncStatus({
    dataPlaneOnline: dataPlane.status === "ONLINE",
    dataPlaneVersion: dataPlane.configVersion,
    latestPublishedVersion: pgResult.latestPublishedVersion,
  });

  const combinedErr = analyticsSummary
    ? Math.round(
        (analyticsSummary.errorRate4xxPct + analyticsSummary.errorRate5xxPct) * 100
      ) / 100
    : 0;

  return {
    checkedAt: new Date().toISOString(),
    dataPlane,
    redis: redisHealth,
    postgres: pgResult.health,
    snapshotSync: {
      status: syncStatus,
      latestPublishedVersion: pgResult.latestPublishedVersion,
      dataPlaneVersion: dataPlane.configVersion,
    },
    resources: {
      cpuUsagePct,
      ramUsedGb,
      ramTotalGb,
      ramUsagePct,
      processRssMb: dataPlane.rssMb,
      activeRoutes,
      upstreamHealthyCount,
      upstreamTotalCount,
    },
    trafficSummary: {
      totalRequests: analyticsSummary?.totalRequests ?? dataPlane.requestsTotal,
      p95LatencyMs: analyticsSummary?.latencyPercentiles.p95Ms ?? 0,
      errorRatePct: combinedErr,
    },
    recentActivities: pgResult.recentActivities,
  };
}
