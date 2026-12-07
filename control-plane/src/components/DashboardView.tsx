"use client";

import { CheckCircle2, Database, Layers, RefreshCw, Server } from "lucide-react";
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
      className="gw-dash-sparkline"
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
    analytics?.totalRequests ?? systemHealth?.trafficSummary?.totalRequests ?? dp?.requestsTotal ?? 0;
  const p95Ms =
    analytics?.latencyPercentiles.p95Ms ?? systemHealth?.trafficSummary?.p95LatencyMs ?? 0;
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
    <div className="gw-page">
      <div className="gw-page-header">
        <div>
          <h1>System Dashboard</h1>
          <p>
            Real-time health, resource utilization, and activity across your gateway infrastructure.
          </p>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
          <button
            type="button"
            className={`gw-btn sm ${autoRefresh ? "gw-autorefresh-on" : ""}`}
            onClick={onToggleAutoRefresh}
            aria-pressed={autoRefresh}
            title="Toggle 5-second automatic health polling"
          >
            <span>Auto-refresh: {autoRefresh ? "5s" : "Off"}</span>
            <RefreshCw
              size={13}
              strokeWidth={2}
              className={autoRefresh ? "gw-spin-subtle" : ""}
              aria-hidden="true"
            />
          </button>
          <button type="button" className="gw-btn sm" onClick={onRefreshNow}>
            Refresh
          </button>
        </div>
      </div>

      {/* Section 1: Service Health Status */}
      <div className="gw-dash-section">
        <h2 className="gw-dash-section-title">Service Health Status</h2>
        <div className="gw-grid-3">
          <section className="gw-card gw-health-card">
            <div className="gw-health-card-top">
              <div className="gw-health-name-wrap">
                <span className="gw-health-icon">
                  <Server size={16} strokeWidth={1.9} aria-hidden="true" />
                </span>
                <strong className="gw-health-name">Rust Data Plane</strong>
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                {dpOnline && syncStatus === "IN_SYNC" && (
                  <span className="gw-badge ok">In Sync</span>
                )}
                {dpOnline && syncStatus === "OUT_OF_SYNC" && (
                  <span className="gw-badge warn">
                    Out of Sync{latestPubVer !== null ? ` (v${latestPubVer})` : ""}
                  </span>
                )}
                <span className={`gw-badge ${dpOnline ? "ok" : "err"}`}>
                  <span>{dpOnline ? "ONLINE" : "OFFLINE"}</span>
                  <span className={`gw-status-dot ${dpOnline ? "green" : "red"}`} />
                </span>
              </div>
            </div>
            <div className="gw-health-meta">
              {dpOnline ? (
                <>
                  Synced v{dp?.configVersion ?? 0} &bull; Uptime {formatUptime(dp?.uptimeSecs ?? 0)}
                  {rssMb !== null ? ` • ${rssMb} MB RSS` : ""}
                </>
              ) : (
                <>Admin probe unreachable ({dp?.adminUrl ?? "127.0.0.1:9090"})</>
              )}
            </div>
          </section>

          <section className="gw-card gw-health-card">
            <div className="gw-health-card-top">
              <div className="gw-health-name-wrap">
                <span className="gw-health-icon">
                  <Layers size={16} strokeWidth={1.9} aria-hidden="true" />
                </span>
                <strong className="gw-health-name">Redis 7</strong>
              </div>
              <span className={`gw-badge ${redisConnected ? "ok" : "err"}`}>
                {redisConnected ? "CONNECTED ✓" : "DISCONNECTED"}
              </span>
            </div>
            <div className="gw-health-meta">
              {redisConnected && systemHealth?.redis.latencyMs !== null
                ? `(${systemHealth?.redis.latencyMs}ms latency)`
                : systemHealth?.redis.error ?? "Waiting for Redis ping..."}
            </div>
          </section>

          <section className="gw-card gw-health-card">
            <div className="gw-health-card-top">
              <div className="gw-health-name-wrap">
                <span className="gw-health-icon">
                  <Database size={16} strokeWidth={1.9} aria-hidden="true" />
                </span>
                <strong className="gw-health-name">PostgreSQL 16</strong>
              </div>
              <span className={`gw-badge ${pgConnected ? "ok" : "err"}`}>
                {pgConnected ? "CONNECTED ✓" : "DISCONNECTED"}
              </span>
            </div>
            <div className="gw-health-meta">
              {pgConnected && systemHealth?.postgres.latencyMs !== null
                ? `(${systemHealth?.postgres.latencyMs}ms latency)`
                : systemHealth?.postgres.error ?? "Waiting for PostgreSQL check..."}
            </div>
          </section>
        </div>
      </div>

      {/* Section 2: Server Resources */}
      <div className="gw-dash-section">
        <h2 className="gw-dash-section-title">Server Resources</h2>
        <section className="gw-card gw-resources-card">
          <div className="gw-resource-cell">
            <div className="gw-resource-label">Server CPU Usage</div>
            <div className="gw-resource-val">{cpuPct}%</div>
            <div className="gw-progress-track">
              <div className="gw-progress-fill" style={{ width: `${cpuPct}%` }} />
            </div>
          </div>

          <div className="gw-resource-cell">
            <div className="gw-resource-label">Server RAM Usage</div>
            <div className="gw-resource-val">
              {ramUsed} GB{" "}
              <span className="gw-resource-sub">
                / {ramTotal} GB &middot; {ramPct}%
              </span>
            </div>
            <div className="gw-progress-track">
              <div className="gw-progress-fill" style={{ width: `${ramPct}%` }} />
            </div>
          </div>

          <div className="gw-resource-cell">
            <div className="gw-resource-label">Active Routes</div>
            <div className="gw-resource-val-row">
              <span className="gw-resource-val">{activeRoutes}</span>
              {activeRoutes > 0 ? (
                <>
                  <span className="gw-badge ok">OK</span>
                  <span className="gw-badge ok">Healthy</span>
                </>
              ) : (
                <span className="gw-badge">No routes</span>
              )}
            </div>
          </div>

          <div className="gw-resource-cell">
            <div className="gw-resource-label" style={{ display: "inline-flex", alignItems: "center", gap: "5px" }}>
              <span>Upstream Health</span>
              <CheckCircle2
                size={14}
                style={{ color: dpOnline || upTotal === 0 ? "#16a34a" : "#d97706" }}
                aria-hidden="true"
              />
            </div>
            <div className="gw-resource-val-row">
              <span className="gw-resource-val">
                {upHealthy}/{upTotal}
              </span>
              <span className="gw-resource-sub">
                {upTotal === 0
                  ? "Unconfigured"
                  : dpOnline
                    ? "Healthy"
                    : "Data Plane Offline"}
              </span>
            </div>
          </div>
        </section>
      </div>

      {/* Section 3: Quick Traffic Summary (24h) + Recent Publish & Audit Activity */}
      <div className="gw-dash-bottom-grid">
        <div className="gw-dash-section">
          <div className="gw-dash-section-head">
            <h2 className="gw-dash-section-title">Quick Traffic Summary (24h)</h2>
            <button type="button" className="gw-btn sm" onClick={onOpenAnalytics}>
              Full Analytics
            </button>
          </div>
          <section className="gw-card gw-traffic-summary-card">
            <div className="gw-traffic-kpi-col">
              <div className="gw-resource-label">Requests</div>
              <div className="gw-resource-val">{formatCompactNumber(totalRequests)}</div>
              <SparklineSvg
                values={reqSeries}
                stroke="#1e607a"
                fill="rgba(30, 96, 122, 0.14)"
                label="Requests sparkline"
              />
            </div>
            <div className="gw-traffic-kpi-col">
              <div className="gw-resource-label">p95 Latency</div>
              <div className="gw-resource-val">{p95Ms}ms</div>
              <SparklineSvg
                values={latSeries}
                stroke="#2563eb"
                fill="rgba(37, 99, 235, 0.14)"
                label="p95 Latency sparkline"
              />
            </div>
            <div className="gw-traffic-kpi-col">
              <div className="gw-resource-label">Error Rate</div>
              <div className="gw-resource-val">{combinedErrorPct}%</div>
              <SparklineSvg
                values={errSeries}
                stroke="#475569"
                fill="rgba(71, 85, 105, 0.14)"
                label="Error Rate sparkline"
              />
            </div>
          </section>
        </div>

        <div className="gw-dash-section">
          <div className="gw-dash-section-head">
            <h2 className="gw-dash-section-title">Recent Publish &amp; Audit Activity</h2>
            <button type="button" className="gw-btn sm" onClick={onOpenSettings}>
              View All
            </button>
          </div>
          <section className="gw-card gw-activity-card">
            {recentActivity.length === 0 ? (
              <div className="gw-empty">No recent publishes or audit events yet.</div>
            ) : (
              <ul className="gw-activity-list">
                {recentActivity.map((item) => (
                  <li key={item.id} className="gw-activity-row">
                    <span className="gw-activity-text">{item.label}</span>
                    <div className="gw-activity-meta">
                      <span className="gw-badge ok">{item.badge}</span>
                      <span className="gw-badge">{formatRelativeTime(item.timeIso)}</span>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
