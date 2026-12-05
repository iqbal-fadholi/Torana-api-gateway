"use client";

import type { AnalyticsSummaryState } from "./types";

interface AnalyticsViewProps {
  analytics: AnalyticsSummaryState | null;
  busy: boolean;
  onRefresh: () => Promise<void>;
}

export default function AnalyticsView({
  analytics,
  busy,
  onRefresh,
}: AnalyticsViewProps) {
  const topApis = analytics?.topApis ?? [];
  const maxRequests = Math.max(1, ...topApis.map((a) => a.requestCount));
  const quotas = analytics?.consumerQuotas ?? [];
  const recentTraces = analytics?.recentTraces ?? [];

  return (
    <div className="gw-page">
      <div className="gw-page-header">
        <div>
          <h1>Observability & Usage Analytics</h1>
          <p>Monitor request throughput, error rates (4xx/5xx), latency percentiles, and consumer quotas.</p>
        </div>
        <button
          type="button"
          className="gw-btn"
          disabled={busy}
          onClick={() => void onRefresh()}
        >
          Refresh Metrics
        </button>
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
