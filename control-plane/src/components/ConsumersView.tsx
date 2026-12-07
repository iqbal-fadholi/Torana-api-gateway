"use client";

import { useState } from "react";
import HelpTooltip from "./HelpTooltip";
import type {
  ApiRecord,
  ApplicationRecord,
  PackageRecord,
  PlanRecord,
  SubscriptionRecord,
} from "./types";

interface ConsumersViewProps {
  apis: ApiRecord[];
  apps: ApplicationRecord[];
  packages: PackageRecord[];
  plans: PlanRecord[];
  subscriptions: SubscriptionRecord[];
  guidedMode?: boolean;
  busy: boolean;
  onCreateApp: (input: { name: string; apiKey?: string }) => Promise<void>;
  onRotateAppKey?: (input: { appId: string; gracePeriodHours: number }) => Promise<void>;
  onRevokeAppKey?: (input: { appId: string; revokeKeyId: string }) => Promise<void>;
  onCreatePackage: (input: { name: string; apiIds: string[] }) => Promise<void>;
  onCreatePlan: (input: {
    packageId: string;
    name: string;
    rateLimitRpm: number;
    monthlyQuota: number;
  }) => Promise<void>;
  onCreateSubscription: (input: { applicationId: string; planId: string }) => Promise<void>;
}

export default function ConsumersView({
  apis,
  apps,
  packages,
  plans,
  subscriptions,
  guidedMode = true,
  busy,
  onCreateApp,
  onRotateAppKey,
  onRevokeAppKey,
  onCreatePackage,
  onCreatePlan,
  onCreateSubscription,
}: ConsumersViewProps) {
  const [subTab, setSubTab] = useState<"apps" | "monetization" | "subscriptions">("apps");
  const [appName, setAppName] = useState("");
  const [appApiKey, setAppApiKey] = useState("");
  const [graceHours, setGraceHours] = useState<number>(24);

  const [pkgName, setPkgName] = useState("");
  const [pkgApiIds, setPkgApiIds] = useState<string[]>([]);
  const [planPkgId, setPlanPkgId] = useState(packages[0]?.id ?? "");
  const [planName, setPlanName] = useState("");
  const [planRpm, setPlanRpm] = useState(60);
  const [planQuota, setPlanQuota] = useState(10000);

  const [subAppId, setSubAppId] = useState(apps[0]?.id ?? "");
  const [subPlanId, setSubPlanId] = useState(plans[0]?.id ?? "");

  const effectivePkgId = planPkgId || packages[0]?.id || "";
  const effectiveSubAppId = subAppId || apps[0]?.id || "";
  const effectiveSubPlanId = subPlanId || plans[0]?.id || "";

  return (
    <div className="gw-page">
      <div className="gw-page-header">
        <div>
          <h1>Consumers & Monetization</h1>
          <p>Manage registered consumer applications, API keys, monetization packages, plans, and quotas.</p>
        </div>
        <div className="gw-subtabs" style={{ marginBottom: 0 }}>
          <button
            type="button"
            className={`gw-subtab ${subTab === "apps" ? "active" : ""}`}
            onClick={() => setSubTab("apps")}
          >
            Applications ({apps.length})
          </button>
          <button
            type="button"
            className={`gw-subtab ${subTab === "monetization" ? "active" : ""}`}
            onClick={() => setSubTab("monetization")}
          >
            Packages & Plans ({plans.length})
          </button>
          <button
            type="button"
            className={`gw-subtab ${subTab === "subscriptions" ? "active" : ""}`}
            onClick={() => setSubTab("subscriptions")}
          >
            Subscriptions ({subscriptions.length})
          </button>
        </div>
      </div>

      {subTab === "apps" && (
        <div className="gw-grid-2">
          <section className="gw-card">
            <h2 className="gw-card-title">Register Consumer Application</h2>
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                await onCreateApp({
                  name: appName,
                  apiKey: appApiKey.trim().length >= 8 ? appApiKey.trim() : undefined,
                });
                setAppName("");
                setAppApiKey("");
              }}
            >
              <div className="gw-field">
                <label>Application Name</label>
                <input
                  className="gw-input"
                  placeholder="Mobile App iOS"
                  value={appName}
                  onChange={(e) => setAppName(e.target.value)}
                  required
                />
              </div>
              <div className="gw-field">
                <label>API Key (optional, leave empty to auto-generate)</label>
                <input
                  className="gw-input gw-mono"
                  placeholder="min 8 chars..."
                  value={appApiKey}
                  onChange={(e) => setAppApiKey(e.target.value)}
                />
              </div>
              <button type="submit" className="gw-btn dark" disabled={busy}>
                Create Consumer App
              </button>
            </form>
          </section>

          <section className="gw-card">
            <h2 className="gw-card-title">Consumer Applications</h2>
            {apps.length === 0 ? (
              <div className="gw-empty">No consumer applications registered yet.</div>
            ) : (
              <div className="gw-table-wrap">
                <table className="gw-table">
                  <thead>
                    <tr>
                      <th>Application</th>
                      <th>Status</th>
                      <th>
                        <span className="gw-label-with-help">
                          Active Keys &amp; Rotation
                          <HelpTooltip fieldKey="api_key_grace" guidedMode={guidedMode} align="right" />
                        </span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {apps.map((app) => {
                      const entries =
                        Array.isArray(app.apiKeyEntries) && app.apiKeyEntries.length > 0
                          ? app.apiKeyEntries
                          : [
                              {
                                id: "primary",
                                hash: app.apiKeyHash,
                                createdAt: "",
                                expiresAt: null,
                              },
                            ];
                      return (
                        <tr key={app.id}>
                          <td>
                            <strong>{app.name}</strong>
                            <div className="gw-mono" style={{ color: "var(--text-muted)" }}>
                              {app.id}
                            </div>
                          </td>
                          <td>
                            <span className="gw-badge ok">{app.status}</span>
                          </td>
                          <td>
                            <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
                              {entries.map((entry) => (
                                <div
                                  key={entry.id}
                                  style={{
                                    display: "flex",
                                    alignItems: "center",
                                    justifyContent: "space-between",
                                    gap: "8px",
                                    fontSize: "0.78rem",
                                  }}
                                >
                                  <span className="gw-mono">
                                    {entry.hash.slice(0, 14)}...{" "}
                                    {entry.expiresAt ? (
                                      <span className="gw-badge warn">
                                        grace until {entry.expiresAt.slice(0, 16)}Z
                                      </span>
                                    ) : (
                                      <span className="gw-badge ok">primary</span>
                                    )}
                                  </span>
                                  {onRevokeAppKey && entries.length > 1 && (
                                    <button
                                      type="button"
                                      className="gw-btn"
                                      style={{ padding: "2px 8px", fontSize: "0.72rem" }}
                                      disabled={busy}
                                      onClick={() =>
                                        void onRevokeAppKey({
                                          appId: app.id,
                                          revokeKeyId: entry.id,
                                        })
                                      }
                                    >
                                      Revoke
                                    </button>
                                  )}
                                </div>
                              ))}
                              {onRotateAppKey && (
                                <div style={{ display: "flex", gap: "6px", alignItems: "center", marginTop: "4px" }}>
                                  <select
                                    aria-label={`Grace period for ${app.name}`}
                                    className="gw-select"
                                    style={{ width: "auto", padding: "3px 8px", fontSize: "0.76rem" }}
                                    value={graceHours}
                                    onChange={(e) => setGraceHours(Number(e.target.value))}
                                  >
                                    <option value={0}>0h (Immediate)</option>
                                    <option value={1}>1h grace</option>
                                    <option value={24}>24h grace</option>
                                    <option value={72}>72h grace</option>
                                  </select>
                                  <button
                                    type="button"
                                    className="gw-btn"
                                    style={{ padding: "4px 10px", fontSize: "0.76rem" }}
                                    disabled={busy}
                                    onClick={() =>
                                      void onRotateAppKey({
                                        appId: app.id,
                                        gracePeriodHours: graceHours,
                                      })
                                    }
                                  >
                                    Rotate Key
                                  </button>
                                </div>
                              )}
                            </div>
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
      )}

      {subTab === "monetization" && (
        <div className="gw-grid-2">
          <section className="gw-card">
            <h2 className="gw-card-title">Create Package</h2>
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                await onCreatePackage({
                  name: pkgName,
                  apiIds: pkgApiIds.length > 0 ? pkgApiIds : apis[0] ? [apis[0].id] : [],
                });
                setPkgName("");
              }}
              style={{ marginBottom: "18px", paddingBottom: "16px", borderBottom: "1px solid var(--border)" }}
            >
              <div className="gw-field">
                <label>Package Name</label>
                <input
                  className="gw-input"
                  placeholder="Commerce Core Bundle"
                  value={pkgName}
                  onChange={(e) => setPkgName(e.target.value)}
                  required
                />
              </div>
              {apis.length > 0 && (
                <div className="gw-field">
                  <label>Included APIs</label>
                  <div style={{ display: "flex", flexWrap: "wrap", gap: "8px" }}>
                    {apis.map((api) => (
                      <label
                        key={api.id}
                        style={{
                          display: "inline-flex",
                          alignItems: "center",
                          gap: "5px",
                          fontSize: "12.5px",
                          fontWeight: 500,
                        }}
                      >
                        <input
                          type="checkbox"
                          checked={pkgApiIds.includes(api.id)}
                          onChange={(e) =>
                            setPkgApiIds((prev) =>
                              e.target.checked
                                ? [...prev, api.id]
                                : prev.filter((id) => id !== api.id)
                            )
                          }
                        />
                        {api.name}
                      </label>
                    ))}
                  </div>
                </div>
              )}
              <button type="submit" className="gw-btn" disabled={busy}>
                Create Package
              </button>
            </form>

            <h2 className="gw-card-title">Create Tiered Plan</h2>
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                await onCreatePlan({
                  packageId: effectivePkgId,
                  name: planName,
                  rateLimitRpm: planRpm,
                  monthlyQuota: planQuota,
                });
                setPlanName("");
              }}
            >
              <div className="gw-field">
                <label>Package</label>
                <select
                  className="gw-select"
                  value={effectivePkgId}
                  onChange={(e) => setPlanPkgId(e.target.value)}
                >
                  {packages.map((pkg) => (
                    <option key={pkg.id} value={pkg.id}>
                      {pkg.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="gw-field">
                <label>Plan Name</label>
                <input
                  className="gw-input"
                  placeholder="Pro Tier"
                  value={planName}
                  onChange={(e) => setPlanName(e.target.value)}
                  required
                />
              </div>
              <div className="gw-grid-2" style={{ gap: "10px" }}>
                <div className="gw-field">
                  <label className="gw-label-with-help">
                    Rate Limit (RPM)
                    <HelpTooltip fieldKey="plan_rate_limit_rpm" guidedMode={guidedMode} />
                  </label>
                  <input
                    type="number"
                    className="gw-input"
                    value={planRpm}
                    onChange={(e) => setPlanRpm(Number(e.target.value))}
                  />
                </div>
                <div className="gw-field">
                  <label className="gw-label-with-help">
                    Monthly Quota
                    <HelpTooltip fieldKey="plan_monthly_quota" guidedMode={guidedMode} />
                  </label>
                  <input
                    type="number"
                    className="gw-input"
                    value={planQuota}
                    onChange={(e) => setPlanQuota(Number(e.target.value))}
                  />
                </div>
              </div>
              <button type="submit" className="gw-btn dark" disabled={busy || !effectivePkgId}>
                Create Plan
              </button>
            </form>
          </section>

          <section className="gw-card">
            <h2 className="gw-card-title">Active Packages & Plans</h2>
            {plans.length === 0 ? (
              <div className="gw-empty">No plans configured yet.</div>
            ) : (
              <div className="gw-table-wrap">
                <table className="gw-table">
                  <thead>
                    <tr>
                      <th>Plan</th>
                      <th>Package</th>
                      <th>RPM</th>
                      <th>Monthly Quota</th>
                    </tr>
                  </thead>
                  <tbody>
                    {plans.map((p) => {
                      const pkg = packages.find((item) => item.id === p.packageId);
                      return (
                        <tr key={p.id}>
                          <td>
                            <strong>{p.name}</strong>
                          </td>
                          <td>{pkg?.name ?? p.packageId}</td>
                          <td className="gw-mono">{p.rateLimitRpm}</td>
                          <td className="gw-mono">{p.monthlyQuota.toLocaleString()}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      )}

      {subTab === "subscriptions" && (
        <div className="gw-grid-2">
          <section className="gw-card">
            <h2 className="gw-card-title">Activate Subscription</h2>
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                await onCreateSubscription({
                  applicationId: effectiveSubAppId,
                  planId: effectiveSubPlanId,
                });
              }}
            >
              <div className="gw-field">
                <label>Consumer Application</label>
                <select
                  className="gw-select"
                  value={effectiveSubAppId}
                  onChange={(e) => setSubAppId(e.target.value)}
                >
                  {apps.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="gw-field">
                <label>Plan</label>
                <select
                  className="gw-select"
                  value={effectiveSubPlanId}
                  onChange={(e) => setSubPlanId(e.target.value)}
                >
                  {plans.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} ({p.rateLimitRpm} rpm / {p.monthlyQuota}/mo)
                    </option>
                  ))}
                </select>
              </div>
              <button
                type="submit"
                className="gw-btn dark"
                disabled={busy || !effectiveSubAppId || !effectiveSubPlanId}
              >
                Activate Subscription
              </button>
            </form>
          </section>

          <section className="gw-card">
            <h2 className="gw-card-title">Subscriptions</h2>
            {subscriptions.length === 0 ? (
              <div className="gw-empty">No active subscriptions yet.</div>
            ) : (
              <div className="gw-table-wrap">
                <table className="gw-table">
                  <thead>
                    <tr>
                      <th>Application</th>
                      <th>Plan</th>
                      <th>Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {subscriptions.map((s) => {
                      const app = apps.find((a) => a.id === s.applicationId);
                      const plan = plans.find((p) => p.id === s.planId);
                      return (
                        <tr key={s.id}>
                          <td>{app?.name ?? s.applicationId}</td>
                          <td>{plan?.name ?? s.planId}</td>
                          <td>
                            <span className="gw-badge ok">{s.status}</span>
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
      )}
    </div>
  );
}
