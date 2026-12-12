"use client";

import { CheckCircle2, Database, Layers, RefreshCw, Server } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import { Skeleton } from "@/components/ui/skeleton";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import type {
  AnalyticsSummaryState,
  AuditLogRecord,
  RouteRecord,
  SnapshotRecord,
  SystemHealthState,
} from "./types";

interface DashboardViewProps {
  systemHealth: SystemHealthState | null;
  analytics: AnalyticsSummaryState | null;
  routes: RouteRecord[];
  snapshots: SnapshotRecord[];
  auditLogs: AuditLogRecord[];
  autoRefresh: boolean;
  onToggleAutoRefresh: () => void;
  onRefreshNow: () => void;
  onOpenAnalytics: () => void;
  onOpenSettings: () => void;
}

function formatUptime(secs: number | null): string {
  if (secs === null || !Number.isFinite(secs)) return "0m";
  const d = Math.floor(secs / 86400);
  const h = Math.floor((secs % 86400) / 3600);
  const m = Math.floor((secs % 3600) / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m`;
  return `${secs}s`;
}

function formatCompactNumber(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1).replace(/\.0$/, "")}K`;
  return String(n);
}

function formatRelativeTime(iso: string): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return "recent";
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return "just now";
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}

function SparklineSvg({
  values,
  stroke,
  fill,
  label,
}: {
  values: number[];
  stroke: string;
  fill: string;
  label: string;
}) {
  const width = 120;
  const height = 28;
  const safeValues = values.length >= 2 ? values : [0, 0, 0, 0, 0, 0];
  const maxVal = Math.max(1, ...safeValues);
  const points = safeValues.map((v, i) => {
    const x = (i / Math.max(1, safeValues.length - 1)) * width;
    const y = height - 3 - (Math.max(0, v) / maxVal) * (height - 7);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });
  const linePath = `M ${points.join(" L ")}`;
  const areaPath = `${linePath} L ${width},${height} L 0,${height} Z`;

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      className="h-7 w-full"
      role="img"
      aria-label={label}
    >
      <path d={areaPath} fill={fill} />
      <path d={linePath} fill="none" stroke={stroke} strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}

interface ActivityItem {
  id: string;
  label: string;
  badge: string;
  timeIso: string;
}

function formatAuditTitle(log: AuditLogRecord): string {
  const action = log.action.toUpperCase();
  if (action.includes("PUBLISH")) {
    return `Snapshot published by ${log.actor}`;
  }
  if (action.includes("ROLLBACK")) {
    return `Snapshot rolled back by ${log.actor}`;
  }
  if (action.includes("POLICY")) {
    return `Policy updated (${log.resourceId.slice(0, 12)}) by ${log.actor}`;
  }
  if (action.includes("APPLICATION") || action.includes("KEY")) {
    return `Client credentials updated by ${log.actor}`;
  }
  if (action.includes("ROUTE")) {
    return `Route ${log.resourceId.slice(0, 12)} updated by ${log.actor}`;
  }
  return `${log.action.replace(/_/g, " ").toLowerCase()} by ${log.actor}`;
}

export default function DashboardView({
  systemHealth,
  analytics,
  routes,
  snapshots,
  auditLogs,
  autoRefresh,
  onToggleAutoRefresh,
  onRefreshNow,
  onOpenAnalytics,
  onOpenSettings,
}: DashboardViewProps) {
  const dp = systemHealth?.dataPlane;
  const dpOnline = dp?.status === "ONLINE";
  const redisConnected = systemHealth?.redis.status === "CONNECTED";
  const pgConnected = systemHealth?.postgres.status === "CONNECTED";

  const cpuPct = systemHealth?.resources.cpuUsagePct ?? 0;
  const ramUsed = systemHealth?.resources.ramUsedGb ?? 0;
  const ramTotal = systemHealth?.resources.ramTotalGb ?? 0;
  const ramPct = systemHealth?.resources.ramUsagePct ?? 0;
  const activeRoutes = systemHealth?.resources.activeRoutes ?? routes.length;
  const upHealthy = systemHealth?.resources.upstreamHealthyCount ?? 0;
  const upTotal = systemHealth?.resources.upstreamTotalCount ?? 0;

  const totalRequests =
    analytics?.totalRequests ??
    systemHealth?.trafficSummary?.totalRequests ??
    dp?.requestsTotal ??
    0;
  const p95Ms =
    analytics?.latencyPercentiles.p95Ms ??
    systemHealth?.trafficSummary?.p95LatencyMs ??
    0;
  const combinedErrorPct = analytics
    ? Math.round((analytics.errorRate4xxPct + analytics.errorRate5xxPct) * 100) / 100
    : systemHealth?.trafficSummary?.errorRatePct ?? 0;

  const syncStatus = systemHealth?.snapshotSync?.status ?? "UNKNOWN";
  const latestPubVer = systemHealth?.snapshotSync?.latestPublishedVersion ?? null;
  const rssMb = systemHealth?.resources.processRssMb ?? dp?.rssMb ?? null;

  const series = analytics?.timeSeries ?? [];
  const reqSeries = series.map((b) => b.requestCount);
  const latSeries = series.map((b) => b.p95LatencyMs);
  const errSeries = series.map((b) => b.errorRatePct);

  const activityItems: ActivityItem[] = [];
  for (const snap of snapshots.slice(0, 3)) {
    activityItems.push({
      id: `snap-${snap.version}`,
      label: `v${snap.version} published by ${snap.publishedBy}`,
      badge: `v${snap.version}`,
      timeIso: snap.createdAt,
    });
  }
  for (const log of auditLogs.slice(0, 5)) {
    if (log.action === "PUBLISH_CONFIG_SNAPSHOT") continue;
    activityItems.push({
      id: `aud-${log.id}`,
      label: formatAuditTitle(log),
      badge: log.resourceType,
      timeIso: log.createdAt,
    });
  }
  activityItems.sort((a, b) => Date.parse(b.timeIso) - Date.parse(a.timeIso));
  const recentActivity = activityItems.slice(0, 4);

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-6 p-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex flex-col gap-1">
          <h1 className="text-xl font-semibold tracking-tight text-foreground">
            System Dashboard
          </h1>
          <p className="text-xs text-muted-foreground">
            Real-time health, resource utilization, and activity across your gateway infrastructure.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant={autoRefresh ? "secondary" : "outline"}
                size="sm"
                onClick={onToggleAutoRefresh}
                aria-pressed={autoRefresh}
              >
                <span>Auto-refresh: {autoRefresh ? "5s" : "Off"}</span>
                <RefreshCw
                  className={cn("size-3.5", autoRefresh && "animate-spin")}
                  style={autoRefresh ? { animationDuration: "6s" } : undefined}
                  aria-hidden="true"
                />
              </Button>
            </TooltipTrigger>
            <TooltipContent>Toggle 5-second automatic health polling</TooltipContent>
          </Tooltip>
          <Button type="button" variant="outline" size="sm" onClick={onRefreshNow}>
            Refresh
          </Button>
        </div>
      </div>

      {/* Section 1: Service Health Status */}
      <div className="flex flex-col gap-3">
        <h2 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
          Service Health Status
        </h2>
        <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
          <Card className="gap-3 py-4">
            <CardHeader className="flex flex-row items-center justify-between gap-2 px-4">
              <div className="flex items-center gap-2">
                <span className="inline-flex size-7 items-center justify-center rounded-md bg-secondary text-foreground">
                  <Server className="size-4" aria-hidden="true" />
                </span>
                <CardTitle className="text-sm">Rust Data Plane</CardTitle>
              </div>
              <div className="flex flex-wrap items-center justify-end gap-1.5">
                {dpOnline && syncStatus === "IN_SYNC" && (
                  <Badge variant="success">In Sync</Badge>
                )}
                {dpOnline && syncStatus === "OUT_OF_SYNC" && (
                  <Badge variant="warning">
                    Out of Sync{latestPubVer !== null ? ` (v${latestPubVer})` : ""}
                  </Badge>
                )}
                <Badge variant={dpOnline ? "success" : "destructive"} className="gap-1.5">
                  <span>{dpOnline ? "ONLINE" : "OFFLINE"}</span>
                  <span
                    className={cn(
                      "size-1.5 rounded-full",
                      dpOnline ? "bg-emerald-600" : "bg-red-600"
                    )}
                  />
                </Badge>
              </div>
            </CardHeader>
            <CardContent className="px-4 text-xs text-muted-foreground">
              {systemHealth === null ? (
                <Skeleton className="h-4 w-44" />
              ) : dpOnline ? (
                <>
                  Synced v{dp?.configVersion ?? 0} &bull; Uptime {formatUptime(dp?.uptimeSecs ?? 0)}
                  {rssMb !== null ? ` • ${rssMb} MB RSS` : ""}
                </>
              ) : (
                <>Admin probe unreachable ({dp?.adminUrl ?? "127.0.0.1:9090"})</>
              )}
            </CardContent>
          </Card>

          <Card className="gap-3 py-4">
            <CardHeader className="flex flex-row items-center justify-between gap-2 px-4">
              <div className="flex items-center gap-2">
                <span className="inline-flex size-7 items-center justify-center rounded-md bg-secondary text-foreground">
                  <Layers className="size-4" aria-hidden="true" />
                </span>
                <CardTitle className="text-sm">Redis 7</CardTitle>
              </div>
              <Badge variant={redisConnected ? "success" : "destructive"}>
                {redisConnected ? "CONNECTED ✓" : "DISCONNECTED"}
              </Badge>
            </CardHeader>
            <CardContent className="px-4 text-xs text-muted-foreground">
              {systemHealth === null ? (
                <Skeleton className="h-4 w-32" />
              ) : redisConnected && systemHealth?.redis.latencyMs !== null ? (
                `(${systemHealth?.redis.latencyMs}ms latency)`
              ) : (
                systemHealth?.redis.error ?? "Waiting for Redis ping..."
              )}
            </CardContent>
          </Card>

          <Card className="gap-3 py-4">
            <CardHeader className="flex flex-row items-center justify-between gap-2 px-4">
              <div className="flex items-center gap-2">
                <span className="inline-flex size-7 items-center justify-center rounded-md bg-secondary text-foreground">
                  <Database className="size-4" aria-hidden="true" />
                </span>
                <CardTitle className="text-sm">PostgreSQL 16</CardTitle>
              </div>
              <Badge variant={pgConnected ? "success" : "destructive"}>
                {pgConnected ? "CONNECTED ✓" : "DISCONNECTED"}
              </Badge>
            </CardHeader>
            <CardContent className="px-4 text-xs text-muted-foreground">
              {systemHealth === null ? (
                <Skeleton className="h-4 w-32" />
              ) : pgConnected && systemHealth?.postgres.latencyMs !== null ? (
                `(${systemHealth?.postgres.latencyMs}ms latency)`
              ) : (
                systemHealth?.postgres.error ?? "Waiting for PostgreSQL check..."
              )}
            </CardContent>
          </Card>
        </div>
      </div>

      {/* Section 2: Server Resources */}
      <div className="flex flex-col gap-3">
        <h2 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
          Server Resources
        </h2>
        <Card className="py-0">
          <CardContent className="grid grid-cols-1 divide-y p-0 sm:grid-cols-2 sm:divide-y-0 lg:grid-cols-4 lg:divide-x">
            <div className="flex flex-col gap-2 p-4">
              <div className="text-xs font-medium text-muted-foreground">Server CPU Usage</div>
              <div className="text-2xl font-semibold tracking-tight tabular-nums">{cpuPct}%</div>
              <Progress value={cpuPct} className="h-1.5" />
            </div>

            <div className="flex flex-col gap-2 p-4">
              <div className="text-xs font-medium text-muted-foreground">Server RAM Usage</div>
              <div className="text-2xl font-semibold tracking-tight tabular-nums">
                {ramUsed} GB{" "}
                <span className="text-xs font-normal text-muted-foreground">
                  / {ramTotal} GB &middot; {ramPct}%
                </span>
              </div>
              <Progress value={ramPct} className="h-1.5" />
            </div>

            <div className="flex flex-col gap-2 p-4">
              <div className="text-xs font-medium text-muted-foreground">Active Routes</div>
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-2xl font-semibold tracking-tight tabular-nums">
                  {activeRoutes}
                </span>
                {activeRoutes > 0 ? (
                  <>
                    <Badge variant="success">OK</Badge>
                    <Badge variant="success">Healthy</Badge>
                  </>
                ) : (
                  <Badge variant="secondary">No routes</Badge>
                )}
              </div>
            </div>

            <div className="flex flex-col gap-2 p-4">
              <div className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                <span>Upstream Health</span>
                <CheckCircle2
                  className={cn(
                    "size-3.5",
                    dpOnline || upTotal === 0 ? "text-emerald-600" : "text-amber-600"
                  )}
                  aria-hidden="true"
                />
              </div>
              <div className="flex items-baseline gap-2">
                <span className="text-2xl font-semibold tracking-tight tabular-nums">
                  {upHealthy}/{upTotal}
                </span>
                <span className="text-xs text-muted-foreground">
                  {upTotal === 0
                    ? "Unconfigured"
                    : dpOnline
                      ? "Healthy"
                      : "Data Plane Offline"}
                </span>
              </div>
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Section 3: Quick Traffic Summary (24h) + Recent Publish & Audit Activity */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        <div className="flex flex-col gap-3">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
              Quick Traffic Summary (24h)
            </h2>
            <Button type="button" variant="outline" size="xs" onClick={onOpenAnalytics}>
              Full Analytics
            </Button>
          </div>
          <Card className="py-0">
            <CardContent className="grid grid-cols-1 divide-y p-0 sm:grid-cols-3 sm:divide-x sm:divide-y-0">
              <div className="flex flex-col gap-2 p-4">
                <div className="text-xs font-medium text-muted-foreground">Requests</div>
                <div className="text-xl font-semibold tracking-tight tabular-nums">
                  {formatCompactNumber(totalRequests)}
                </div>
                <SparklineSvg
                  values={reqSeries}
                  stroke="#18181b"
                  fill="rgba(24, 24, 27, 0.1)"
                  label="Requests sparkline"
                />
              </div>
              <div className="flex flex-col gap-2 p-4">
                <div className="text-xs font-medium text-muted-foreground">p95 Latency</div>
                <div className="text-xl font-semibold tracking-tight tabular-nums">
                  {p95Ms}ms
                </div>
                <SparklineSvg
                  values={latSeries}
                  stroke="#52525b"
                  fill="rgba(82, 82, 91, 0.1)"
                  label="p95 Latency sparkline"
                />
              </div>
              <div className="flex flex-col gap-2 p-4">
                <div className="text-xs font-medium text-muted-foreground">Error Rate</div>
                <div className="text-xl font-semibold tracking-tight tabular-nums">
                  {combinedErrorPct}%
                </div>
                <SparklineSvg
                  values={errSeries}
                  stroke="#dc2626"
                  fill="rgba(220, 38, 38, 0.1)"
                  label="Error Rate sparkline"
                />
              </div>
            </CardContent>
          </Card>
        </div>

        <div className="flex flex-col gap-3">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
              Recent Publish &amp; Audit Activity
            </h2>
            <Button type="button" variant="outline" size="xs" onClick={onOpenSettings}>
              View All
            </Button>
          </div>
          <Card className="py-4">
            <CardContent className="px-4">
              {recentActivity.length === 0 ? (
                <div className="rounded-lg border border-dashed py-8 text-center text-xs text-muted-foreground">
                  No recent publishes or audit events yet.
                </div>
              ) : (
                <ul className="divide-y">
                  {recentActivity.map((item) => (
                    <li
                      key={item.id}
                      className="flex items-center justify-between gap-3 py-2.5 first:pt-0 last:pb-0"
                    >
                      <span className="truncate text-xs font-medium text-foreground">
                        {item.label}
                      </span>
                      <div className="flex shrink-0 items-center gap-1.5">
                        <Badge variant="success" className="text-[10px]">
                          {item.badge}
                        </Badge>
                        <Badge variant="secondary" className="text-[10px]">
                          {formatRelativeTime(item.timeIso)}
                        </Badge>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}
