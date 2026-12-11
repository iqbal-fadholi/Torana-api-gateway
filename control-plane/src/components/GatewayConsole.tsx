"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { HelpCircle, KeyRound, LogOut, User, Users } from "lucide-react";
import {
  computeOnboardingChecklist,
  type OnboardingStepStatus,
  type RecipePlaybook,
} from "@/lib/onboarding-and-recipes";
import AliasesView from "./AliasesView";
import AnalyticsView from "./AnalyticsView";
import ApisView from "./ApisView";
import ConsumersView from "./ConsumersView";
import DashboardView from "./DashboardView";
import OnboardingChecklist from "./OnboardingChecklist";
import PlaybooksView from "./PlaybooksView";
import type { ConfigSnapshot } from "@/compiler/types";
import { buildPublishReviewSummary } from "@/lib/publish-review";
import PolicyDesigner from "./PolicyDesigner";
import PublishReviewModal from "./PublishReviewModal";
import QuickGlossaryModal from "./QuickGlossaryModal";
import TemplatesView from "./TemplatesView";
import TryItPlayground from "./TryItPlayground";
import UserSettingsView, { type SettingsSubTab } from "./UserSettingsView";
import {
  BrandLogoIcon,
  ChevronDownIcon,
  NavAliasesIcon,
  NavAnalyticsIcon,
  NavApisIcon,
  NavConsumersIcon,
  NavDashboardIcon,
  NavPlaybooksIcon,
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
  ManagedUserRecord,
  NavSection,
  PackageRecord,
  PlanRecord,
  PolicyRecord,
  PolicyScopeType,
  PolicyTemplateRecord,
  PreviewResult,
  RouteRecord,
  SessionInfoState,
  SnapshotRecord,
  SubscriptionRecord,
  SystemHealthState,
  TeamRecord,
  UserProfileRecord,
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

interface GatewayConsoleProps {
  initialActor?: string;
  initialUser?: UserProfileRecord | null;
  initialPrivileges?: string[];
}

function getUserInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "U";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

function navigateBrowser(url: string, replace = false): void {
  if (typeof window === "undefined") return;
  if (replace) {
    window.location.replace(url);
  } else {
    window.location.assign(url);
  }
}

export default function GatewayConsole({
  initialActor = "admin",
  initialUser = null,
  initialPrivileges = [],
}: GatewayConsoleProps) {
  const [env, setEnv] = useState<EnvName>("DEV");
  const [nav, setNav] = useState<NavSection>("dashboard");
  const [settingsSubTab, setSettingsSubTab] = useState<SettingsSubTab>("account");
  const [activeActor, setActiveActor] = useState<string>(initialActor);
  const [currentUser, setCurrentUser] = useState<UserProfileRecord | null>(initialUser);
  const [currentPrivileges, setCurrentPrivileges] = useState<string[]>(initialPrivileges);
  const [managedUsers, setManagedUsers] = useState<ManagedUserRecord[]>([]);
  const [profileMenuOpen, setProfileMenuOpen] = useState<boolean>(false);
  const profileMenuRef = useRef<HTMLDivElement | null>(null);
  const [autoRefresh, setAutoRefresh] = useState<boolean>(true);
  const [systemHealth, setSystemHealth] = useState<SystemHealthState | null>(null);
  const [guidedMode, setGuidedMode] = useState<boolean>(true);
  const [onboardingDismissed, setOnboardingDismissed] = useState<boolean>(false);
  const [playgroundTested, setPlaygroundTested] = useState<boolean>(false);
  const [glossaryOpen, setGlossaryOpen] = useState<boolean>(false);
  const [banner, setBanner] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const [bannerPaused, setBannerPaused] = useState(false);
  const [busy, setBusy] = useState(false);
  const [promoteOpen, setPromoteOpen] = useState(false);
  const [publishReviewOpen, setPublishReviewOpen] = useState(false);
  const [playgroundOpen, setPlaygroundOpen] = useState(false);
  const [playgroundRoute, setPlaygroundRoute] = useState<RouteRecord | null>(null);
  const [promoteSourceEnv, setPromoteSourceEnv] = useState<EnvName>("DEV");
  const [promoteTargetEnv, setPromoteTargetEnv] = useState<EnvName>("STAGING");
  const [promotePreflight, setPromotePreflight] = useState<{
    ready: boolean;
    sourceEnv: EnvName;
    targetEnv: EnvName;
    requiredAliases: string[];
    presentAliases: string[];
    missingAliases: Array<{ name: string; existsInSource: boolean }>;
    compilerErrors: string[];
  } | null>(null);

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
  const [analyticsFilters, setAnalyticsFilters] = useState<{ apiId: string; consumerId: string }>({
    apiId: "",
    consumerId: "",
  });
  const [sessionInfo, setSessionInfo] = useState<SessionInfoState | null>(null);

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
    const analyticsQp = new URLSearchParams();
    if (analyticsFilters.apiId) analyticsQp.set("apiId", analyticsFilters.apiId);
    if (analyticsFilters.consumerId) analyticsQp.set("consumerId", analyticsFilters.consumerId);
    const analyticsUrl = analyticsQp.toString()
      ? `/api/v1/analytics/summary?${analyticsQp.toString()}`
      : "/api/v1/analytics/summary";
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
        sessRes,
        sysRes,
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
        fetch(analyticsUrl, { headers: actorHeaders }),
        fetch("/api/v1/snapshots", { headers: actorHeaders }),
        fetch("/api/v1/audit-logs", { headers: actorHeaders }),
        fetch("/api/v1/auth/session", { headers: actorHeaders }),
        fetch("/api/v1/system/dashboard", { headers: actorHeaders }),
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
        sessJ,
        sysJ,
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
        sessRes.json(),
        sysRes.json(),
      ]);

      const sessData = sessJ as SessionInfoState;
      if (!sessData.authenticated) {
        navigateBrowser(
          sessData.mode === "disabled"
            ? "/login?reason=disabled"
            : "/login?reason=expired",
          true
        );
        return;
      }
      if (sessData.mustChangePassword) {
        navigateBrowser("/change-password", true);
        return;
      }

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
      setSessionInfo(sessData);
      if (sessData.user !== undefined) {
        setCurrentUser(sessData.user ?? null);
      }
      const nextPrivs = Array.isArray(sessData.privileges) ? sessData.privileges : [];
      setCurrentPrivileges(nextPrivs);
      if (nextPrivs.includes("MANAGE_SECURITY")) {
        try {
          const usersRes = await fetch("/api/v1/users", { headers: actorHeaders });
          if (usersRes.ok) {
            const usersJson = (await usersRes.json()) as { data?: ManagedUserRecord[] };
            setManagedUsers(usersJson.data ?? []);
          }
        } catch {
          // Ignore non-fatal users fetch error
        }
      } else {
        setManagedUsers([]);
      }
      setSystemHealth((sysJ.data ?? null) as SystemHealthState | null);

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
  }, [activeActor, analyticsFilters, env, refreshPreview, selectedApiId]);

  useEffect(() => {
    if (!banner) {
      setBannerPaused(false);
      return;
    }
    if (bannerPaused) return;
    const timeoutMs = banner.kind === "error" ? 8000 : 5000;
    const timer = window.setTimeout(() => {
      setBanner(null);
    }, timeoutMs);
    return () => window.clearTimeout(timer);
  }, [banner, bannerPaused]);

  useEffect(() => {
    try {
      const saved = window.localStorage.getItem("gw_guided_mode");
      if (saved === "false" || saved === "0" || saved === "OFF") {
        setGuidedMode(false);
      } else if (saved === "true" || saved === "1" || saved === "ON") {
        setGuidedMode(true);
      }
      if (window.localStorage.getItem("gw_onboarding_dismissed") === "true") {
        setOnboardingDismissed(true);
      }
    } catch {
      // Ignore storage access errors in restricted environments
    }
  }, []);

  useEffect(() => {
    function handleGlobalKeyDown(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setGlossaryOpen((v) => !v);
      } else if (e.key === "Escape") {
        setProfileMenuOpen(false);
      }
    }
    function handleOutsideClick(e: MouseEvent) {
      if (
        profileMenuRef.current &&
        e.target instanceof Node &&
        !profileMenuRef.current.contains(e.target)
      ) {
        setProfileMenuOpen(false);
      }
    }
    window.addEventListener("keydown", handleGlobalKeyDown);
    window.addEventListener("mousedown", handleOutsideClick);
    return () => {
      window.removeEventListener("keydown", handleGlobalKeyDown);
      window.removeEventListener("mousedown", handleOutsideClick);
    };
  }, []);

  function toggleGuidedMode() {
    setGuidedMode((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem("gw_guided_mode", next ? "true" : "false");
      } catch {
        // Ignore storage errors
      }
      return next;
    });
  }

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const refreshSystemHealth = useCallback(async () => {
    try {
      const res = await fetch("/api/v1/system/dashboard", {
        headers: { "x-actor-id": activeActor || "admin" },
      });
      if (!res.ok) return;
      const json = (await res.json()) as { data?: SystemHealthState };
      if (json.data) {
        setSystemHealth(json.data);
      }
    } catch {
      // Ignore transient poll errors
    }
  }, [activeActor]);

  useEffect(() => {
    if (nav !== "dashboard" || !autoRefresh) return;
    const timer = setInterval(() => {
      void refreshSystemHealth();
    }, 5000);
    return () => clearInterval(timer);
  }, [autoRefresh, nav, refreshSystemHealth]);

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
      if (res.status === 401 && !url.includes("/api/v1/auth/")) {
        navigateBrowser("/login?reason=expired", true);
        throw new Error("Session expired. Redirecting to sign in...");
      }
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

  async function runPromotePreflight(sourceEnv: EnvName, targetEnv: EnvName) {
    try {
      const res = await apiCall("/api/v1/snapshots/promote", {
        method: "POST",
        body: JSON.stringify({ sourceEnv, targetEnv, action: "preflight" }),
      });
      setPromotePreflight(res.preflight as typeof promotePreflight);
    } catch (err) {
      setBanner({ kind: "error", text: err instanceof Error ? err.message : String(err) });
    }
  }

  async function handleExecutePromote() {
    try {
      const res = await apiCall("/api/v1/snapshots/promote", {
        method: "POST",
        body: JSON.stringify({
          sourceEnv: promoteSourceEnv,
          targetEnv: promoteTargetEnv,
          action: "promote",
          publishedBy: activeActor || "admin-ui",
        }),
      });
      const snap = res.snapshot as { version?: number } | undefined;
      setPromoteOpen(false);
      setEnv(promoteTargetEnv);
      setBanner({
        kind: "success",
        text: `Promoted ${promoteSourceEnv} -> ${promoteTargetEnv} as v${snap?.version ?? "?"} to Data Plane.`,
      });
      await loadAll();
    } catch (err) {
      setBanner({ kind: "error", text: err instanceof Error ? err.message : String(err) });
    }
  }

  async function handlePublishSnapshot(opts?: { releaseNote?: string }) {
    try {
      const res = await apiCall("/api/v1/snapshots/publish", {
        method: "POST",
        body: JSON.stringify({
          env,
          publishedBy: activeActor || "admin-ui",
          ...(opts?.releaseNote ? { releaseNote: opts.releaseNote } : {}),
        }),
      });
      const snap = res.snapshot as { version?: number; checksum?: string } | undefined;
      setPublishReviewOpen(false);
      setBanner({
        kind: "success",
        text: `Published v${snap?.version ?? "?"} (${snap?.checksum?.slice(0, 16) ?? ""}...) to Data Plane via Redis Pub/Sub.`,
      });
      await loadAll();
    } catch (err) {
      setBanner({ kind: "error", text: err instanceof Error ? err.message : String(err) });
    }
  }

  function handleOpenPublishReview() {
    setBanner(null);
    setPublishReviewOpen(true);
    void refreshPreview(env, activeActor);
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

  const latestSnapshot = useMemo(
    () =>
      snapshots.length > 0
        ? [...snapshots].sort((a, b) => b.version - a.version)[0]
        : null,
    [snapshots]
  );
  const latestVersion = latestSnapshot?.version ?? 0;
  const draftVersion = latestVersion + 1;

  const publishReview = useMemo(
    () =>
      buildPublishReviewSummary({
        publishedSnapshot:
          (latestSnapshot?.payloadJson as unknown as ConfigSnapshot | undefined) ?? null,
        draftSnapshot: preview?.snapshot ?? null,
        apis,
        apps,
      }),
    [apis, apps, latestSnapshot, preview]
  );

  const activeRoute = useMemo(
    () =>
      designerTarget.kind === "ROUTE"
        ? routes.find((r) => r.id === designerTarget.routeId) ?? null
        : null,
    [designerTarget, routes]
  );

  const onboardingSummary = useMemo(
    () =>
      computeOnboardingChecklist({
        apis,
        policies,
        snapshots,
        analytics,
        playgroundTested,
      }),
    [analytics, apis, playgroundTested, policies, snapshots]
  );

  function handleDismissOnboarding() {
    setOnboardingDismissed(true);
    try {
      window.localStorage.setItem("gw_onboarding_dismissed", "true");
    } catch {
      // Ignore storage errors
    }
  }

  function handleOnboardingAction(stepId: OnboardingStepStatus["id"]) {
    if (stepId === "register_api") {
      setNav("apis");
    } else if (stepId === "apply_preset") {
      setNav("policies");
    } else if (stepId === "publish_snapshot") {
      handleOpenPublishReview();
    } else if (stepId === "test_playground") {
      setPlaygroundRoute(routes[0] ?? null);
      setPlaygroundOpen(true);
      setPlaygroundTested(true);
    }
  }

  async function handleApplyRecipe({
    recipe,
    apiId,
  }: {
    recipe: RecipePlaybook;
    apiId: string;
  }) {
    try {
      for (const spec of recipe.policies) {
        const existing = policies.find(
          (p) =>
            p.scopeType === "API" &&
            p.scopeId === apiId &&
            p.stage === spec.stage
        );
        if (existing) {
          await apiCall(`/api/v1/policies/${existing.id}`, {
            method: "PATCH",
            body: JSON.stringify({
              configJson: spec.configJson,
              enabled: true,
            }),
          });
        } else {
          await apiCall("/api/v1/policies", {
            method: "POST",
            body: JSON.stringify({
              scopeType: "API",
              scopeId: apiId,
              stage: spec.stage,
              policyType: spec.policyType,
              configJson: spec.configJson,
              enabled: true,
              priority: 0,
            }),
          });
        }
      }
      if (recipe.enableMockOnFirstRoute) {
        const targetRoute = routes.find((r) => r.apiId === apiId);
        if (targetRoute && !targetRoute.mockEnabled) {
          await apiCall(`/api/v1/routes/${targetRoute.id}`, {
            method: "PATCH",
            body: JSON.stringify({
              mockEnabled: true,
              mockResponseJson: targetRoute.mockResponseJson ?? {
                status_code: 200,
                body: { ok: true, sandbox: recipe.id },
              },
            }),
          });
        }
      }
      setBanner({
        kind: "success",
        text: `Applied recipe "${recipe.title}" (${recipe.policies.length} stages) to API.`,
      });
      setDesignerTarget({ kind: "API", apiId });
      setNav("policies");
      await loadAll();
    } catch (err) {
      setBanner({ kind: "error", text: err instanceof Error ? err.message : String(err) });
    }
  }

  const sectionLabelMap: Record<NavSection, string> = {
    dashboard: "Dashboard",
    apis: "APIs",
    policies: "Policies",
    playbooks: "Playbooks & Recipes",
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
              className={`gw-nav-item ${nav === "dashboard" ? "active" : ""}`}
              onClick={() => setNav("dashboard")}
            >
              <NavDashboardIcon />
              <span>Dashboard</span>
            </button>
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
              className={`gw-nav-item ${nav === "playbooks" ? "active" : ""}`}
              onClick={() => setNav("playbooks")}
            >
              <NavPlaybooksIcon />
              <span>Playbooks</span>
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
            className="gw-nav-item"
            onClick={() => setGlossaryOpen(true)}
            aria-label="Help and Quick Glossary"
          >
            <HelpCircle size={16} strokeWidth={1.7} aria-hidden="true" />
            <span>Glossary (Cmd+K)</span>
          </button>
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
            ) : nav === "dashboard" ? (
              <>
                <span className="gw-breadcrumb-root">System</span>
                <span className="gw-breadcrumb-sep">/</span>
                <strong style={{ fontSize: "14px" }}>Dashboard</strong>
                <span className="gw-badge">{env}</span>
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
            <button
              type="button"
              className="gw-btn sm"
              onClick={() => setGlossaryOpen(true)}
              aria-label="Open Quick Glossary (Cmd+K)"
              title="Search API Gateway glossary (Cmd+K)"
            >
              <HelpCircle size={13} strokeWidth={2} aria-hidden="true" />
              <span>Help</span>
              <kbd className="gw-kbd">⌘K</kbd>
            </button>
            <button
              type="button"
              role="switch"
              aria-checked={guidedMode}
              aria-label={`Guided Mode: ${guidedMode ? "ON" : "OFF"}`}
              className={`gw-guided-pill ${guidedMode ? "on" : "off"}`}
              onClick={toggleGuidedMode}
              title="Toggle friendly explanations, tips, and field tooltips"
            >
              <span className={`gw-guided-switch ${guidedMode ? "on" : ""}`}>
                <span className="gw-guided-thumb" />
              </span>
              <span>Guided Mode: {guidedMode ? "ON" : "OFF"}</span>
            </button>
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
              className="gw-btn"
              disabled={busy}
              onClick={() => {
                const src = env === "PROD" ? "STAGING" : env;
                const dst: EnvName = src === "DEV" ? "STAGING" : "PROD";
                setPromoteSourceEnv(src);
                setPromoteTargetEnv(dst);
                setPromoteOpen(true);
                void runPromotePreflight(src, dst);
              }}
            >
              Promote Env
            </button>
            <button
              type="button"
              className="gw-btn primary"
              disabled={busy}
              onClick={handleOpenPublishReview}
            >
              <span>Publish v{draftVersion}</span>
              {publishReview.counts.totalChanged > 0 && (
                <span
                  className="gw-publish-count"
                  title={`${publishReview.counts.totalChanged} item berubah`}
                >
                  {publishReview.counts.totalChanged}
                </span>
              )}
            </button>

            <div className="gw-profile-wrap" ref={profileMenuRef}>
              <button
                type="button"
                className="gw-profile-trigger"
                aria-haspopup="menu"
                aria-expanded={profileMenuOpen}
                aria-label="Account menu"
                onClick={() => setProfileMenuOpen((v) => !v)}
              >
                <span className="gw-profile-avatar" aria-hidden="true">
                  {getUserInitials(currentUser?.displayName || activeActor)}
                </span>
                <span className="gw-profile-name">
                  {currentUser?.displayName || activeActor}
                </span>
                <ChevronDownIcon size={13} />
              </button>

              {profileMenuOpen && (
                <div className="gw-profile-dropdown" role="menu">
                  <div className="gw-profile-header">
                    <div className="gw-profile-full-name">
                      {currentUser?.displayName || activeActor}
                    </div>
                    <div className="gw-profile-sub">
                      @{currentUser?.username || activeActor}
                      {currentUser?.email ? ` · ${currentUser.email}` : ""}
                    </div>
                    {currentPrivileges.length > 0 && (
                      <div className="gw-profile-privs">
                        {currentPrivileges.slice(0, 3).map((priv) => (
                          <span key={priv} className="gw-badge">
                            {priv}
                          </span>
                        ))}
                        {currentPrivileges.length > 3 && (
                          <span className="gw-badge">
                            +{currentPrivileges.length - 3}
                          </span>
                        )}
                      </div>
                    )}
                  </div>

                  <div className="gw-profile-menu-list">
                    <button
                      type="button"
                      role="menuitem"
                      className="gw-profile-menu-item"
                      onClick={() => {
                        setProfileMenuOpen(false);
                        setSettingsSubTab("account");
                        setNav("settings");
                      }}
                    >
                      <User size={14} aria-hidden="true" />
                      <span>My Account &amp; Password</span>
                    </button>
                    {currentPrivileges.includes("MANAGE_SECURITY") && (
                      <button
                        type="button"
                        role="menuitem"
                        className="gw-profile-menu-item"
                        onClick={() => {
                          setProfileMenuOpen(false);
                          setSettingsSubTab("users");
                          setNav("settings");
                        }}
                      >
                        <Users size={14} aria-hidden="true" />
                        <span>Manage Users ({managedUsers.length})</span>
                      </button>
                    )}
                    <button
                      type="button"
                      role="menuitem"
                      className="gw-profile-menu-item"
                      onClick={() => {
                        setProfileMenuOpen(false);
                        navigateBrowser("/change-password");
                      }}
                    >
                      <KeyRound size={14} aria-hidden="true" />
                      <span>Change Password</span>
                    </button>
                  </div>

                  <div className="gw-profile-divider" />

                  <button
                    type="button"
                    role="menuitem"
                    className="gw-profile-menu-item danger"
                    onClick={async () => {
                      setProfileMenuOpen(false);
                      try {
                        await fetch("/api/v1/auth/logout", { method: "POST" });
                      } finally {
                        navigateBrowser("/login?reason=signed_out", true);
                      }
                    }}
                  >
                    <LogOut size={14} aria-hidden="true" />
                    <span>Sign Out</span>
                  </button>
                </div>
              )}
            </div>
          </div>
        </header>

        {banner && (
          <div
            className={`gw-alert-bar ${banner.kind}`}
            role="status"
            onMouseEnter={() => setBannerPaused(true)}
            onMouseLeave={() => setBannerPaused(false)}
          >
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

        {guidedMode && !onboardingDismissed && (
          <OnboardingChecklist
            summary={onboardingSummary}
            busy={busy}
            onAction={handleOnboardingAction}
            onDismiss={handleDismissOnboarding}
          />
        )}

        {nav === "dashboard" && (
          <DashboardView
            systemHealth={systemHealth}
            analytics={analytics}
            routes={routes}
            snapshots={snapshots}
            auditLogs={auditLogs}
            autoRefresh={autoRefresh}
            onToggleAutoRefresh={() => setAutoRefresh((v) => !v)}
            onRefreshNow={() => void loadAll()}
            onOpenAnalytics={() => setNav("analytics")}
            onOpenSettings={() => setNav("settings")}
          />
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
            guidedMode={guidedMode}
            busy={busy}
            onSavePolicy={handleSavePolicy}
            onTogglePolicy={handleTogglePolicy}
            onDeletePolicy={handleDeletePolicy}
            onRefreshPreview={() => refreshPreview(env, activeActor)}
            onOpenPlayground={(rt) => {
              setPlaygroundRoute(rt);
              setPlaygroundOpen(true);
              setPlaygroundTested(true);
            }}
          />
        )}

        {nav === "playbooks" && (
          <PlaybooksView apis={apis} busy={busy} onApplyRecipe={handleApplyRecipe} />
        )}

        {nav === "apis" && (
          <ApisView
            apis={apis}
            routes={routes}
            selectedApiId={selectedApiId}
            guidedMode={guidedMode}
            busy={busy}
            onSelectApi={setSelectedApiId}
            onOpenPlayground={(rt) => {
              setPlaygroundRoute(rt);
              setPlaygroundOpen(true);
            }}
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
                const res = await apiCall("/api/v1/openapi/import", {
                  method: "POST",
                  body: JSON.stringify({
                    spec: specText,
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
            onResyncOpenApi={async ({ apiId, specText, pruneRemovedRoutes }) => {
              try {
                const res = await apiCall("/api/v1/openapi/resync", {
                  method: "POST",
                  body: JSON.stringify({ apiId, spec: specText, pruneRemovedRoutes }),
                });
                const data = res.data as {
                  preservedRouteIds?: string[];
                  addedRoutes?: RouteRecord[];
                };
                setBanner({
                  kind: "success",
                  text: `OpenAPI Re-Synced: ${data.preservedRouteIds?.length ?? 0} preserved (with policies), ${data.addedRoutes?.length ?? 0} added.`,
                });
                await loadAll();
              } catch (err) {
                setBanner({ kind: "error", text: err instanceof Error ? err.message : String(err) });
              }
            }}
            onExportGitOps={async (format) => {
              try {
                const res = await fetch(`/api/v1/export?format=${format}`, {
                  headers: { "x-actor-id": activeActor || "admin" },
                });
                if (!res.ok) throw new Error(`Export HTTP ${res.status}`);
                const text = await res.text();
                setBanner({ kind: "success", text: `Exported GitOps ${format.toUpperCase()} bundle.` });
                return text;
              } catch (err) {
                setBanner({ kind: "error", text: err instanceof Error ? err.message : String(err) });
                return null;
              }
            }}
            onImportGitOps={async (bundleText) => {
              try {
                const res = await apiCall("/api/v1/import", {
                  method: "POST",
                  body: JSON.stringify({ bundle: bundleText }),
                });
                const summary = res.summary as {
                  apisUpserted?: number;
                  routesUpserted?: number;
                  policiesUpserted?: number;
                };
                setBanner({
                  kind: "success",
                  text: `GitOps imported: ${summary.apisUpserted ?? 0} APIs, ${summary.routesUpserted ?? 0} routes, ${summary.policiesUpserted ?? 0} policies.`,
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
            guidedMode={guidedMode}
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
            guidedMode={guidedMode}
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
            onRotateAppKey={async ({ appId, gracePeriodHours }) => {
              try {
                const res = await apiCall(`/api/v1/applications/${appId}`, {
                  method: "PATCH",
                  body: JSON.stringify({ rotateApiKey: true, gracePeriodHours }),
                });
                const data = res.data as { apiKey?: string };
                setBanner({
                  kind: "success",
                  text: `API Key rotated (${gracePeriodHours}h grace). New key: ${data.apiKey ?? "(generated)"} — click Publish to sync to Data Plane.`,
                });
                await loadAll();
              } catch (err) {
                setBanner({ kind: "error", text: err instanceof Error ? err.message : String(err) });
              }
            }}
            onRevokeAppKey={async ({ appId, revokeKeyId }) => {
              try {
                await apiCall(`/api/v1/applications/${appId}`, {
                  method: "PATCH",
                  body: JSON.stringify({ revokeKeyId }),
                });
                setBanner({
                  kind: "success",
                  text: "Retiring API Key revoked. Click Publish to sync to Data Plane.",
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
            apis={apis}
            apps={apps}
            filters={analyticsFilters}
            onFilterChange={async (nextFilters) => {
              setAnalyticsFilters(nextFilters);
            }}
            busy={busy}
            onRefresh={loadAll}
          />
        )}

        {nav === "settings" && (
          <UserSettingsView
            env={env}
            activeActor={activeActor}
            currentUser={currentUser}
            privileges={currentPrivileges}
            onChangeActor={setActiveActor}
            sessionInfo={sessionInfo}
            initialSubTab={settingsSubTab}
            users={managedUsers}
            onLogoutSession={async () => {
              try {
                await fetch("/api/v1/auth/logout", { method: "POST" });
              } finally {
                navigateBrowser("/login?reason=signed_out", true);
              }
            }}
            onChangeOwnPassword={async ({ currentPassword, newPassword }) => {
              try {
                await apiCall("/api/v1/auth/change-password", {
                  method: "POST",
                  body: JSON.stringify({ currentPassword, newPassword }),
                });
                setBanner({ kind: "success", text: "Your password has been updated." });
                await loadAll();
                return true;
              } catch (err) {
                setBanner({ kind: "error", text: err instanceof Error ? err.message : String(err) });
                return false;
              }
            }}
            onCreateUser={async (input) => {
              try {
                await apiCall("/api/v1/users", {
                  method: "POST",
                  body: JSON.stringify(input),
                });
                setBanner({ kind: "success", text: `User "@${input.username}" created.` });
                await loadAll();
                return true;
              } catch (err) {
                setBanner({ kind: "error", text: err instanceof Error ? err.message : String(err) });
                return false;
              }
            }}
            onUpdateUser={async (userId, patch) => {
              try {
                await apiCall(`/api/v1/users/${userId}`, {
                  method: "PATCH",
                  body: JSON.stringify(patch),
                });
                setBanner({
                  kind: "success",
                  text: patch.resetPassword
                    ? "User password reset."
                    : patch.unlock
                      ? "User lockout cleared."
                      : "User updated.",
                });
                await loadAll();
                return true;
              } catch (err) {
                setBanner({ kind: "error", text: err instanceof Error ? err.message : String(err) });
                return false;
              }
            }}
            onDeleteUser={async (userId) => {
              try {
                await apiCall(`/api/v1/users/${userId}`, { method: "DELETE" });
                setBanner({ kind: "success", text: "User deleted." });
                await loadAll();
              } catch (err) {
                setBanner({ kind: "error", text: err instanceof Error ? err.message : String(err) });
              }
            }}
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
            onRollbackSnapshot={async (version) => {
              try {
                const res = await apiCall(`/api/v1/snapshots/${version}/rollback`, {
                  method: "POST",
                  body: JSON.stringify({ publishedBy: activeActor || "admin-ui" }),
                });
                const snap = res.snapshot as { version?: number } | undefined;
                setBanner({
                  kind: "success",
                  text: `Rolled back to v${version} (re-published as v${snap?.version ?? "?"}).`,
                });
                await loadAll();
              } catch (err) {
                setBanner({ kind: "error", text: err instanceof Error ? err.message : String(err) });
              }
            }}
            onLoadSnapshotDiff={async (fromVer, toTarget) => {
              try {
                const qp = new URLSearchParams({ env, to: String(toTarget) });
                if (fromVer !== null) qp.set("from", String(fromVer));
                const res = await fetch(`/api/v1/snapshots/diff?${qp.toString()}`, {
                  headers: { "x-actor-id": activeActor || "admin" },
                });
                const json = (await res.json()) as Record<string, unknown>;
                if (!res.ok) {
                  throw new Error(typeof json.error === "string" ? json.error : `HTTP ${res.status}`);
                }
                return json as unknown as {
                  from: { label: string; version: number | null };
                  to: { label: string; version: number | null };
                  summary: { added: number; removed: number; hasChanges: boolean };
                  lines: Array<{ kind: "context" | "add" | "remove"; text: string }>;
                };
              } catch (err) {
                setBanner({ kind: "error", text: err instanceof Error ? err.message : String(err) });
                return null;
              }
            }}
          />
        )}

        {promoteOpen && (
          <div className="gw-modal-backdrop" role="dialog" aria-modal="true" aria-label="Promote Environment Wizard">
            <div className="gw-modal">
              <div className="gw-modal-header">
                <div>
                  <h2>Promote Environment ({promoteSourceEnv} → {promoteTargetEnv})</h2>
                  <p className="gw-field-hint">
                    Pre-flight validates all <code>{"${alias.*}"}</code> values in {promoteTargetEnv} before publishing.
                  </p>
                </div>
                <button
                  type="button"
                  className="gw-icon-btn"
                  onClick={() => setPromoteOpen(false)}
                  aria-label="Close Promote Wizard"
                >
                  ×
                </button>
              </div>

              <div className="gw-grid-2" style={{ marginBottom: "14px" }}>
                <div className="gw-field">
                  <label>Source Environment</label>
                  <select
                    className="gw-select"
                    value={promoteSourceEnv}
                    onChange={(e) => {
                      const nextSrc = e.target.value as EnvName;
                      setPromoteSourceEnv(nextSrc);
                      void runPromotePreflight(nextSrc, promoteTargetEnv);
                    }}
                  >
                    <option value="DEV">DEV</option>
                    <option value="STAGING">STAGING</option>
                    <option value="PROD">PROD</option>
                  </select>
                </div>
                <div className="gw-field">
                  <label>Target Environment</label>
                  <select
                    className="gw-select"
                    value={promoteTargetEnv}
                    onChange={(e) => {
                      const nextDst = e.target.value as EnvName;
                      setPromoteTargetEnv(nextDst);
                      void runPromotePreflight(promoteSourceEnv, nextDst);
                    }}
                  >
                    <option value="STAGING">STAGING</option>
                    <option value="PROD">PROD</option>
                    <option value="DEV">DEV</option>
                  </select>
                </div>
              </div>

              {promotePreflight && (
                <div className="gw-preflight-panel">
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "8px" }}>
                    <strong>Pre-Flight Alias & Compiler Check</strong>
                    <span className={`gw-badge ${promotePreflight.ready ? "ok" : "err"}`}>
                      {promotePreflight.ready ? "Ready to Promote" : "Blocked"}
                    </span>
                  </div>

                  {promotePreflight.requiredAliases.length === 0 ? (
                    <div className="gw-field-hint">No {"${alias.*}"} variables referenced by active policies.</div>
                  ) : (
                    <div className="gw-preflight-aliases">
                      {promotePreflight.requiredAliases.map((name) => {
                        const isMissing = promotePreflight.missingAliases.some((m) => m.name === name);
                        return (
                          <div key={name} className="gw-preflight-row">
                            <code>{`\${alias.${name}}`}</code>
                            <span className={`gw-badge ${isMissing ? "err" : "ok"}`}>
                              {isMissing ? `Missing in ${promotePreflight.targetEnv}` : `Configured`}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {promotePreflight.compilerErrors.length > 0 && (
                    <div className="gw-conflict-box" style={{ marginTop: "10px", marginBottom: 0 }}>
                      <strong>Compiler Errors:</strong>
                      <ul>
                        {promotePreflight.compilerErrors.map((err, i) => (
                          <li key={i}>{err}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
              )}

              <div className="gw-modal-footer">
                {promotePreflight && promotePreflight.missingAliases.length > 0 && (
                  <button
                    type="button"
                    className="gw-btn"
                    onClick={() => {
                      setPromoteOpen(false);
                      setEnv(promoteTargetEnv);
                      setNav("aliases");
                    }}
                  >
                    Configure Aliases in {promoteTargetEnv}
                  </button>
                )}
                <button
                  type="button"
                  className="gw-btn"
                  onClick={() => void runPromotePreflight(promoteSourceEnv, promoteTargetEnv)}
                  disabled={busy}
                >
                  Re-check
                </button>
                <button
                  type="button"
                  className="gw-btn primary"
                  disabled={busy || !promotePreflight?.ready}
                  onClick={() => void handleExecutePromote()}
                >
                  Promote & Publish to {promoteTargetEnv}
                </button>
              </div>
            </div>
          </div>
        )}
        <TryItPlayground
          open={playgroundOpen}
          routes={routes}
          apps={apps}
          initialRoute={playgroundRoute}
          activeActor={activeActor}
          onClose={() => setPlaygroundOpen(false)}
          onViewTraceInAnalytics={() => {
            setPlaygroundOpen(false);
            setNav("analytics");
            void loadAll();
          }}
        />
        <PublishReviewModal
          open={publishReviewOpen}
          env={env}
          draftVersion={draftVersion}
          preview={preview}
          review={publishReview}
          busy={busy}
          onClose={() => setPublishReviewOpen(false)}
          onConfirmPublish={handlePublishSnapshot}
          onEditGlobalSecurity={() => {
            setPublishReviewOpen(false);
            setDesignerTarget({ kind: "GLOBAL" });
            setNav("policies");
          }}
          onEditRoute={(routeId) => {
            setPublishReviewOpen(false);
            setDesignerTarget({ kind: "ROUTE", routeId });
            setNav("policies");
          }}
          onEditConsumers={() => {
            setPublishReviewOpen(false);
            setNav("consumers");
          }}
          onGoToPolicies={() => {
            setPublishReviewOpen(false);
            setNav("policies");
          }}
          onGoToAliases={() => {
            setPublishReviewOpen(false);
            setNav("aliases");
          }}
        />
        <QuickGlossaryModal open={glossaryOpen} onClose={() => setGlossaryOpen(false)} />
      </div>
    </div>
  );
}
