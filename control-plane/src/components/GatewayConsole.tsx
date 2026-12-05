"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import AliasesView from "./AliasesView";
import AnalyticsView from "./AnalyticsView";
import ApisView from "./ApisView";
import ConsumersView from "./ConsumersView";
import PolicyDesigner from "./PolicyDesigner";
import TemplatesView from "./TemplatesView";
import UserSettingsView from "./UserSettingsView";
import {
  BrandLogoIcon,
  ChevronDownIcon,
  NavAliasesIcon,
  NavAnalyticsIcon,
  NavApisIcon,
  NavConsumersIcon,
  NavPoliciesIcon,
  NavSettingsIcon,
  NavTemplatesIcon,
} from "./icons";
import type {
  AliasRecord,
  AnalyticsSummaryState,
  ApiRecord,
  ApplicationRecord,
  AuditLogRecord,
  DesignerTarget,
  EnvName,
  NavSection,
  PackageRecord,
  PlanRecord,
  PolicyRecord,
  PolicyScopeType,
  PolicyTemplateRecord,
  PreviewResult,
  RouteRecord,
  SnapshotRecord,
  SubscriptionRecord,
  TeamRecord,
} from "./types";

function encodeTarget(target: DesignerTarget): string {
  if (target.kind === "GLOBAL") return "GLOBAL";
  if (target.kind === "API") return `API:${target.apiId}`;
  return `ROUTE:${target.routeId}`;
}

function decodeTarget(value: string): DesignerTarget {
  if (value === "GLOBAL") return { kind: "GLOBAL" };
  if (value.startsWith("API:")) return { kind: "API", apiId: value.slice(4) };
  if (value.startsWith("ROUTE:")) return { kind: "ROUTE", routeId: value.slice(6) };
  return { kind: "GLOBAL" };
}

export default function GatewayConsole() {
  const [env, setEnv] = useState<EnvName>("DEV");
  const [nav, setNav] = useState<NavSection>("policies");
  const [activeActor, setActiveActor] = useState<string>("admin");
  const [banner, setBanner] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const [apis, setApis] = useState<ApiRecord[]>([]);
  const [routes, setRoutes] = useState<RouteRecord[]>([]);
  const [policies, setPolicies] = useState<PolicyRecord[]>([]);
  const [templates, setTemplates] = useState<PolicyTemplateRecord[]>([]);
  const [apps, setApps] = useState<ApplicationRecord[]>([]);
  const [aliases, setAliases] = useState<AliasRecord[]>([]);
  const [packages, setPackages] = useState<PackageRecord[]>([]);
  const [plans, setPlans] = useState<PlanRecord[]>([]);
  const [subscriptions, setSubscriptions] = useState<SubscriptionRecord[]>([]);
  const [teams, setTeams] = useState<TeamRecord[]>([]);
  const [analytics, setAnalytics] = useState<AnalyticsSummaryState | null>(null);
  const [snapshots, setSnapshots] = useState<SnapshotRecord[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLogRecord[]>([]);

  const [selectedApiId, setSelectedApiId] = useState<string>("");
  const [designerTarget, setDesignerTarget] = useState<DesignerTarget>({ kind: "GLOBAL" });
  const [preview, setPreview] = useState<PreviewResult | null>(null);

  const refreshPreview = useCallback(
    async (targetEnv: EnvName = env, actor: string = activeActor) => {
      try {
        const res = await fetch("/api/v1/compiler/preview", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-actor-id": actor || "admin",
          },
          body: JSON.stringify({ env: targetEnv }),
        });
        const json = (await res.json()) as {
          valid?: boolean;
          snapshot?: PreviewResult["snapshot"];
          errors?: string[];
        };
        setPreview({
          valid: Boolean(json.valid),
          snapshot: json.snapshot,
          errors: Array.isArray(json.errors) ? json.errors : [],
        });
      } catch {
        // Ignore transient preview errors during background refresh
      }
    },
    [activeActor, env]
  );

  const loadAll = useCallback(async () => {
    const actorHeaders = { "x-actor-id": activeActor || "admin" };
    try {
      const [
        apiRes,
        rtRes,
        polRes,
        tplRes,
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
        fetch("/api/v1/apis", { headers: actorHeaders }),
        fetch("/api/v1/routes", { headers: actorHeaders }),
        fetch("/api/v1/policies", { headers: actorHeaders }),
        fetch("/api/v1/policy-templates", { headers: actorHeaders }),
        fetch("/api/v1/applications", { headers: actorHeaders }),
        fetch("/api/v1/aliases", { headers: actorHeaders }),
        fetch("/api/v1/packages", { headers: actorHeaders }),
        fetch("/api/v1/plans", { headers: actorHeaders }),
        fetch("/api/v1/subscriptions", { headers: actorHeaders }),
        fetch("/api/v1/teams", { headers: actorHeaders }),
        fetch("/api/v1/analytics/summary", { headers: actorHeaders }),
        fetch("/api/v1/snapshots", { headers: actorHeaders }),
        fetch("/api/v1/audit-logs", { headers: actorHeaders }),
      ]);

      const [
        apiJ,
        rtJ,
        polJ,
        tplJ,
        appJ,
        alJ,
        pkgJ,
        plnJ,
        subJ,
        tmJ,
        anJ,
        snapJ,
        audJ,
      ] = await Promise.all([
        apiRes.json(),
        rtRes.json(),
        polRes.json(),
        tplRes.json(),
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
      const loadedRoutes = (rtJ.data ?? []) as RouteRecord[];
      setApis(loadedApis);
      setRoutes(loadedRoutes);
      setPolicies((polJ.data ?? []) as PolicyRecord[]);
      setTemplates((tplJ.data ?? []) as PolicyTemplateRecord[]);
      setApps((appJ.data ?? []) as ApplicationRecord[]);
      setAliases((alJ.data ?? []) as AliasRecord[]);
      setPackages((pkgJ.data ?? []) as PackageRecord[]);
      setPlans((plnJ.data ?? []) as PlanRecord[]);
      setSubscriptions((subJ.data ?? []) as SubscriptionRecord[]);
      setTeams((tmJ.data ?? []) as TeamRecord[]);
      setAnalytics((anJ.data ?? null) as AnalyticsSummaryState | null);
      setSnapshots((snapJ.data ?? []) as SnapshotRecord[]);
      setAuditLogs((audJ.data ?? []) as AuditLogRecord[]);

      if (loadedApis.length > 0 && !selectedApiId) {
        setSelectedApiId(loadedApis[0].id);
      }

      setDesignerTarget((prev) => {
        if (prev.kind === "ROUTE" && loadedRoutes.some((r) => r.id === prev.routeId)) {
          return prev;
        }
        if (prev.kind === "API" && loadedApis.some((a) => a.id === prev.apiId)) {
          return prev;
        }
        if (prev.kind === "GLOBAL" && loadedRoutes.length > 0) {
          return { kind: "ROUTE", routeId: loadedRoutes[0].id };
        }
        if (loadedRoutes.length > 0) return { kind: "ROUTE", routeId: loadedRoutes[0].id };
        if (loadedApis.length > 0) return { kind: "API", apiId: loadedApis[0].id };
        return { kind: "GLOBAL" };
      });

      await refreshPreview(env, activeActor);
    } catch (err) {
      setBanner({
        kind: "error",
        text: `Failed to load control plane data: ${err instanceof Error ? err.message : String(err)}`,
      });
    }
  }, [activeActor, env, refreshPreview, selectedApiId]);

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
          "x-actor-id": activeActor || "admin",
          ...(init?.headers ?? {}),
        },
      });
      const json = (await res.json()) as Record<string, unknown>;
      if (!res.ok) {
        const msg =
          typeof json.error === "string"
            ? json.error
            : Array.isArray(json.errors)
              ? json.errors.join("; ")
              : `HTTP ${res.status}`;
        throw new Error(msg);
      }
      return json;
    } finally {
      setBusy(false);
    }
  }

  async function handlePublishSnapshot() {
    try {
      const res = await apiCall("/api/v1/snapshots/publish", {
        method: "POST",
        body: JSON.stringify({ env, publishedBy: activeActor || "admin-ui" }),
      });
      const snap = res.snapshot as { version?: number; checksum?: string } | undefined;
      setBanner({
        kind: "success",
        text: `Published v${snap?.version ?? "?"} (${snap?.checksum?.slice(0, 16) ?? ""}...) to Data Plane via Redis Pub/Sub.`,
      });
      await loadAll();
    } catch (err) {
      setBanner({ kind: "error", text: err instanceof Error ? err.message : String(err) });
    }
  }

  async function handleSavePolicy(params: {
    existingId?: string;
    scopeType: PolicyScopeType;
    scopeId: string | null;
    stage: number;
    policyType: string;
    configJson: Record<string, unknown>;
    enabled: boolean;
    priority: number;
  }) {
    try {
      if (params.existingId) {
        await apiCall(`/api/v1/policies/${params.existingId}`, {
          method: "PATCH",
          body: JSON.stringify({
            scopeType: params.scopeType,
            scopeId: params.scopeType === "GLOBAL" ? null : params.scopeId,
            configJson: params.configJson,
            enabled: params.enabled,
            priority: params.priority,
          }),
        });
        setBanner({ kind: "success", text: `Stage ${params.stage} policy updated.` });
      } else {
        await apiCall("/api/v1/policies", {
          method: "POST",
          body: JSON.stringify({
            scopeType: params.scopeType,
            scopeId: params.scopeType === "GLOBAL" ? null : params.scopeId,
            stage: params.stage,
            policyType: params.policyType,
            configJson: params.configJson,
            enabled: params.enabled,
            priority: params.priority,
          }),
        });
        setBanner({ kind: "success", text: `Stage ${params.stage} policy saved.` });
      }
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
      setBanner({ kind: "success", text: "Policy override deleted." });
      await loadAll();
    } catch (err) {
      setBanner({ kind: "error", text: err instanceof Error ? err.message : String(err) });
    }
  }

  const latestVersion = snapshots[0]?.version ?? 0;
  const draftVersion = latestVersion + 1;

  const activeRoute = useMemo(
    () =>
      designerTarget.kind === "ROUTE"
        ? routes.find((r) => r.id === designerTarget.routeId) ?? null
        : null,
    [designerTarget, routes]
  );

  const sectionLabelMap: Record<NavSection, string> = {
    apis: "APIs",
    policies: "Policies",
    templates: "Templates",
    aliases: "Aliases",
    consumers: "Consumers",
    analytics: "Analytics",
    settings: "User Settings",
  };

  return (
    <div className="gw-app">
      {/* Left Navigation Sidebar */}
      <aside className="gw-sidebar">
        <div className="gw-sidebar-top">
          <div className="gw-org-row">
            <span className="gw-logo-mark" aria-hidden="true">
              <BrandLogoIcon />
            </span>
            <div className="gw-org-select-wrap">
              <select
                aria-label="Organization and Environment"
                className="gw-org-select"
                value={env}
                onChange={(e) => {
                  const nextEnv = e.target.value as EnvName;
                  setEnv(nextEnv);
                  void refreshPreview(nextEnv, activeActor);
                }}
              >
                <option value="DEV">Org. · DEV</option>
                <option value="STAGING">Org. · STAGING</option>
                <option value="PROD">Org. · PROD</option>
              </select>
              <span className="gw-org-chevron">
                <ChevronDownIcon size={13} />
              </span>
            </div>
          </div>

          <nav className="gw-nav" aria-label="Primary Navigation">
            <button
              type="button"
              className={`gw-nav-item ${nav === "apis" ? "active" : ""}`}
              onClick={() => setNav("apis")}
            >
              <NavApisIcon />
              <span>APIs</span>
            </button>
            <button
              type="button"
              className={`gw-nav-item ${nav === "policies" ? "active" : ""}`}
              onClick={() => setNav("policies")}
            >
              <NavPoliciesIcon />
              <span>Policies</span>
            </button>
            <button
              type="button"
              className={`gw-nav-item ${nav === "templates" ? "active" : ""}`}
              onClick={() => setNav("templates")}
            >
              <NavTemplatesIcon />
              <span>Templates</span>
            </button>
            <button
              type="button"
              className={`gw-nav-item ${nav === "aliases" ? "active" : ""}`}
              onClick={() => setNav("aliases")}
            >
              <NavAliasesIcon />
              <span>Aliases</span>
            </button>
            <button
              type="button"
              className={`gw-nav-item ${nav === "consumers" ? "active" : ""}`}
              onClick={() => setNav("consumers")}
            >
              <NavConsumersIcon />
              <span>Consumers</span>
            </button>
            <button
              type="button"
              className={`gw-nav-item ${nav === "analytics" ? "active" : ""}`}
              onClick={() => setNav("analytics")}
            >
              <NavAnalyticsIcon />
              <span>Analytics</span>
            </button>
          </nav>
        </div>

        <div className="gw-sidebar-bottom">
          <button
            type="button"
            className={`gw-nav-item ${nav === "settings" ? "active" : ""}`}
            onClick={() => setNav("settings")}
          >
            <NavSettingsIcon />
            <span>User Settings</span>
          </button>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="gw-workspace">
        {/* Top Bar */}
        <header className="gw-topbar">
          <div className="gw-breadcrumb">
            {nav === "policies" ? (
              <>
                <span className="gw-breadcrumb-root">Policies</span>
                <span className="gw-breadcrumb-sep">/</span>
                <div className="gw-target-picker">
                  <div style={{ position: "relative", display: "inline-flex", alignItems: "center" }}>
                    <select
                      aria-label="Target Route or Scope"
                      className="gw-target-select"
                      value={encodeTarget(designerTarget)}
                      onChange={(e) => setDesignerTarget(decodeTarget(e.target.value))}
                    >
                      <option value="GLOBAL">Global Gateway Defaults</option>
                      {apis.map((api) => (
                        <option key={`api-${api.id}`} value={`API:${api.id}`}>
                          API · {api.name} ({api.basePath})
                        </option>
                      ))}
                      {routes.map((route) => (
                        <option key={`rt-${route.id}`} value={`ROUTE:${route.id}`}>
                          {route.method} {route.pathPattern}
                        </option>
                      ))}
                    </select>
                    <span className="gw-org-chevron" style={{ right: "4px" }}>
                      <ChevronDownIcon size={13} />
                    </span>
                  </div>

                  {activeRoute ? (
                    <span className={`gw-method-badge ${activeRoute.method}`}>
                      {activeRoute.method}
                    </span>
                  ) : designerTarget.kind === "API" ? (
                    <span className="gw-badge scope-api">API</span>
                  ) : (
                    <span className="gw-badge scope-global">GLOBAL</span>
                  )}
                </div>
              </>
            ) : (
              <>
                <span className="gw-breadcrumb-root">Gateway</span>
                <span className="gw-breadcrumb-sep">/</span>
                <strong style={{ fontSize: "14px" }}>{sectionLabelMap[nav]}</strong>
                <span className="gw-badge">{env}</span>
              </>
            )}
          </div>

          <div className="gw-topbar-right">
            <span className="gw-draft-pill">
              <span
                className={
                  preview && !preview.valid ? "gw-dot-amber" : "gw-dot-green"
                }
              />
              <span>v{draftVersion} Draft</span>
            </span>
            <button
              type="button"
              className="gw-btn"
              disabled={busy}
              onClick={() => {
                setBanner(null);
                void loadAll();
              }}
            >
              Cancel
            </button>
            <button
              type="button"
              className="gw-btn primary"
              disabled={busy}
              onClick={() => void handlePublishSnapshot()}
            >
              Publish v{draftVersion}
            </button>
          </div>
        </header>

        {banner && (
          <div className={`gw-alert-bar ${banner.kind}`}>
            <span>{banner.text}</span>
            <button
              type="button"
              className="gw-icon-btn"
              onClick={() => setBanner(null)}
              aria-label="Dismiss notification"
            >
              ×
            </button>
          </div>
        )}

        {nav === "policies" && (
          <PolicyDesigner
            env={env}
            apis={apis}
            routes={routes}
            policies={policies}
            apps={apps}
            target={designerTarget}
            preview={preview}
            latestSnapshot={
              snapshots.length > 0
                ? [...snapshots].sort((a, b) => b.version - a.version)[0]
                : null
            }
            busy={busy}
            onSavePolicy={handleSavePolicy}
            onTogglePolicy={handleTogglePolicy}
            onDeletePolicy={handleDeletePolicy}
            onRefreshPreview={() => refreshPreview(env, activeActor)}
          />
        )}

        {nav === "apis" && (
          <ApisView
            apis={apis}
            routes={routes}
            selectedApiId={selectedApiId}
            busy={busy}
            onSelectApi={setSelectedApiId}
            onCreateApi={async ({ name, slug, basePath }) => {
              try {
                await apiCall("/api/v1/apis", {
                  method: "POST",
                  body: JSON.stringify({ name, slug, basePath, status: "ACTIVE" }),
                });
                setBanner({ kind: "success", text: `API "${name}" created.` });
                await loadAll();
              } catch (err) {
                setBanner({ kind: "error", text: err instanceof Error ? err.message : String(err) });
              }
            }}
            onDeleteApi={async (apiId) => {
              try {
                await apiCall(`/api/v1/apis/${apiId}`, { method: "DELETE" });
                setBanner({ kind: "success", text: "API deleted." });
                await loadAll();
              } catch (err) {
                setBanner({ kind: "error", text: err instanceof Error ? err.message : String(err) });
              }
            }}
            onImportOpenApi={async ({ specText, upstreamUrl }) => {
              try {
                const parsedSpec = JSON.parse(specText) as Record<string, unknown>;
                const res = await apiCall("/api/v1/openapi/import", {
                  method: "POST",
                  body: JSON.stringify({
                    spec: parsedSpec,
                    upstreamUrl: upstreamUrl || undefined,
                    status: "ACTIVE",
                    createRoutingPolicy: true,
                  }),
                });
                const imported = res.data as { api?: ApiRecord; routes?: RouteRecord[] };
                setBanner({
                  kind: "success",
                  text: `Imported OpenAPI "${imported.api?.name ?? "API"}" (${imported.routes?.length ?? 0} routes).`,
                });
                await loadAll();
              } catch (err) {
                setBanner({ kind: "error", text: err instanceof Error ? err.message : String(err) });
              }
            }}
            onCreateRoute={async ({ apiId, method, pathPattern }) => {
              try {
                await apiCall("/api/v1/routes", {
                  method: "POST",
                  body: JSON.stringify({ apiId, method, pathPattern, mockEnabled: false }),
                });
                setBanner({ kind: "success", text: `Route ${method} ${pathPattern} added.` });
                await loadAll();
              } catch (err) {
                setBanner({ kind: "error", text: err instanceof Error ? err.message : String(err) });
              }
            }}
            onToggleRouteMock={async (route) => {
              try {
                await apiCall(`/api/v1/routes/${route.id}`, {
                  method: "PATCH",
                  body: JSON.stringify({
                    mockEnabled: !route.mockEnabled,
                    mockResponseJson: route.mockResponseJson ?? {
                      status_code: 200,
                      body: { ok: true, mocked: true },
                    },
                  }),
                });
                await loadAll();
              } catch (err) {
                setBanner({ kind: "error", text: err instanceof Error ? err.message : String(err) });
              }
            }}
            onDeleteRoute={async (routeId) => {
              try {
                await apiCall(`/api/v1/routes/${routeId}`, { method: "DELETE" });
                setBanner({ kind: "success", text: "Route deleted." });
                await loadAll();
              } catch (err) {
                setBanner({ kind: "error", text: err instanceof Error ? err.message : String(err) });
              }
            }}
            onOpenPolicyDesigner={(target) => {
              setDesignerTarget(target);
              setNav("policies");
            }}
          />
        )}

        {nav === "templates" && (
          <TemplatesView
            templates={templates}
            apis={apis}
            busy={busy}
            onCreateTemplate={async ({ name, description, policiesText }) => {
              try {
                const policiesJson = JSON.parse(policiesText) as unknown[];
                await apiCall("/api/v1/policy-templates", {
                  method: "POST",
                  body: JSON.stringify({ name, description, policiesJson }),
                });
                setBanner({ kind: "success", text: `Template "${name}" saved.` });
                await loadAll();
              } catch (err) {
                setBanner({ kind: "error", text: err instanceof Error ? err.message : String(err) });
              }
            }}
            onDeleteTemplate={async (id) => {
              try {
                await apiCall(`/api/v1/policy-templates/${id}`, { method: "DELETE" });
                setBanner({ kind: "success", text: "Template deleted." });
                await loadAll();
              } catch (err) {
                setBanner({ kind: "error", text: err instanceof Error ? err.message : String(err) });
              }
            }}
            onApplyTemplate={async (tpl, apiId) => {
              try {
                for (const p of tpl.policiesJson) {
                  await apiCall("/api/v1/policies", {
                    method: "POST",
                    body: JSON.stringify({
                      scopeType: "API",
                      scopeId: apiId,
                      stage: p.stage,
                      policyType: p.policy_type,
                      configJson: p.config_json,
                      enabled: p.enabled ?? true,
                      priority: 0,
                    }),
                  });
                }
                setBanner({
                  kind: "success",
                  text: `Applied template "${tpl.name}" (${tpl.policiesJson.length} stages) to API.`,
                });
                await loadAll();
              } catch (err) {
                setBanner({ kind: "error", text: err instanceof Error ? err.message : String(err) });
              }
            }}
          />
        )}

        {nav === "aliases" && (
          <AliasesView
            env={env}
            aliases={aliases}
            busy={busy}
            onCreateAlias={async ({ name, value, isSecret }) => {
              try {
                await apiCall("/api/v1/aliases", {
                  method: "POST",
                  body: JSON.stringify({ env, name, value, isSecret }),
                });
                setBanner({ kind: "success", text: `Alias ${name} (${env}) saved.` });
                await loadAll();
              } catch (err) {
                setBanner({ kind: "error", text: err instanceof Error ? err.message : String(err) });
              }
            }}
            onDeleteAlias={async (id) => {
              try {
                await apiCall(`/api/v1/aliases/${id}`, { method: "DELETE" });
                setBanner({ kind: "success", text: "Alias deleted." });
                await loadAll();
              } catch (err) {
                setBanner({ kind: "error", text: err instanceof Error ? err.message : String(err) });
              }
            }}
          />
        )}

        {nav === "consumers" && (
          <ConsumersView
            apis={apis}
            apps={apps}
            packages={packages}
            plans={plans}
            subscriptions={subscriptions}
            busy={busy}
            onCreateApp={async ({ name, apiKey }) => {
              try {
                const res = await apiCall("/api/v1/applications", {
                  method: "POST",
                  body: JSON.stringify({ name, apiKey, status: "ACTIVE" }),
                });
                const data = res.data as { apiKey?: string };
                setBanner({
                  kind: "success",
                  text: `Application created. API Key: ${data.apiKey ?? "(hashed)"}`,
                });
                await loadAll();
              } catch (err) {
                setBanner({ kind: "error", text: err instanceof Error ? err.message : String(err) });
              }
            }}
            onCreatePackage={async ({ name, apiIds }) => {
              try {
                await apiCall("/api/v1/packages", {
                  method: "POST",
                  body: JSON.stringify({ name, apiIds }),
                });
                setBanner({ kind: "success", text: `Package "${name}" created.` });
                await loadAll();
              } catch (err) {
                setBanner({ kind: "error", text: err instanceof Error ? err.message : String(err) });
              }
            }}
            onCreatePlan={async ({ packageId, name, rateLimitRpm, monthlyQuota }) => {
              try {
                await apiCall("/api/v1/plans", {
                  method: "POST",
                  body: JSON.stringify({ packageId, name, rateLimitRpm, monthlyQuota }),
                });
                setBanner({ kind: "success", text: `Plan "${name}" created.` });
                await loadAll();
              } catch (err) {
                setBanner({ kind: "error", text: err instanceof Error ? err.message : String(err) });
              }
            }}
            onCreateSubscription={async ({ applicationId, planId }) => {
              try {
                await apiCall("/api/v1/subscriptions", {
                  method: "POST",
                  body: JSON.stringify({ applicationId, planId, status: "ACTIVE" }),
                });
                setBanner({
                  kind: "success",
                  text: `Subscription activated. Click Publish v${draftVersion} to sync quotas to Data Plane.`,
                });
                await loadAll();
              } catch (err) {
                setBanner({ kind: "error", text: err instanceof Error ? err.message : String(err) });
              }
            }}
          />
        )}

        {nav === "analytics" && (
          <AnalyticsView
            analytics={analytics}
            busy={busy}
            onRefresh={loadAll}
          />
        )}

        {nav === "settings" && (
          <UserSettingsView
            activeActor={activeActor}
            onChangeActor={setActiveActor}
            teams={teams}
            snapshots={snapshots}
            auditLogs={auditLogs}
            busy={busy}
            onCreateTeam={async ({ name, privileges, members }) => {
              try {
                await apiCall("/api/v1/teams", {
                  method: "POST",
                  body: JSON.stringify({ name, privileges, members }),
                });
                setBanner({ kind: "success", text: `Team "${name}" saved.` });
                await loadAll();
              } catch (err) {
                setBanner({ kind: "error", text: err instanceof Error ? err.message : String(err) });
              }
            }}
          />
        )}
      </div>
    </div>
  );
}
