import Redis from "ioredis";
import {
  apis,
  applications,
  ensureDatabaseSchema,
  getDb,
  plans,
  subscriptions,
} from "@/db";

export interface AnalyticsEvent {
  api_id: string;
  route_id: string;
  consumer_id: string;
  method: string;
  path: string;
  status: number;
  latency_ms: number;
  timestamp_ms: number;
}

export interface ApiStatsItem {
  apiId: string;
  apiName: string;
  requestCount: number;
  count4xx: number;
  count5xx: number;
  errorRatePct: number;
  avgLatencyMs: number;
}

export interface ConsumerQuotaItem {
  applicationId: string;
  applicationName: string;
  usedMonthlyQuota: number;
  planMonthlyQuota: number | null;
  planRateLimitRpm: number | null;
  utilizationPct: number | null;
}

export interface AnalyticsTimeSeriesBucket {
  bucketStartMs: number;
  label: string;
  requestCount: number;
  count4xx: number;
  count5xx: number;
  errorRatePct: number;
  p95LatencyMs: number;
}

export interface AnalyticsFilters {
  apiId?: string;
  consumerId?: string;
  bucketSeconds?: number;
}

export interface AnalyticsSummary {
  totalRequests: number;
  count4xx: number;
  count5xx: number;
  errorRate4xxPct: number;
  errorRate5xxPct: number;
  latencyPercentiles: {
    p50Ms: number;
    p95Ms: number;
    p99Ms: number;
    avgMs: number;
  };
  topApis: ApiStatsItem[];
  consumerQuotas: ConsumerQuotaItem[];
  recentTraces: AnalyticsEvent[];
  timeSeries: AnalyticsTimeSeriesBucket[];
  availableConsumers: string[];
  filteredBy: {
    apiId: string | null;
    consumerId: string | null;
  };
}

const DEFAULT_REDIS_URL = "redis://127.0.0.1:6379";

function computePercentile(sortedValues: number[], pct: number): number {
  if (sortedValues.length === 0) return 0;
  const idx = Math.min(
    sortedValues.length - 1,
    Math.max(0, Math.ceil((pct / 100) * sortedValues.length) - 1)
  );
  return Math.round(sortedValues[idx] * 100) / 100;
}

function roundTwo(value: number): number {
  return Math.round(value * 100) / 100;
}

function formatBucketLabel(tsMs: number): string {
  const d = new Date(tsMs);
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const mm = String(d.getUTCMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

export function buildAnalyticsSummary(params: {
  events: AnalyticsEvent[];
  apiNames: Map<string, string>;
  apps: Array<{
    id: string;
    name: string;
    usedMonthlyQuota: number;
    planMonthlyQuota: number | null;
    planRateLimitRpm: number | null;
  }>;
  filters?: AnalyticsFilters;
}): AnalyticsSummary {
  const { events: rawEvents, apiNames, apps, filters } = params;
  const activeApiId = filters?.apiId?.trim() || null;
  const activeConsumerId = filters?.consumerId?.trim() || null;
  const bucketSeconds = Math.max(10, filters?.bucketSeconds ?? 60);
  const bucketMs = bucketSeconds * 1000;

  const consumerSet = new Set<string>();
  for (const app of apps) {
    if (app.id) consumerSet.add(app.id);
  }
  for (const ev of rawEvents) {
    if (ev.consumer_id && ev.consumer_id !== "anonymous") {
      consumerSet.add(ev.consumer_id);
    }
  }
  if (rawEvents.some((e) => e.consumer_id === "anonymous")) {
    consumerSet.add("anonymous");
  }

  const events = rawEvents.filter((ev) => {
    if (activeApiId && ev.api_id !== activeApiId) return false;
    if (activeConsumerId && ev.consumer_id !== activeConsumerId) return false;
    return true;
  });

  const totalRequests = events.length;

  let count4xx = 0;
  let count5xx = 0;
  let latencySum = 0;
  const latencies: number[] = [];

  const apiBuckets = new Map<
    string,
    { count: number; count4xx: number; count5xx: number; latencySum: number }
  >();
  const tsBuckets = new Map<
    number,
    { count: number; count4xx: number; count5xx: number; latencies: number[] }
  >();

  for (const ev of events) {
    const is4xx = ev.status >= 400 && ev.status < 500;
    const is5xx = ev.status >= 500 && ev.status < 600;
    if (is4xx) count4xx += 1;
    if (is5xx) count5xx += 1;
    latencies.push(ev.latency_ms);
    latencySum += ev.latency_ms;

    if (ev.api_id && ev.api_id !== "none") {
      const bucket = apiBuckets.get(ev.api_id) ?? {
        count: 0,
        count4xx: 0,
        count5xx: 0,
        latencySum: 0,
      };
      bucket.count += 1;
      if (is4xx) bucket.count4xx += 1;
      if (is5xx) bucket.count5xx += 1;
      bucket.latencySum += ev.latency_ms;
      apiBuckets.set(ev.api_id, bucket);
    }

    const rawTs = Number.isFinite(ev.timestamp_ms) ? ev.timestamp_ms : 0;
    const bucketStart = Math.floor(rawTs / bucketMs) * bucketMs;
    const tsBucket = tsBuckets.get(bucketStart) ?? {
      count: 0,
      count4xx: 0,
      count5xx: 0,
      latencies: [],
    };
    tsBucket.count += 1;
    if (is4xx) tsBucket.count4xx += 1;
    if (is5xx) tsBucket.count5xx += 1;
    tsBucket.latencies.push(ev.latency_ms);
    tsBuckets.set(bucketStart, tsBucket);
  }

  latencies.sort((a, b) => a - b);

  const timeSeries: AnalyticsTimeSeriesBucket[] = Array.from(tsBuckets.entries())
    .sort((a, b) => a[0] - b[0])
    .slice(-30)
    .map(([bucketStartMs, bucket]) => {
      const sorted = [...bucket.latencies].sort((a, b) => a - b);
      const errCount = bucket.count4xx + bucket.count5xx;
      return {
        bucketStartMs,
        label: formatBucketLabel(bucketStartMs),
        requestCount: bucket.count,
        count4xx: bucket.count4xx,
        count5xx: bucket.count5xx,
        errorRatePct:
          bucket.count > 0 ? roundTwo((errCount / bucket.count) * 100) : 0,
        p95LatencyMs: computePercentile(sorted, 95),
      };
    });

  const topApis: ApiStatsItem[] = Array.from(apiBuckets.entries())
    .map(([apiId, bucket]) => ({
      apiId,
      apiName: apiNames.get(apiId) ?? apiId,
      requestCount: bucket.count,
      count4xx: bucket.count4xx,
      count5xx: bucket.count5xx,
      errorRatePct: roundTwo(((bucket.count4xx + bucket.count5xx) / bucket.count) * 100),
      avgLatencyMs: roundTwo(bucket.latencySum / bucket.count),
    }))
    .sort((a, b) => b.requestCount - a.requestCount)
    .slice(0, 10);

  const filteredApps = activeConsumerId
    ? apps.filter((a) => a.id === activeConsumerId)
    : apps;

  const consumerQuotas: ConsumerQuotaItem[] = filteredApps
    .map((app) => ({
      applicationId: app.id,
      applicationName: app.name,
      usedMonthlyQuota: app.usedMonthlyQuota,
      planMonthlyQuota: app.planMonthlyQuota,
      planRateLimitRpm: app.planRateLimitRpm,
      utilizationPct:
        app.planMonthlyQuota && app.planMonthlyQuota > 0
          ? roundTwo((app.usedMonthlyQuota / app.planMonthlyQuota) * 100)
          : null,
    }))
    .sort((a, b) => b.usedMonthlyQuota - a.usedMonthlyQuota);

  return {
    totalRequests,
    count4xx,
    count5xx,
    errorRate4xxPct:
      totalRequests > 0 ? roundTwo((count4xx / totalRequests) * 100) : 0,
    errorRate5xxPct:
      totalRequests > 0 ? roundTwo((count5xx / totalRequests) * 100) : 0,
    latencyPercentiles: {
      p50Ms: computePercentile(latencies, 50),
      p95Ms: computePercentile(latencies, 95),
      p99Ms: computePercentile(latencies, 99),
      avgMs: totalRequests > 0 ? roundTwo(latencySum / totalRequests) : 0,
    },
    topApis,
    consumerQuotas,
    recentTraces: events.slice(0, 100),
    timeSeries,
    availableConsumers: Array.from(consumerSet).sort(),
    filteredBy: {
      apiId: activeApiId,
      consumerId: activeConsumerId,
    },
  };
}

export async function ingestAnalyticsEvents(
  events: AnalyticsEvent[],
  prefix = "gw",
  redisUrl = process.env.REDIS_URL ?? DEFAULT_REDIS_URL
): Promise<number> {
  const client = new Redis(redisUrl, { lazyConnect: true, maxRetriesPerRequest: 2 });
  try {
    await client.connect();
    const listKey = `${prefix}:analytics:events`;
    const pipeline = client.pipeline();
    for (const ev of events) {
      pipeline.lpush(listKey, JSON.stringify(ev));
    }
    pipeline.ltrim(listKey, 0, 4999);
    await pipeline.exec();
    return events.length;
  } finally {
    client.disconnect();
  }
}

export async function fetchAnalyticsSummary(
  prefix = "gw",
  redisUrl = process.env.REDIS_URL ?? DEFAULT_REDIS_URL,
  filters?: AnalyticsFilters
): Promise<AnalyticsSummary> {
  await ensureDatabaseSchema();
  const db = getDb();

  const [apiRows, appRows, planRows, subRows] = await Promise.all([
    db.select().from(apis),
    db.select().from(applications),
    db.select().from(plans),
    db.select().from(subscriptions),
  ]);

  const apiNames = new Map(apiRows.map((a) => [a.id, a.name]));
  const activePlans = new Map(
    planRows.filter((p) => p.status === "ACTIVE").map((p) => [p.id, p])
  );
  const appPlanLimits = new Map<
    string,
    { monthlyQuota: number; rateLimitRpm: number }
  >();
  for (const sub of subRows) {
    if (sub.status !== "ACTIVE") continue;
    const plan = activePlans.get(sub.planId);
    if (!plan) continue;
    const cur = appPlanLimits.get(sub.applicationId);
    appPlanLimits.set(sub.applicationId, {
      monthlyQuota: cur ? Math.max(cur.monthlyQuota, plan.monthlyQuota) : plan.monthlyQuota,
      rateLimitRpm: cur ? Math.max(cur.rateLimitRpm, plan.rateLimitRpm) : plan.rateLimitRpm,
    });
  }

  const events: AnalyticsEvent[] = [];
  const quotaUsage = new Map<string, number>();

  const client = new Redis(redisUrl, { lazyConnect: true, maxRetriesPerRequest: 2 });
  try {
    await client.connect();
    const rawEvents = await client.lrange(`${prefix}:analytics:events`, 0, 4999);
    for (const item of rawEvents) {
      try {
        const parsed = JSON.parse(item) as AnalyticsEvent;
        if (typeof parsed.status === "number" && typeof parsed.latency_ms === "number") {
          events.push(parsed);
        }
      } catch {
        // Ignore malformed log entries
      }
    }

    if (appRows.length > 0) {
      const quotaKeys = appRows.map((a) => `${prefix}:quota:${a.id}:current`);
      const quotaVals = await client.mget(quotaKeys);
      appRows.forEach((app, idx) => {
        const num = Number(quotaVals[idx] ?? 0);
        quotaUsage.set(app.id, Number.isFinite(num) ? num : 0);
      });
    }
  } finally {
    client.disconnect();
  }

  return buildAnalyticsSummary({
    events,
    apiNames,
    apps: appRows.map((app) => {
      const lim = appPlanLimits.get(app.id);
      return {
        id: app.id,
        name: app.name,
        usedMonthlyQuota: quotaUsage.get(app.id) ?? 0,
        planMonthlyQuota: lim?.monthlyQuota ?? null,
        planRateLimitRpm: lim?.rateLimitRpm ?? null,
      };
    }),
    filters,
  });
}
