"use client";

import type { AnalyticsSummaryState, ApiRecord, ApplicationRecord } from "./types";

interface AnalyticsViewProps {
  analytics: AnalyticsSummaryState | null;
  apis?: ApiRecord[];
  apps?: ApplicationRecord[];
  filters?: { apiId: string; consumerId: string };
  onFilterChange?: (filters: { apiId: string; consumerId: string }) => Promise<void>;
  busy: boolean;
  onRefresh: () => Promise<void>;
}

function renderTimeSeriesLinePath(
  points: Array<{ value: number }>,
  maxValue: number,
  width: number,
  height: number
): string {
  if (points.length === 0) return "";
  const safeMax = Math.max(1, maxValue);
  return points
    .map((pt, idx) => {
      const x =
        points.length === 1
          ? width / 2
          : (idx / Math.max(1, points.length - 1)) * (width - 16) + 8;
      const y = height - 8 - (pt.value / safeMax) * (height - 16);
      return `${idx === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");
}

export default function AnalyticsView({
  analytics,
  apis = [],
  apps = [],
  filters = { apiId: "", consumerId: "" },
  onFilterChange,
  busy,
  onRefresh,
}: AnalyticsViewProps) {
  const topApis = analytics?.topApis ?? [];
  const maxRequests = Math.max(1, ...topApis.map((a) => a.requestCount));
  const quotas = analytics?.consumerQuotas ?? [];
  const recentTraces = analytics?.recentTraces ?? [];
  const timeSeries = analytics?.timeSeries ?? [];

  const apiOptions = new Map<string, string>();
  for (const api of apis) {
    apiOptions.set(api.id, `${api.name} (${api.basePath})`);
  }
  for (const top of topApis) {
    if (!apiOptions.has(top.apiId)) {
      apiOptions.set(top.apiId, top.apiName || top.apiId);
    }
  }

  const consumerOptions = new Map<string, string>();
  for (const app of apps) {
    consumerOptions.set(app.id, `${app.name} (${app.id})`);
  }
  for (const cId of analytics?.availableConsumers ?? []) {
    if (!consumerOptions.has(cId)) {
      consumerOptions.set(cId, cId);
    }
  }

  const maxThroughput = Math.max(1, ...timeSeries.map((b) => b.requestCount));
  const maxErrPct = Math.max(1, ...timeSeries.map((b) => b.errorRatePct));
  const maxP95 = Math.max(1, ...timeSeries.map((b) => b.p95LatencyMs));

  const chartW = 260;
  const chartH = 88;
  const errorPath = renderTimeSeriesLinePath(
    timeSeries.map((b) => ({ value: b.errorRatePct })),
    maxErrPct,
    chartW,
    chartH
  );
  const p95Path = renderTimeSeriesLinePath(
    timeSeries.map((b) => ({ value: b.p95LatencyMs })),
    maxP95,
    chartW,
    chartH
  );

  return (
    <div className="gw-page">
      <div className="gw-page-header">
        <div>
          <h1>Observability & Usage Analytics</h1>
          <p>Monitor request throughput, error rates (4xx/5xx), latency percentiles, and consumer quotas.</p>
        </div>
        <div style={{ display: "flex", gap: "8px", alignItems: "center", flexWrap: "wrap" }}>
          <select
            aria-label="Filter by API"
            className="gw-select"
            style={{ width: "auto", minWidth: "170px" }}
            value={filters.apiId}
            disabled={busy}
            onChange={(e) =>
              void onFilterChange?.({ ...filters, apiId: e.target.value })
            }
          >
            <option value="">All APIs</option>
            {Array.from(apiOptions.entries()).map(([id, label]) => (
              <option key={id} value={id}>
                {label}
              </option>
            ))}
          </select>

          <select
            aria-label="Filter by Consumer"
            className="gw-select"
            style={{ width: "auto", minWidth: "170px" }}
            value={filters.consumerId}
            disabled={busy}
            onChange={(e) =>
              void onFilterChange?.({ ...filters, consumerId: e.target.value })
            }
          >
            <option value="">All Consumers</option>
            {Array.from(consumerOptions.entries()).map(([id, label]) => (
              <option key={id} value={id}>
                {label}
              </option>
            ))}
          </select>

          {(filters.apiId || filters.consumerId) && onFilterChange && (
            <button
              type="button"
              className="gw-btn"
              disabled={busy}
              onClick={() => void onFilterChange({ apiId: "", consumerId: "" })}
            >
              Clear Filters
            </button>
          )}

          <button
            type="button"
            className="gw-btn"
            disabled={busy}
            onClick={() => void onRefresh()}
          >
            Refresh Metrics
          </button>
        </div>
      </div>

      <div className="gw-grid-3" style={{ marginBottom: "16px" }}>
        <section className="gw-card">
          <div style={{ fontSize: "12.5px", fontWeight: 600, color: "var(--text-muted)", marginBottom: "6px" }}>
            Total Gateway Requests
          </div>
          <div className="gw-kpi-value">{(analytics?.totalRequests ?? 0).toLocaleString()}</div>
          <div className="gw-kpi-sub">Telemetry collected from Pingora Data Plane</div>
        </section>

        <section className="gw-card">
          <div style={{ fontSize: "12.5px", fontWeight: 600, color: "var(--text-muted)", marginBottom: "6px" }}>
            Error Rates (4xx / 5xx)
          </div>
          <div className="gw-kpi-value" style={{ fontSize: "22px" }}>
            {analytics?.errorRate4xxPct ?? 0}% <span style={{ color: "var(--text-faint)" }}>/</span>{" "}
            {analytics?.errorRate5xxPct ?? 0}%
          </div>
          <div className="gw-kpi-sub">
            {analytics?.count4xx ?? 0} client 4xx · {analytics?.count5xx ?? 0} upstream 5xx
          </div>
        </section>

        <section className="gw-card">
          <div style={{ fontSize: "12.5px", fontWeight: 600, color: "var(--text-muted)", marginBottom: "6px" }}>
            Latency Percentiles
          </div>
          <div className="gw-kpi-value" style={{ fontSize: "20px" }}>
            p50 {analytics?.latencyPercentiles.p50Ms ?? 0}ms · p95{" "}
            {analytics?.latencyPercentiles.p95Ms ?? 0}ms
          </div>
          <div className="gw-kpi-sub">
            p99: {analytics?.latencyPercentiles.p99Ms ?? 0}ms · avg:{" "}
            {analytics?.latencyPercentiles.avgMs ?? 0}ms
          </div>
        </section>
      </div>

      <div className="gw-grid-3" style={{ marginBottom: "16px" }}>
        <section className="gw-card">
          <h2 className="gw-card-title">Throughput Time-Series (req/bucket)</h2>
          {timeSeries.length === 0 ? (
            <div className="gw-empty">No time-series traffic buckets yet.</div>
          ) : (
            <div>
              <svg
                role="img"
                aria-label="Throughput time-series chart"
                viewBox={`0 0 ${chartW} ${chartH}`}
                style={{ width: "100%", height: "110px", overflow: "visible" }}
              >
                {timeSeries.map((bucket, idx) => {
                  const slotW = (chartW - 16) / Math.max(1, timeSeries.length);
                  const barW = Math.max(4, slotW - 3);
                  const barH = Math.max(3, (bucket.requestCount / maxThroughput) * (chartH - 16));
                  const x = 8 + idx * slotW;
                  const y = chartH - 8 - barH;
                  return (
                    <rect
                      key={bucket.bucketStartMs}
                      x={x}
                      y={y}
                      width={barW}
                      height={barH}
                      rx={2}
                      fill="var(--blue-primary)"
                    >
                      <title>{`${bucket.label}: ${bucket.requestCount} reqs`}</title>
                    </rect>
                  );
                })}
              </svg>
              <div style={{ display: "flex", justifyContent: "space-between", fontSize: "11px", color: "var(--text-muted)" }}>
                <span>{timeSeries[0]?.label}</span>
                <span>Peak: {maxThroughput} reqs</span>
                <span>{timeSeries[timeSeries.length - 1]?.label}</span>
              </div>
            </div>
          )}
        </section>

        <section className="gw-card">
          <h2 className="gw-card-title">Error Rate Time-Series (%)</h2>
          {timeSeries.length === 0 ? (
            <div className="gw-empty">No time-series error buckets yet.</div>
          ) : (
            <div>
              <svg
                role="img"
                aria-label="Error rate time-series chart"
                viewBox={`0 0 ${chartW} ${chartH}`}
                style={{ width: "100%", height: "110px", overflow: "visible" }}
              >
                <path
                  d={errorPath}
                  fill="none"
                  stroke="var(--red-text)"
                  strokeWidth="2.2"
                  strokeLinejoin="round"
                  strokeLinecap="round"
                />
                {timeSeries.map((bucket, idx) => {
                  const x =
                    timeSeries.length === 1
                      ? chartW / 2
                      : (idx / Math.max(1, timeSeries.length - 1)) * (chartW - 16) + 8;
                  const y =
                    chartH - 8 - (bucket.errorRatePct / Math.max(1, maxErrPct)) * (chartH - 16);
                  return (
                    <circle
                      key={bucket.bucketStartMs}
                      cx={x}
                      cy={y}
                      r={3}
                      fill="var(--red-text)"
                    >
                      <title>{`${bucket.label}: ${bucket.errorRatePct}% (${bucket.count4xx} 4xx / ${bucket.count5xx} 5xx)`}</title>
                    </circle>
                  );
                })}
              </svg>
              <div style={{ display: "flex", justifyContent: "space-between", fontSize: "11px", color: "var(--text-muted)" }}>
                <span>{timeSeries[0]?.label}</span>
                <span>Peak: {maxErrPct}%</span>
                <span>{timeSeries[timeSeries.length - 1]?.label}</span>
              </div>
            </div>
          )}
        </section>

        <section className="gw-card">
          <h2 className="gw-card-title">p95 Latency Time-Series (ms)</h2>
          {timeSeries.length === 0 ? (
            <div className="gw-empty">No time-series latency buckets yet.</div>
          ) : (
            <div>
              <svg
                role="img"
                aria-label="p95 latency time-series chart"
                viewBox={`0 0 ${chartW} ${chartH}`}
                style={{ width: "100%", height: "110px", overflow: "visible" }}
              >
                <path
                  d={p95Path}
                  fill="none"
                  stroke="var(--amber-text)"
                  strokeWidth="2.2"
                  strokeLinejoin="round"
                  strokeLinecap="round"
                />
                {timeSeries.map((bucket, idx) => {
                  const x =
                    timeSeries.length === 1
                      ? chartW / 2
                      : (idx / Math.max(1, timeSeries.length - 1)) * (chartW - 16) + 8;
                  const y =
                    chartH - 8 - (bucket.p95LatencyMs / Math.max(1, maxP95)) * (chartH - 16);
                  return (
                    <circle
                      key={bucket.bucketStartMs}
                      cx={x}
                      cy={y}
                      r={3}
                      fill="var(--amber-text)"
                    >
                      <title>{`${bucket.label}: p95 ${bucket.p95LatencyMs}ms`}</title>
                    </circle>
                  );
                })}
              </svg>
              <div style={{ display: "flex", justifyContent: "space-between", fontSize: "11px", color: "var(--text-muted)" }}>
                <span>{timeSeries[0]?.label}</span>
                <span>Peak p95: {maxP95}ms</span>
                <span>{timeSeries[timeSeries.length - 1]?.label}</span>
              </div>
            </div>
          )}
        </section>
      </div>

      <div className="gw-grid-2">
        <section className="gw-card">
          <h2 className="gw-card-title">Top APIs by Request Volume</h2>
          {topApis.length === 0 ? (
            <div className="gw-empty">No gateway traffic recorded yet.</div>
          ) : (
            <div className="gw-table-wrap">
              <table className="gw-table">
                <thead>
                  <tr>
                    <th>API</th>
                    <th>Volume</th>
                    <th>Error %</th>
                    <th>Avg Latency</th>
                  </tr>
                </thead>
                <tbody>
                  {topApis.map((item) => {
                    const pct = Math.round((item.requestCount / maxRequests) * 100);
                    return (
                      <tr key={item.apiId}>
                        <td>
                          <strong>{item.apiName}</strong>
                          <div className="gw-mono" style={{ color: "var(--text-muted)" }}>
                            {item.apiId}
                          </div>
                        </td>
                        <td style={{ minWidth: "150px" }}>
                          <div style={{ display: "flex", justifyContent: "space-between", fontSize: "12px", marginBottom: "4px" }}>
                            <span className="gw-mono">{item.requestCount}</span>
                            <span style={{ color: "var(--text-muted)" }}>{pct}%</span>
                          </div>
                          <div className="gw-progress-track">
                            <div className="gw-progress-fill" style={{ width: `${pct}%` }} />
                          </div>
                        </td>
                        <td>
                          <span className={`gw-badge ${item.errorRatePct > 5 ? "err" : "ok"}`}>
                            {item.errorRatePct}%
                          </span>
                        </td>
                        <td className="gw-mono">{item.avgLatencyMs}ms</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section className="gw-card">
          <h2 className="gw-card-title">Consumer Quota Consumption</h2>
          {quotas.length === 0 ? (
            <div className="gw-empty">No consumer quota usage recorded yet.</div>
          ) : (
            <div className="gw-table-wrap">
              <table className="gw-table">
                <thead>
                  <tr>
                    <th>Consumer</th>
                    <th>Used / Monthly Quota</th>
                    <th>Utilization</th>
                  </tr>
                </thead>
                <tbody>
                  {quotas.map((q) => {
                    const util = Math.min(100, q.utilizationPct ?? 0);
                    return (
                      <tr key={q.applicationId}>
                        <td>
                          <strong>{q.applicationName}</strong>
                        </td>
                        <td className="gw-mono">
                          {q.usedMonthlyQuota.toLocaleString()} /{" "}
                          {q.planMonthlyQuota !== null ? q.planMonthlyQuota.toLocaleString() : "∞"}
                        </td>
                        <td style={{ minWidth: "130px" }}>
                          {q.utilizationPct !== null ? (
                            <div>
                              <div style={{ fontSize: "12px", marginBottom: "4px" }}>
                                {q.utilizationPct}%
                              </div>
                              <div className="gw-progress-track">
                                <div
                                  className="gw-progress-fill"
                                  style={{
                                    width: `${util}%`,
                                    background:
                                      util >= 90
                                        ? "var(--red-text)"
                                        : util >= 75
                                          ? "var(--amber-text)"
                                          : "var(--blue-primary)",
                                  }}
                                />
                              </div>
                            </div>
                          ) : (
                            <span style={{ color: "var(--text-muted)" }}>Unlimited</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>

      <section className="gw-card" style={{ marginTop: "16px" }}>
        <h2 className="gw-card-title">Live Request Trace Viewer</h2>
        {recentTraces.length === 0 ? (
          <div className="gw-empty">No live traces recorded yet. Send traffic via the Try It Playground.</div>
        ) : (
          <div className="gw-table-wrap">
            <table className="gw-table">
              <thead>
                <tr>
                  <th>Time</th>
                  <th>Method &amp; Path</th>
                  <th>Consumer</th>
                  <th>Status</th>
                  <th>Latency</th>
                </tr>
              </thead>
              <tbody>
                {recentTraces.slice(0, 25).map((tr, idx) => (
                  <tr key={`${tr.timestamp_ms}-${idx}`}>
                    <td className="gw-mono" style={{ color: "var(--text-muted)" }}>
                      {new Date(tr.timestamp_ms).toLocaleTimeString()}
                    </td>
                    <td className="gw-mono">
                      <span className={`gw-method-badge ${tr.method}`}>{tr.method}</span>{" "}
                      {tr.path}
                    </td>
                    <td className="gw-mono">{tr.consumer_id}</td>
                    <td>
                      <span className={`gw-badge ${tr.status < 400 ? "ok" : "err"}`}>
                        {tr.status}
                      </span>
                    </td>
                    <td className="gw-mono">{tr.latency_ms}ms</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
