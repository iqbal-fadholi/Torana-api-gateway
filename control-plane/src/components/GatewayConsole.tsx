"use client";

import { useCallback, useEffect, useState } from "react";

type EnvName = "DEV" | "STAGING" | "PROD";
type TabName =
  | "apis"
  | "policies"
  | "apps"
  | "monetization"
  | "aliases"
  | "analytics"
  | "teams"
  | "snapshots";

interface TeamRecord {
  id: string;
  name: string;
  privileges: string[];
  members: string[];
}

interface AnalyticsSummaryState {
  totalRequests: number;
  count4xx: number;
  count5xx: number;
  errorRate4xxPct: number;
  errorRate5xxPct: number;
  latencyPercentiles: { p50Ms: number; p95Ms: number; p99Ms: number; avgMs: number };
  topApis: Array<{
    apiId: string;
    apiName: string;
    requestCount: number;
    count4xx: number;
    count5xx: number;
    errorRatePct: number;
    avgLatencyMs: number;
  }>;
  consumerQuotas: Array<{
    applicationId: string;
    applicationName: string;
    usedMonthlyQuota: number;
    planMonthlyQuota: number | null;
    utilizationPct: number | null;
  }>;
}

interface PackageRecord {
  id: string;
  name: string;
  description: string;
  apiIds: string[];
  status: string;
}

interface PlanRecord {
  id: string;
  packageId: string;
  name: string;
  rateLimitRpm: number;
  monthlyQuota: number;
  priceMonthlyCents: number;
  status: string;
}

interface SubscriptionRecord {
  id: string;
  applicationId: string;
  planId: string;
  status: string;
}

interface ApiRecord {
  id: string;
  name: string;
  slug: string;
  version: string;
  protocol: string;
  basePath: string;
  status: string;
}

interface RouteRecord {
  id: string;
  apiId: string;
  method: string;
  pathPattern: string;
  mockEnabled: boolean;
}

interface PolicyRecord {
  id: string;
  scopeType: "GLOBAL" | "API" | "RESOURCE" | "METHOD";
  scopeId: string | null;
  stage: number;
  policyType: string;
  configJson: Record<string, unknown>;
  enabled: boolean;
  priority: number;
}

interface ApplicationRecord {
  id: string;
  name: string;
  status: string;
  apiKeyHash: string;
}

interface AliasRecord {
  id: string;
  env: EnvName;
  name: string;
  value: string;
  isSecret: boolean;
}

interface SnapshotRecord {
  version: number;
  checksumSha256: string;
  publishedBy: string;
  createdAt: string;
  payloadJson: Record<string, unknown>;
}

interface AuditLogRecord {
  id: string;
  actor: string;
  action: string;
  resourceType: string;
  resourceId: string;
  createdAt: string;
}

const STAGES: Array<{ stage: number; name: string; defaultType: string; defaultConfig: string }> = [
  {
    stage: 1,
    name: "Threat Protection",
    defaultType: "THREAT_PROTECTION",
    defaultConfig: JSON.stringify({ max_body_bytes: 1048576, block_sql_injection: true }, null, 2),
  },
  {
    stage: 2,
    name: "Transport & CORS",
    defaultType: "CORS",
    defaultConfig: JSON.stringify({ allowed_origins: ["*"], allowed_methods: ["GET", "POST"] }, null, 2),
  },
  {
    stage: 3,
    name: "Identify & Authorize",
    defaultType: "IDENTIFY_AND_AUTHORIZE",
    defaultConfig: JSON.stringify(
      { methods: ["API_KEY"], lookup_mode: "GLOBAL_APPS", api_key_header: "X-API-Key", allowed_app_ids: [] },
      null,
      2
    ),
  },
  {
    stage: 4,
    name: "Traffic Optimization",
    defaultType: "TRAFFIC_OPTIMIZATION",
    defaultConfig: JSON.stringify({ rate_limit_rpm: 120, burst: 20, monthly_quota: 50000 }, null, 2),
  },
  {
    stage: 5,
    name: "Routing & Transform",
    defaultType: "ROUTING",
    defaultConfig: JSON.stringify({ upstream_url: "http://127.0.0.1:9000", timeout_ms: 5000 }, null, 2),
  },
  {
    stage: 6,
    name: "Mock / Invoke",
    defaultType: "MOCK_RESPONSE",
    defaultConfig: JSON.stringify({ status_code: 200, body: { ok: true } }, null, 2),
  },
  {
    stage: 7,
    name: "Response & Cache",
    defaultType: "RESPONSE_CACHE",
    defaultConfig: JSON.stringify({ cache_ttl_secs: 30, strip_headers: ["X-Powered-By"] }, null, 2),
  },
  {
    stage: 8,
    name: "Monitor & Error",
    defaultType: "MONITOR_SLA",
    defaultConfig: JSON.stringify({ max_latency_ms: 500, emit_access_log: true }, null, 2),
  },
];

const SAMPLE_OPENAPI = JSON.stringify(
  {
    openapi: "3.0.3",
    info: { title: "Orders Service", version: "1.0.0" },
    servers: [{ url: "http://127.0.0.1:9000/orders" }],
    paths: {
      "/": {
        get: { summary: "List orders" },
        post: { summary: "Create order" },
      },
      "/{id}": {
        get: { summary: "Get order detail" },
      },
    },
  },
  null,
  2
);

export default function GatewayConsole() {
  const [env, setEnv] = useState<EnvName>("DEV");
  const [tab, setTab] = useState<TabName>("apis");
  const [banner, setBanner] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const [apis, setApis] = useState<ApiRecord[]>([]);
  const [routes, setRoutes] = useState<RouteRecord[]>([]);
  const [policies, setPolicies] = useState<PolicyRecord[]>([]);
  const [apps, setApps] = useState<ApplicationRecord[]>([]);
  const [aliases, setAliases] = useState<AliasRecord[]>([]);
  const [packages, setPackages] = useState<PackageRecord[]>([]);
  const [plans, setPlans] = useState<PlanRecord[]>([]);
  const [subscriptions, setSubscriptions] = useState<SubscriptionRecord[]>([]);
  const [teams, setTeams] = useState<TeamRecord[]>([]);
  const [analytics, setAnalytics] = useState<AnalyticsSummaryState | null>(null);
  const [snapshots, setSnapshots] = useState<SnapshotRecord[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLogRecord[]>([]);

  const [previewJson, setPreviewJson] = useState<string>("");

  // API + OpenAPI form states
  const [apiName, setApiName] = useState("");
  const [apiSlug, setApiSlug] = useState("");
  const [apiBasePath, setApiBasePath] = useState("/orders");
  const [selectedApiId, setSelectedApiId] = useState<string>("");
  const [routeMethod, setRouteMethod] = useState("GET");
  const [routePath, setRoutePath] = useState("/orders");
  const [openApiText, setOpenApiText] = useState(SAMPLE_OPENAPI);
  const [openApiUpstream, setOpenApiUpstream] = useState("http://127.0.0.1:9000");

  // Policy Editor form state
  const [policyScopeType, setPolicyScopeType] = useState<"GLOBAL" | "API" | "RESOURCE" | "METHOD">("API");
  const [policyScopeId, setPolicyScopeId] = useState<string>("");
  const [policyStage, setPolicyStage] = useState<number>(3);
  const [policyType, setPolicyType] = useState<string>("IDENTIFY_AND_AUTHORIZE");
  const [policyConfigText, setPolicyConfigText] = useState<string>(STAGES[2].defaultConfig);
  const [policyPriority, setPolicyPriority] = useState<number>(0);

  // Consumer App form state
  const [appName, setAppName] = useState("");
  const [appApiKey, setAppApiKey] = useState("");

  // Alias form state
  const [aliasName, setAliasName] = useState("BACKEND_BASE_URL");
  const [aliasValue, setAliasValue] = useState("http://127.0.0.1:9000");

  // Monetization form state
  const [pkgName, setPkgName] = useState("");
  const [planPkgId, setPlanPkgId] = useState("");
  const [planName, setPlanName] = useState("");
  const [planRpm, setPlanRpm] = useState(60);
  const [planQuota, setPlanQuota] = useState(10000);
  const [subAppId, setSubAppId] = useState("");
  const [subPlanId, setSubPlanId] = useState("");
  const [teamName, setTeamName] = useState("");
  const [teamMember, setTeamMember] = useState("");
  const [teamPrivs, setTeamPrivs] = useState<string[]>(["MANAGE_APIS", "MANAGE_POLICIES", "VIEW_ANALYTICS"]);

  const loadAll = useCallback(async () => {
    try {
      const [
        apiRes,
        rtRes,
        polRes,
        appRes,
        alRes,
        pkgRes,
        plnRes,
        subRes,
        tmRes,
        anRes,
        snapRes,
        audRes,
      ] = await Promise.all([
        fetch("/api/v1/apis"),
        fetch("/api/v1/routes"),
        fetch("/api/v1/policies"),
        fetch("/api/v1/applications"),
        fetch("/api/v1/aliases"),
        fetch("/api/v1/packages"),
        fetch("/api/v1/plans"),
        fetch("/api/v1/subscriptions"),
        fetch("/api/v1/teams"),
        fetch("/api/v1/analytics/summary"),
        fetch("/api/v1/snapshots"),
        fetch("/api/v1/audit-logs"),
      ]);
      const [apiJ, rtJ, polJ, appJ, alJ, pkgJ, plnJ, subJ, tmJ, anJ, snapJ, audJ] = await Promise.all([
        apiRes.json(),
        rtRes.json(),
        polRes.json(),
        appRes.json(),
        alRes.json(),
        pkgRes.json(),
        plnRes.json(),
        subRes.json(),
        tmRes.json(),
        anRes.json(),
        snapRes.json(),
        audRes.json(),
      ]);
      const loadedApis = (apiJ.data ?? []) as ApiRecord[];
      const loadedApps = (appJ.data ?? []) as ApplicationRecord[];
      const loadedPkgs = (pkgJ.data ?? []) as PackageRecord[];
      const loadedPlans = (plnJ.data ?? []) as PlanRecord[];
      setApis(loadedApis);
      setRoutes((rtJ.data ?? []) as RouteRecord[]);
      setPolicies((polJ.data ?? []) as PolicyRecord[]);
      setApps(loadedApps);
      setAliases((alJ.data ?? []) as AliasRecord[]);
      setPackages(loadedPkgs);
      setPlans(loadedPlans);
      setSubscriptions((subJ.data ?? []) as SubscriptionRecord[]);
      setTeams((tmJ.data ?? []) as TeamRecord[]);
      setAnalytics((anJ.data ?? null) as AnalyticsSummaryState | null);
      setSnapshots((snapJ.data ?? []) as SnapshotRecord[]);
      setAuditLogs((audJ.data ?? []) as AuditLogRecord[]);
      if (loadedApis.length > 0 && !selectedApiId) {
        setSelectedApiId(loadedApis[0].id);
        setPolicyScopeId(loadedApis[0].id);
      }
      if (loadedPkgs.length > 0 && !planPkgId) setPlanPkgId(loadedPkgs[0].id);
      if (loadedApps.length > 0 && !subAppId) setSubAppId(loadedApps[0].id);
      if (loadedPlans.length > 0 && !subPlanId) setSubPlanId(loadedPlans[0].id);
    } catch (err) {
      setBanner({
        kind: "error",
        text: `Gagal memuat data control plane: ${err instanceof Error ? err.message : String(err)}`,
      });
    }
  }, [planPkgId, selectedApiId, subAppId, subPlanId]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  async function apiCall(url: string, init?: RequestInit) {
    setBusy(true);
    setBanner(null);
    try {
      const res = await fetch(url, {
        ...init,
        headers: {
          "content-type": "application/json",
          ...(init?.headers ?? {}),
        },
      });
      const json = (await res.json()) as Record<string, unknown>;
      if (!res.ok) {
        throw new Error(typeof json.error === "string" ? json.error : `HTTP ${res.status}`);
      }
      return json;
    } finally {
      setBusy(false);
    }
  }

  async function handleCreateApi(e: React.FormEvent) {
    e.preventDefault();
    try {
      await apiCall("/api/v1/apis", {
        method: "POST",
        body: JSON.stringify({
          name: apiName,
          slug: apiSlug,
          basePath: apiBasePath,
          status: "ACTIVE",
        }),
      });
      setApiName("");
      setApiSlug("");
      setBanner({ kind: "success", text: "API berhasil dibuat." });
      await loadAll();
    } catch (err) {
      setBanner({ kind: "error", text: err instanceof Error ? err.message : String(err) });
    }
  }

  async function handleImportOpenApi(e: React.FormEvent) {
    e.preventDefault();
    try {
      const parsedSpec = JSON.parse(openApiText) as Record<string, unknown>;
      const res = await apiCall("/api/v1/openapi/import", {
        method: "POST",
        body: JSON.stringify({
          spec: parsedSpec,
          upstreamUrl: openApiUpstream || undefined,
          status: "ACTIVE",
          createRoutingPolicy: true,
        }),
      });
      const imported = res.data as { api?: ApiRecord; routes?: RouteRecord[] };
      setBanner({
        kind: "success",
        text: `OpenAPI berhasil diimpor (${imported.api?.name ?? "API"}, ${imported.routes?.length ?? 0} route).`,
      });
      await loadAll();
    } catch (err) {
      setBanner({ kind: "error", text: err instanceof Error ? err.message : String(err) });
    }
  }

  async function handleCreateRoute(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedApiId) {
      setBanner({ kind: "error", text: "Pilih API terlebih dahulu." });
      return;
    }
    try {
      await apiCall("/api/v1/routes", {
        method: "POST",
        body: JSON.stringify({
          apiId: selectedApiId,
          method: routeMethod,
          pathPattern: routePath,
          mockEnabled: false,
        }),
      });
      setBanner({ kind: "success", text: "Route berhasil ditambahkan." });
      await loadAll();
    } catch (err) {
      setBanner({ kind: "error", text: err instanceof Error ? err.message : String(err) });
    }
  }

  async function handleCreatePolicy(e: React.FormEvent) {
    e.preventDefault();
    try {
      const configJson = JSON.parse(policyConfigText) as Record<string, unknown>;
      await apiCall("/api/v1/policies", {
        method: "POST",
        body: JSON.stringify({
          scopeType: policyScopeType,
          scopeId: policyScopeType === "GLOBAL" ? null : policyScopeId || null,
          stage: policyStage,
          policyType,
          configJson,
          enabled: true,
          priority: policyPriority,
        }),
      });
      setBanner({ kind: "success", text: `Policy stage ${policyStage} (${policyType}) ditambahkan.` });
      await loadAll();
    } catch (err) {
      setBanner({ kind: "error", text: err instanceof Error ? err.message : String(err) });
    }
  }

  async function handleTogglePolicy(policy: PolicyRecord) {
    try {
      await apiCall(`/api/v1/policies/${policy.id}`, {
        method: "PATCH",
        body: JSON.stringify({ enabled: !policy.enabled }),
      });
      await loadAll();
    } catch (err) {
      setBanner({ kind: "error", text: err instanceof Error ? err.message : String(err) });
    }
  }

  async function handleDeletePolicy(policyId: string) {
    try {
      await apiCall(`/api/v1/policies/${policyId}`, { method: "DELETE" });
      await loadAll();
    } catch (err) {
      setBanner({ kind: "error", text: err instanceof Error ? err.message : String(err) });
    }
  }

  async function handleCreateApp(e: React.FormEvent) {
    e.preventDefault();
    try {
      const res = await apiCall("/api/v1/applications", {
        method: "POST",
        body: JSON.stringify({
          name: appName,
          apiKey: appApiKey.trim().length >= 8 ? appApiKey.trim() : undefined,
          status: "ACTIVE",
        }),
      });
      const data = res.data as { apiKey?: string };
      setAppName("");
      setAppApiKey("");
      setBanner({
        kind: "success",
        text: `Aplikasi dibuat. API Key: ${data.apiKey ?? "(tersimpan terhash)"}`,
      });
      await loadAll();
    } catch (err) {
      setBanner({ kind: "error", text: err instanceof Error ? err.message : String(err) });
    }
  }

  async function handleCreateAlias(e: React.FormEvent) {
    e.preventDefault();
    try {
      await apiCall("/api/v1/aliases", {
        method: "POST",
        body: JSON.stringify({
          env,
          name: aliasName,
          value: aliasValue,
          isSecret: false,
        }),
      });
      setBanner({ kind: "success", text: `Alias ${aliasName} (${env}) disimpan.` });
      await loadAll();
    } catch (err) {
      setBanner({ kind: "error", text: err instanceof Error ? err.message : String(err) });
    }
  }

  async function handlePreviewEffectivePolicy() {
    try {
      const res = await apiCall("/api/v1/compiler/preview", {
        method: "POST",
        body: JSON.stringify({ env }),
      });
      setPreviewJson(JSON.stringify(res.snapshot ?? res, null, 2));
      setBanner({ kind: "success", text: `Preview Effective Policy (${env}) berhasil dikompilasi.` });
    } catch (err) {
      setBanner({ kind: "error", text: err instanceof Error ? err.message : String(err) });
    }
  }

  async function handlePublishSnapshot() {
    try {
      const res = await apiCall("/api/v1/snapshots/publish", {
        method: "POST",
        body: JSON.stringify({ env, publishedBy: "admin-ui" }),
      });
      const snap = res.snapshot as { version?: number; checksum?: string } | undefined;
      setBanner({
        kind: "success",
        text: `Snapshot v${snap?.version ?? "?"} (${snap?.checksum?.slice(0, 18) ?? ""}...) dipublish ke Redis Pub/Sub.`,
      });
      await loadAll();
    } catch (err) {
      setBanner({ kind: "error", text: err instanceof Error ? err.message : String(err) });
    }
  }

  async function handleCreatePackage(e: React.FormEvent) {
    e.preventDefault();
    try {
      await apiCall("/api/v1/packages", {
        method: "POST",
        body: JSON.stringify({ name: pkgName, apiIds: selectedApiId ? [selectedApiId] : [] }),
      });
      setPkgName("");
      setBanner({ kind: "success", text: "Package berhasil dibuat." });
      await loadAll();
    } catch (err) {
      setBanner({ kind: "error", text: err instanceof Error ? err.message : String(err) });
    }
  }

  async function handleCreatePlan(e: React.FormEvent) {
    e.preventDefault();
    try {
      await apiCall("/api/v1/plans", {
        method: "POST",
        body: JSON.stringify({
          packageId: planPkgId,
          name: planName,
          rateLimitRpm: planRpm,
          monthlyQuota: planQuota,
        }),
      });
      setPlanName("");
      setBanner({ kind: "success", text: "Plan kuota & rate limit berhasil dibuat." });
      await loadAll();
    } catch (err) {
      setBanner({ kind: "error", text: err instanceof Error ? err.message : String(err) });
    }
  }

  async function handleCreateSubscription(e: React.FormEvent) {
    e.preventDefault();
    try {
      await apiCall("/api/v1/subscriptions", {
        method: "POST",
        body: JSON.stringify({ applicationId: subAppId, planId: subPlanId, status: "ACTIVE" }),
      });
      setBanner({ kind: "success", text: "Subscription aktif dibuat. Klik Publish untuk sinkronisasi ke Data Plane." });
      await loadAll();
    } catch (err) {
      setBanner({ kind: "error", text: err instanceof Error ? err.message : String(err) });
    }
  }

  async function handleCreateTeam(e: React.FormEvent) {
    e.preventDefault();
    try {
      await apiCall("/api/v1/teams", {
        method: "POST",
        body: JSON.stringify({
          name: teamName,
          privileges: teamPrivs,
          members: teamMember.trim() ? [teamMember.trim()] : [],
        }),
      });
      setTeamName("");
      setTeamMember("");
      setBanner({ kind: "success", text: "Team & RBAC privileges berhasil dibuat." });
      await loadAll();
    } catch (err) {
      setBanner({ kind: "error", text: err instanceof Error ? err.message : String(err) });
    }
  }

  const latestSnapshot = snapshots[0];

  return (
    <div className="gw-shell">
      <header className="gw-header">
        <div className="gw-title">
          <h1>Custom API Gateway — Control Plane</h1>
          <p>
            Pingora Data Plane Control Plane ·{" "}
            {latestSnapshot ? `Snapshot v${latestSnapshot.version}` : "Belum ada snapshot terpublish"}
          </p>
        </div>

        <div className="gw-actions">
          <select
            aria-label="Environment"
            className="gw-select"
            style={{ width: "auto" }}
            value={env}
            onChange={(e) => setEnv(e.target.value as EnvName)}
          >
            <option value="DEV">DEV</option>
            <option value="STAGING">STAGING</option>
            <option value="PROD">PROD</option>
          </select>
          <button
            type="button"
            className="gw-btn"
            disabled={busy}
            onClick={() => void handlePreviewEffectivePolicy()}
          >
            Preview Effective Policy JSON
          </button>
          <button
            type="button"
            className="gw-btn primary"
            disabled={busy}
            onClick={() => void handlePublishSnapshot()}
          >
            Publish Snapshot
          </button>
        </div>
      </header>

      {banner && <div className={`gw-banner ${banner.kind}`}>{banner.text}</div>}

      <nav className="gw-tabs">
        {(
          [
            ["apis", `APIs & OpenAPI (${apis.length})`],
            ["policies", `8-Stage Policy Editor (${policies.length})`],
            ["apps", `Consumer Apps (${apps.length})`],
            ["monetization", `Monetization (${plans.length})`],
            ["aliases", `Aliases (${aliases.length})`],
            ["analytics", "Observability & Analytics"],
            ["teams", `Teams & RBAC (${teams.length})`],
            ["snapshots", `Snapshots & Audit (${snapshots.length})`],
          ] as Array<[TabName, string]>
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            className={`gw-tab ${tab === key ? "active" : ""}`}
            onClick={() => setTab(key)}
          >
            {label}
          </button>
        ))}
      </nav>

      {previewJson && (
        <section className="gw-card" style={{ marginBottom: "1rem" }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "0.5rem" }}>
            <h2 style={{ margin: 0 }}>Effective Policy JSON Preview ({env})</h2>
            <button type="button" className="gw-btn sm" onClick={() => setPreviewJson("")}>
              Tutup Preview
            </button>
          </div>
          <pre className="gw-pre">{previewJson}</pre>
        </section>
      )}

      {tab === "apis" && (
        <div className="gw-grid">
          <section className="gw-card">
            <h2>Import OpenAPI 3.0</h2>
            <form onSubmit={(e) => void handleImportOpenApi(e)}>
              <div className="gw-field">
                <label>Upstream Origin / Alias</label>
                <input
                  className="gw-input"
                  value={openApiUpstream}
                  onChange={(e) => setOpenApiUpstream(e.target.value)}
                  placeholder="http://127.0.0.1:9000"
                />
              </div>
              <div className="gw-field">
                <label>OpenAPI 3.0 JSON</label>
                <textarea
                  className="gw-textarea"
                  value={openApiText}
                  onChange={(e) => setOpenApiText(e.target.value)}
                />
              </div>
              <button type="submit" className="gw-btn primary" disabled={busy}>
                Import OpenAPI 3.0
              </button>
            </form>
          </section>

          <section className="gw-card">
            <h2>API Registry & Routes</h2>
            <form onSubmit={(e) => void handleCreateApi(e)} style={{ marginBottom: "1rem" }}>
              <div className="gw-grid" style={{ gridTemplateColumns: "1fr 1fr", gap: "0.5rem" }}>
                <div className="gw-field">
                  <label>Nama API</label>
                  <input
                    className="gw-input"
                    value={apiName}
                    onChange={(e) => setApiName(e.target.value)}
                    placeholder="Payment API"
                    required
                  />
                </div>
                <div className="gw-field">
                  <label>Slug</label>
                  <input
                    className="gw-input"
                    value={apiSlug}
                    onChange={(e) => setApiSlug(e.target.value)}
                    placeholder="payment-api"
                    required
                  />
                </div>
              </div>
              <div className="gw-field">
                <label>Base Path</label>
                <input
                  className="gw-input"
                  value={apiBasePath}
                  onChange={(e) => setApiBasePath(e.target.value)}
                  required
                />
              </div>
              <button type="submit" className="gw-btn" disabled={busy}>
                Tambah API Manual
              </button>
            </form>

            <table className="gw-table">
              <thead>
                <tr>
                  <th>Nama</th>
                  <th>Base Path</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {apis.map((api) => (
                  <tr
                    key={api.id}
                    onClick={() => setSelectedApiId(api.id)}
                    style={{ cursor: "pointer", background: selectedApiId === api.id ? "rgba(79,140,255,0.12)" : "transparent" }}
                  >
                    <td>
                      <strong>{api.name}</strong>
                      <div className="gw-mono" style={{ color: "var(--muted)" }}>{api.slug}</div>
                    </td>
                    <td className="gw-mono">{api.basePath}</td>
                    <td><span className="gw-badge ok">{api.status}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>

            {selectedApiId && (
              <div style={{ marginTop: "1rem" }}>
                <h3>Routes</h3>
                <form onSubmit={(e) => void handleCreateRoute(e)} style={{ display: "flex", gap: "0.5rem", marginBottom: "0.75rem" }}>
                  <select className="gw-select" style={{ width: "110px" }} value={routeMethod} onChange={(e) => setRouteMethod(e.target.value)}>
                    {["GET", "POST", "PUT", "PATCH", "DELETE"].map((m) => (
                      <option key={m} value={m}>{m}</option>
                    ))}
                  </select>
                  <input className="gw-input" value={routePath} onChange={(e) => setRoutePath(e.target.value)} />
                  <button type="submit" className="gw-btn" disabled={busy}>+ Route</button>
                </form>
                <table className="gw-table">
                  <tbody>
                    {routes
                      .filter((r) => r.apiId === selectedApiId)
                      .map((r) => (
                        <tr key={r.id}>
                          <td><span className="gw-badge">{r.method}</span></td>
                          <td className="gw-mono">{r.pathPattern}</td>
                          <td className="gw-mono" style={{ color: "var(--muted)" }}>{r.id}</td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      )}

      {tab === "policies" && (
        <section className="gw-card">
          <h2>Visual 8-Stage Policy Editor</h2>
          <form onSubmit={(e) => void handleCreatePolicy(e)} className="gw-grid" style={{ marginBottom: "1rem" }}>
            <div>
              <div className="gw-field">
                <label>Scope Precedence (Global &gt; Method &gt; Resource &gt; API)</label>
                <select
                  className="gw-select"
                  value={policyScopeType}
                  onChange={(e) => setPolicyScopeType(e.target.value as PolicyRecord["scopeType"])}
                >
                  <option value="GLOBAL">GLOBAL</option>
                  <option value="API">API</option>
                  <option value="RESOURCE">RESOURCE</option>
                  <option value="METHOD">METHOD</option>
                </select>
              </div>
              {policyScopeType !== "GLOBAL" && (
                <div className="gw-field">
                  <label>{policyScopeType === "API" ? "Target API" : "Target Route / Resource"}</label>
                  <select className="gw-select" value={policyScopeId} onChange={(e) => setPolicyScopeId(e.target.value)}>
                    <option value="">-- Pilih Target --</option>
                    {(policyScopeType === "API" ? apis : routes).map((item) => (
                      <option key={item.id} value={item.id}>
                        {"name" in item ? `${item.name} (${item.basePath})` : `${item.method} ${item.pathPattern}`}
                      </option>
                    ))}
                  </select>
                </div>
              )}
              <div className="gw-grid" style={{ gridTemplateColumns: "2fr 1fr", gap: "0.5rem" }}>
                <div className="gw-field">
                  <label>Stage (1–8)</label>
                  <select
                    className="gw-select"
                    value={policyStage}
                    onChange={(e) => {
                      const nextStage = Number(e.target.value);
                      setPolicyStage(nextStage);
                      const def = STAGES.find((s) => s.stage === nextStage);
                      if (def) {
                        setPolicyType(def.defaultType);
                        setPolicyConfigText(def.defaultConfig);
                      }
                    }}
                  >
                    {STAGES.map((s) => (
                      <option key={s.stage} value={s.stage}>
                        Stage {s.stage}: {s.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="gw-field">
                  <label>Priority</label>
                  <input
                    type="number"
                    className="gw-input"
                    value={policyPriority}
                    onChange={(e) => setPolicyPriority(Number(e.target.value))}
                  />
                </div>
              </div>
              <div className="gw-field">
                <label>Policy Type</label>
                <input className="gw-input" value={policyType} onChange={(e) => setPolicyType(e.target.value)} />
              </div>
            </div>

            <div>
              <div className="gw-field">
                <label>Config JSON (mendukung {"${alias.NAME}"})</label>
                <textarea
                  className="gw-textarea"
                  style={{ minHeight: "170px" }}
                  value={policyConfigText}
                  onChange={(e) => setPolicyConfigText(e.target.value)}
                />
              </div>
              <button type="submit" className="gw-btn primary" disabled={busy}>
                Simpan Policy ke Stage {policyStage}
              </button>
            </div>
          </form>

          <div className="gw-stages">
            {STAGES.map((stageInfo) => {
              const stagePolicies = policies.filter((p) => p.stage === stageInfo.stage);
              return (
                <div key={stageInfo.stage} className="gw-stage-card">
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "0.5rem" }}>
                    <strong>Stage {stageInfo.stage}: {stageInfo.name}</strong>
                    <span className="gw-badge">{stagePolicies.length}</span>
                  </div>
                  {stagePolicies.length === 0 ? (
                    <p style={{ margin: 0, color: "var(--muted)", fontSize: "0.8rem" }}>Belum ada policy aktif.</p>
                  ) : (
                    stagePolicies.map((pol) => (
                      <div key={pol.id} style={{ borderTop: "1px solid var(--border)", paddingTop: "0.45rem", marginTop: "0.45rem" }}>
                        <div style={{ display: "flex", justifyContent: "space-between", gap: "0.4rem" }}>
                          <span className="gw-mono">{pol.policyType}</span>
                          <span className="gw-badge">{pol.scopeType}</span>
                        </div>
                        <pre className="gw-pre" style={{ marginTop: "0.35rem", maxHeight: "90px" }}>
                          {JSON.stringify(pol.configJson)}
                        </pre>
                        <div style={{ display: "flex", gap: "0.4rem", marginTop: "0.35rem" }}>
                          <button type="button" className="gw-btn sm" onClick={() => void handleTogglePolicy(pol)}>
                            {pol.enabled ? "Disable" : "Enable"}
                          </button>
                          <button type="button" className="gw-btn sm danger" onClick={() => void handleDeletePolicy(pol.id)}>
                            Hapus
                          </button>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              );
            })}
          </div>
        </section>
      )}

      {tab === "apps" && (
        <div className="gw-grid">
          <section className="gw-card">
            <h2>Daftarkan Consumer Application</h2>
            <form onSubmit={(e) => void handleCreateApp(e)}>
              <div className="gw-field">
                <label>Nama Aplikasi</label>
                <input className="gw-input" value={appName} onChange={(e) => setAppName(e.target.value)} required />
              </div>
              <div className="gw-field">
                <label>API Key Opsional (kosongkan untuk auto-generate)</label>
                <input className="gw-input" value={appApiKey} onChange={(e) => setAppApiKey(e.target.value)} />
              </div>
              <button type="submit" className="gw-btn primary" disabled={busy}>Buat Consumer App</button>
            </form>
          </section>
          <section className="gw-card">
            <h2>Daftar Consumer Apps</h2>
            <table className="gw-table">
              <thead>
                <tr>
                  <th>Nama</th>
                  <th>Status</th>
                  <th>API Key Hash</th>
                </tr>
              </thead>
              <tbody>
                {apps.map((app) => (
                  <tr key={app.id}>
                    <td><strong>{app.name}</strong><div className="gw-mono">{app.id}</div></td>
                    <td><span className="gw-badge ok">{app.status}</span></td>
                    <td className="gw-mono">{app.apiKeyHash.slice(0, 18)}...</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        </div>
      )}

      {tab === "monetization" && (
        <div className="gw-grid">
          <section className="gw-card">
            <h2>Packages & Plans</h2>
            <form onSubmit={(e) => void handleCreatePackage(e)} style={{ marginBottom: "1rem" }}>
              <div className="gw-field">
                <label>Nama Package</label>
                <input className="gw-input" value={pkgName} onChange={(e) => setPkgName(e.target.value)} required />
              </div>
              <button type="submit" className="gw-btn" disabled={busy}>Buat Package</button>
            </form>
            <form onSubmit={(e) => void handleCreatePlan(e)}>
              <div className="gw-field">
                <label>Package</label>
                <select className="gw-select" value={planPkgId} onChange={(e) => setPlanPkgId(e.target.value)}>
                  {packages.map((pkg) => <option key={pkg.id} value={pkg.id}>{pkg.name}</option>)}
                </select>
              </div>
              <div className="gw-field">
                <label>Nama Plan</label>
                <input className="gw-input" value={planName} onChange={(e) => setPlanName(e.target.value)} required />
              </div>
              <div className="gw-grid" style={{ gridTemplateColumns: "1fr 1fr", gap: "0.5rem" }}>
                <div className="gw-field">
                  <label>Rate Limit (RPM)</label>
                  <input type="number" className="gw-input" value={planRpm} onChange={(e) => setPlanRpm(Number(e.target.value))} />
                </div>
                <div className="gw-field">
                  <label>Monthly Quota</label>
                  <input type="number" className="gw-input" value={planQuota} onChange={(e) => setPlanQuota(Number(e.target.value))} />
                </div>
              </div>
              <button type="submit" className="gw-btn primary" disabled={busy || !planPkgId}>Buat Plan</button>
            </form>
          </section>
          <section className="gw-card">
            <h2>Subscriptions</h2>
            <form onSubmit={(e) => void handleCreateSubscription(e)} style={{ marginBottom: "1rem" }}>
              <div className="gw-field">
                <label>Consumer Application</label>
                <select className="gw-select" value={subAppId} onChange={(e) => setSubAppId(e.target.value)}>
                  {apps.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
                </select>
              </div>
              <div className="gw-field">
                <label>Plan</label>
                <select className="gw-select" value={subPlanId} onChange={(e) => setSubPlanId(e.target.value)}>
                  {plans.map((p) => <option key={p.id} value={p.id}>{p.name} ({p.rateLimitRpm} rpm / {p.monthlyQuota}/mo)</option>)}
                </select>
              </div>
              <button type="submit" className="gw-btn primary" disabled={busy || !subAppId || !subPlanId}>Aktifkan Subscription</button>
            </form>
            <table className="gw-table">
              <thead>
                <tr><th>App</th><th>Plan</th><th>Status</th></tr>
              </thead>
              <tbody>
                {subscriptions.map((s) => (
                  <tr key={s.id}>
                    <td className="gw-mono">{s.applicationId}</td>
                    <td className="gw-mono">{s.planId}</td>
                    <td><span className="gw-badge ok">{s.status}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        </div>
      )}

      {tab === "aliases" && (
        <div className="gw-grid">
          <section className="gw-card">
            <h2>Simpan Alias ({env})</h2>
            <form onSubmit={(e) => void handleCreateAlias(e)}>
              <div className="gw-field">
                <label>Nama Alias (UPPER_SNAKE_CASE)</label>
                <input className="gw-input" value={aliasName} onChange={(e) => setAliasName(e.target.value)} required />
              </div>
              <div className="gw-field">
                <label>Value untuk {env}</label>
                <input className="gw-input" value={aliasValue} onChange={(e) => setAliasValue(e.target.value)} required />
              </div>
              <button type="submit" className="gw-btn primary" disabled={busy}>Simpan Alias</button>
            </form>
          </section>
          <section className="gw-card">
            <h2>Environment Variables / Aliases</h2>
            <table className="gw-table">
              <thead>
                <tr>
                  <th>Env</th>
                  <th>Key</th>
                  <th>Value</th>
                </tr>
              </thead>
              <tbody>
                {aliases.map((al) => (
                  <tr key={al.id}>
                    <td><span className="gw-badge">{al.env}</span></td>
                    <td className="gw-mono">{al.name}</td>
                    <td className="gw-mono">{al.value}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        </div>
      )}

      {tab === "analytics" && (
        <div>
          <div className="gw-grid" style={{ marginBottom: "1rem" }}>
            <section className="gw-card">
              <h2>Total Gateway Requests</h2>
              <div style={{ fontSize: "1.8rem", fontWeight: 700 }}>{analytics?.totalRequests ?? 0}</div>
              <button type="button" className="gw-btn sm" style={{ marginTop: "0.5rem" }} onClick={() => void loadAll()}>
                Refresh Metrics
              </button>
            </section>
            <section className="gw-card">
              <h2>Error Rates (4xx / 5xx)</h2>
              <div style={{ fontSize: "1.35rem", fontWeight: 700 }}>
                4xx: {analytics?.errorRate4xxPct ?? 0}% · 5xx: {analytics?.errorRate5xxPct ?? 0}%
              </div>
              <div className="gw-mono" style={{ color: "var(--muted)", marginTop: "0.25rem" }}>
                {analytics?.count4xx ?? 0} 4xx · {analytics?.count5xx ?? 0} 5xx
              </div>
            </section>
            <section className="gw-card">
              <h2>Latency Percentiles</h2>
              <div style={{ fontSize: "1.2rem", fontWeight: 700 }}>
                p50: {analytics?.latencyPercentiles.p50Ms ?? 0}ms · p95: {analytics?.latencyPercentiles.p95Ms ?? 0}ms · p99: {analytics?.latencyPercentiles.p99Ms ?? 0}ms
              </div>
              <div className="gw-mono" style={{ color: "var(--muted)", marginTop: "0.25rem" }}>
                avg: {analytics?.latencyPercentiles.avgMs ?? 0}ms
              </div>
            </section>
          </div>

          <div className="gw-grid">
            <section className="gw-card">
              <h2>Top APIs</h2>
              <table className="gw-table">
                <thead>
                  <tr><th>API</th><th>Requests</th><th>Error %</th><th>Avg Latency</th></tr>
                </thead>
                <tbody>
                  {(analytics?.topApis ?? []).map((item) => (
                    <tr key={item.apiId}>
                      <td><strong>{item.apiName}</strong><div className="gw-mono">{item.apiId}</div></td>
                      <td>{item.requestCount}</td>
                      <td>{item.errorRatePct}%</td>
                      <td className="gw-mono">{item.avgLatencyMs}ms</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
            <section className="gw-card">
              <h2>Consumer Quota Consumption</h2>
              <table className="gw-table">
                <thead>
                  <tr><th>Consumer</th><th>Used</th><th>Monthly Quota</th><th>Utilization</th></tr>
                </thead>
                <tbody>
                  {(analytics?.consumerQuotas ?? []).map((q) => (
                    <tr key={q.applicationId}>
                      <td><strong>{q.applicationName}</strong></td>
                      <td className="gw-mono">{q.usedMonthlyQuota}</td>
                      <td className="gw-mono">{q.planMonthlyQuota ?? "∞"}</td>
                      <td>{q.utilizationPct !== null ? `${q.utilizationPct}%` : "-"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          </div>
        </div>
      )}

      {tab === "teams" && (
        <div className="gw-grid">
          <section className="gw-card">
            <h2>Buat Team RBAC</h2>
            <form onSubmit={(e) => void handleCreateTeam(e)}>
              <div className="gw-field">
                <label>Nama Team</label>
                <input className="gw-input" value={teamName} onChange={(e) => setTeamName(e.target.value)} required />
              </div>
              <div className="gw-field">
                <label>Member Actor ID Opsional</label>
                <input className="gw-input" value={teamMember} onChange={(e) => setTeamMember(e.target.value)} placeholder="dev-alice" />
              </div>
              <div className="gw-field">
                <label>Functional Privileges</label>
                <div style={{ display: "flex", flexWrap: "wrap", gap: "0.5rem" }}>
                  {["MANAGE_APIS", "MANAGE_POLICIES", "MANAGE_SECURITY", "MANAGE_PLANS", "VIEW_ANALYTICS"].map((priv) => (
                    <label key={priv} style={{ display: "inline-flex", alignItems: "center", gap: "0.3rem", fontSize: "0.8rem" }}>
                      <input
                        type="checkbox"
                        checked={teamPrivs.includes(priv)}
                        onChange={(e) =>
                          setTeamPrivs((prev) =>
                            e.target.checked ? [...prev, priv] : prev.filter((p) => p !== priv)
                          )
                        }
                      />
                      {priv}
                    </label>
                  ))}
                </div>
              </div>
              <button type="submit" className="gw-btn primary" disabled={busy}>Simpan Team</button>
            </form>
          </section>
          <section className="gw-card">
            <h2>Daftar Teams & Privileges</h2>
            <table className="gw-table">
              <thead>
                <tr><th>Team</th><th>Privileges</th><th>Members</th></tr>
              </thead>
              <tbody>
                {teams.map((t) => (
                  <tr key={t.id}>
                    <td><strong>{t.name}</strong><div className="gw-mono">{t.id}</div></td>
                    <td>{t.privileges.map((p) => <span key={p} className="gw-badge" style={{ marginRight: "0.25rem" }}>{p}</span>)}</td>
                    <td className="gw-mono">{t.members.join(", ") || "-"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        </div>
      )}

      {tab === "snapshots" && (
        <div className="gw-grid">
          <section className="gw-card">
            <h2>Published Config Snapshots</h2>
            <table className="gw-table">
              <thead>
                <tr>
                  <th>Version</th>
                  <th>Published By</th>
                  <th>Checksum</th>
                </tr>
              </thead>
              <tbody>
                {snapshots.map((snap) => (
                  <tr key={snap.version}>
                    <td><span className="gw-badge ok">v{snap.version}</span></td>
                    <td>{snap.publishedBy}</td>
                    <td className="gw-mono">{snap.checksumSha256.slice(0, 22)}...</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
          <section className="gw-card">
            <h2>Audit Trail</h2>
            <table className="gw-table">
              <thead>
                <tr>
                  <th>Actor</th>
                  <th>Action</th>
                  <th>Entity</th>
                </tr>
              </thead>
              <tbody>
                {auditLogs.map((log) => (
                  <tr key={log.id}>
                    <td>{log.actor}</td>
                    <td><span className="gw-badge">{log.action}</span></td>
                    <td className="gw-mono">{log.resourceType}:{log.resourceId}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        </div>
      )}
    </div>
  );
}
