"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import type { ConfigSnapshot, DiscardDraftTarget } from "@/compiler/types";
import { SidebarInset, SidebarProvider } from "@/components/ui/sidebar";
import type { SearchNavigationAction } from "@/lib/global-search";
import {
  computeOnboardingChecklist,
  type OnboardingStepStatus,
  type RecipePlaybook,
} from "@/lib/onboarding-and-recipes";
import { buildPublishReviewSummary } from "@/lib/publish-review";
import AliasesView from "../AliasesView";
import AnalyticsView from "../AnalyticsView";
import ApisView from "../ApisView";
import ConsumersView from "../ConsumersView";
import DashboardView from "../DashboardView";
import GlobalSearchModal from "../GlobalSearchModal";
import OnboardingChecklist from "../OnboardingChecklist";
import PlaybooksView from "../PlaybooksView";
import type { PolicyFlowSaveBatch } from "../PolicyDesigner";
import PublishReviewModal from "../PublishReviewModal";
import QuickGlossaryModal from "../QuickGlossaryModal";
import TemplatesView from "../TemplatesView";
import TryItPlayground from "../TryItPlayground";
import UserSettingsView, { type SettingsSubTab } from "../UserSettingsView";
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
} from "../types";
import { ConsoleSidebar } from "./ConsoleSidebar";
import { ConsoleTopbar } from "./ConsoleTopbar";
import {
  PromoteEnvironmentDialog,
  type PromotePreflightState,
} from "./PromoteEnvironmentDialog";

export interface GatewayConsoleProps {
  initialActor?: string;
  initialUser?: UserProfileRecord | null;
  initialPrivileges?: string[];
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
  const [autoRefresh, setAutoRefresh] = useState<boolean>(true);
  const [systemHealth, setSystemHealth] = useState<SystemHealthState | null>(null);
  const [guidedMode, setGuidedMode] = useState<boolean>(true);
  const [onboardingDismissed, setOnboardingDismissed] = useState<boolean>(false);
  const [playgroundTested, setPlaygroundTested] = useState<boolean>(false);
  const [searchOpen, setSearchOpen] = useState<boolean>(false);
  const [glossaryOpen, setGlossaryOpen] = useState<boolean>(false);
  const [policyFocusStage, setPolicyFocusStage] = useState<{ stage: number; token: number } | null>(
    null
  );
  const [consumersSubTab, setConsumersSubTab] = useState<{
    tab: "apps" | "monetization" | "subscriptions";
    token: number;
  }>({ tab: "apps", token: 0 });
  const [busy, setBusy] = useState(false);

  const [promoteOpen, setPromoteOpen] = useState(false);
  const [publishReviewOpen, setPublishReviewOpen] = useState(false);
  const [playgroundOpen, setPlaygroundOpen] = useState(false);
  const [playgroundRoute, setPlaygroundRoute] = useState<RouteRecord | null>(null);
  const [promoteSourceEnv, setPromoteSourceEnv] = useState<EnvName>("DEV");
  const [promoteTargetEnv, setPromoteTargetEnv] = useState<EnvName>("STAGING");
  const [promotePreflight, setPromotePreflight] = useState<PromotePreflightState | null>(null);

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
  const [apiDetailTab, setApiDetailTab] = useState<"routes" | "policies">("routes");
  const [designerTarget, setDesignerTarget] = useState<DesignerTarget | null>(null);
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
          sessData.mode === "disabled" ? "/login?reason=disabled" : "/login?reason=expired",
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

      setSelectedApiId((prev) =>
        prev && loadedApis.some((a) => a.id === prev) ? prev : ""
      );

      setDesignerTarget((prev) => {
        if (prev?.kind === "ROUTE" && loadedRoutes.some((r) => r.id === prev.routeId)) {
          return prev;
        }
        if (prev?.kind === "API" && loadedApis.some((a) => a.id === prev.apiId)) {
          return prev;
        }
        if (loadedApis.length > 0) return { kind: "API", apiId: loadedApis[0].id };
        return null;
      });

      await refreshPreview(env, activeActor);
    } catch (err) {
      toast.error(
        `Failed to load control plane data: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }, [activeActor, analyticsFilters, env, refreshPreview]);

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
        setGlossaryOpen(false);
        setSearchOpen((v) => !v);
      }
    }
    window.addEventListener("keydown", handleGlobalKeyDown);
    return () => window.removeEventListener("keydown", handleGlobalKeyDown);
  }, []);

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
      setPromotePreflight(res.preflight as PromotePreflightState);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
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
      toast.success(
        `Promoted ${promoteSourceEnv} -> ${promoteTargetEnv} as v${snap?.version ?? "?"} to Data Plane.`
      );
      await loadAll();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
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
      toast.success(
        `Published v${snap?.version ?? "?"} (${snap?.checksum?.slice(0, 16) ?? ""}...) to Data Plane via Redis Pub/Sub.`
      );
      await loadAll();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    }
  }

  async function handleDiscardDraftChanges() {
    try {
      const res = await apiCall("/api/v1/snapshots/discard", {
        method: "POST",
        body: JSON.stringify({ env }),
      });
      const restoredVersion = res.restoredVersion as number | undefined;
      setPublishReviewOpen(false);
      toast.success(
        `Discarded all unpublished changes and reverted to published snapshot v${restoredVersion ?? "?"}.`
      );
      await loadAll();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    }
  }

  async function handleDiscardDraftItem(target: DiscardDraftTarget, itemLabel: string) {
    try {
      const res = await apiCall("/api/v1/snapshots/discard", {
        method: "POST",
        body: JSON.stringify({ env, target }),
      });
      const action = res.action as "reverted" | "removed" | "restored" | undefined;
      const restoredVersion = res.restoredVersion as number | null | undefined;
      const revertedScopes = Array.isArray(res.revertedScopes)
        ? (res.revertedScopes as string[])
        : [];
      const extraScopeNote =
        revertedScopes.length > 1
          ? ` (including inherited ${revertedScopes.slice(1).join(" & ")} policy scope)`
          : "";
      if (action === "removed") {
        toast.success(`Discarded unpublished ${itemLabel}.`);
      } else if (action === "restored") {
        toast.success(
          `Restored ${itemLabel} from published snapshot v${restoredVersion ?? "?"}.`
        );
      } else {
        toast.success(
          `Reverted ${itemLabel} to published snapshot v${restoredVersion ?? "?"}${extraScopeNote}.`
        );
      }
      await loadAll();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    }
  }

  function handleOpenPublishReview() {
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
        toast.success(`Stage ${params.stage} policy updated.`);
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
        toast.success(`Stage ${params.stage} policy saved.`);
      }
      await loadAll();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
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
      toast.error(err instanceof Error ? err.message : String(err));
    }
  }

  async function handleDeletePolicy(policyId: string) {
    try {
      await apiCall(`/api/v1/policies/${policyId}`, { method: "DELETE" });
      toast.success("Policy override deleted.");
      await loadAll();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    }
  }

  async function handleSavePolicyFlow(batch: PolicyFlowSaveBatch) {
    try {
      for (const policyId of batch.deletes) {
        await apiCall(`/api/v1/policies/${policyId}`, { method: "DELETE" });
      }
      for (const item of batch.upserts) {
        if (item.existingId) {
          await apiCall(`/api/v1/policies/${item.existingId}`, {
            method: "PATCH",
            body: JSON.stringify({
              scopeType: item.scopeType,
              scopeId: item.scopeId,
              configJson: item.configJson,
              enabled: item.enabled,
              priority: item.priority,
            }),
          });
        } else {
          await apiCall("/api/v1/policies", {
            method: "POST",
            body: JSON.stringify({
              scopeType: item.scopeType,
              scopeId: item.scopeId,
              stage: item.stage,
              policyType: item.policyType,
              configJson: item.configJson,
              enabled: item.enabled,
              priority: item.priority,
            }),
          });
        }
      }
      const total = batch.upserts.length + batch.deletes.length;
      toast.success(`Saved policy flow (${total} ${total === 1 ? "stage" : "stages"} updated).`);
      await loadAll();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
      throw err;
    }
  }

  const latestSnapshot = useMemo(
    () =>
      snapshots.length > 0 ? [...snapshots].sort((a, b) => b.version - a.version)[0] : null,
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
      designerTarget?.kind === "ROUTE"
        ? routes.find((r) => r.id === designerTarget.routeId) ?? null
        : null,
    [designerTarget, routes]
  );

  const selectedApi = useMemo(
    () => (selectedApiId ? apis.find((a) => a.id === selectedApiId) ?? null : null),
    [apis, selectedApiId]
  );

  function openApiPolicyFlow(target: DesignerTarget, stage?: number) {
    const resolvedApiId =
      target.kind === "API"
        ? target.apiId
        : routes.find((r) => r.id === target.routeId)?.apiId ?? apis[0]?.id ?? "";
    if (resolvedApiId) {
      setSelectedApiId(resolvedApiId);
    }
    setDesignerTarget(target);
    setApiDetailTab("policies");
    setPolicyFocusStage(stage ? { stage, token: Date.now() } : null);
    setNav("apis");
  }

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
      setSelectedApiId("");
      setApiDetailTab("routes");
      setNav("apis");
    } else if (stepId === "apply_preset") {
      if (apis[0]) {
        openApiPolicyFlow({ kind: "API", apiId: apis[0].id });
      } else {
        setNav("apis");
      }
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
          (p) => p.scopeType === "API" && p.scopeId === apiId && p.stage === spec.stage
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
      toast.success(`Applied recipe "${recipe.title}" (${recipe.policies.length} stages) to API.`);
      openApiPolicyFlow({ kind: "API", apiId });
      await loadAll();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    }
  }

  function handleSelectSearchAction(action: SearchNavigationAction) {
    switch (action.kind) {
      case "page":
        setNav(action.nav);
        break;
      case "api":
        setSelectedApiId(action.apiId);
        setApiDetailTab("routes");
        setNav("apis");
        break;
      case "route":
        openApiPolicyFlow({ kind: "ROUTE", routeId: action.routeId });
        break;
      case "policy":
        openApiPolicyFlow(action.target, action.stage);
        break;
      case "consumer":
        setConsumersSubTab({ tab: action.subTab, token: Date.now() });
        setNav("consumers");
        break;
      case "alias":
        if (action.env !== env) {
          setEnv(action.env);
          void refreshPreview(action.env, activeActor);
        }
        setNav("aliases");
        break;
      case "template":
        setNav("templates");
        break;
      case "playbook":
        setNav("playbooks");
        break;
    }
  }

  return (
    <SidebarProvider>
      <ConsoleSidebar
        env={env}
        nav={nav}
        onChangeEnv={(nextEnv) => {
          setEnv(nextEnv);
          void refreshPreview(nextEnv, activeActor);
        }}
        onChangeNav={setNav}
        onOpenGlossary={() => {
          setSearchOpen(false);
          setGlossaryOpen(true);
        }}
      />

      <SidebarInset>
        <ConsoleTopbar
          env={env}
          nav={nav}
          apis={apis}
          routes={routes}
          selectedApi={selectedApi}
          apiDetailTab={apiDetailTab}
          designerTarget={designerTarget}
          activeRoute={activeRoute}
          draftVersion={draftVersion}
          changedCount={publishReview.counts.totalChanged}
          preview={preview}
          busy={busy}
          activeActor={activeActor}
          currentUser={currentUser}
          currentPrivileges={currentPrivileges}
          managedUsersCount={managedUsers.length}
          onChangeTarget={setDesignerTarget}
          onOpenSearch={() => {
            setGlossaryOpen(false);
            setSearchOpen(true);
          }}
          onOpenGlossary={() => {
            setSearchOpen(false);
            setGlossaryOpen(true);
          }}
          onReload={() => void loadAll()}
          onOpenPromote={() => {
            const src = env === "PROD" ? "STAGING" : env;
            const dst: EnvName = src === "DEV" ? "STAGING" : "PROD";
            setPromoteSourceEnv(src);
            setPromoteTargetEnv(dst);
            setPromoteOpen(true);
            void runPromotePreflight(src, dst);
          }}
          onOpenPublishReview={handleOpenPublishReview}
          onOpenAccountSettings={() => {
            setSettingsSubTab("account");
            setNav("settings");
          }}
          onOpenUsersSettings={() => {
            setSettingsSubTab("users");
            setNav("settings");
          }}
          onNavigateChangePassword={() => navigateBrowser("/change-password")}
          onSignOut={async () => {
            try {
              await fetch("/api/v1/auth/logout", { method: "POST" });
            } finally {
              navigateBrowser("/login?reason=signed_out", true);
            }
          }}
        />

        {guidedMode && !onboardingDismissed && (
          <div className="mx-auto w-full max-w-6xl px-6 pt-5">
            <OnboardingChecklist
              summary={onboardingSummary}
              busy={busy}
              onAction={handleOnboardingAction}
              onDismiss={handleDismissOnboarding}
            />
          </div>
        )}

        <main className="flex min-h-0 flex-1 flex-col">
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

          {nav === "playbooks" && (
            <PlaybooksView apis={apis} busy={busy} onApplyRecipe={handleApplyRecipe} />
          )}

          {nav === "apis" && (
            <ApisView
              env={env}
              apis={apis}
              routes={routes}
              policies={policies}
              apps={apps}
              preview={preview}
              latestSnapshot={latestSnapshot}
              selectedApiId={selectedApiId}
              apiDetailTab={apiDetailTab}
              onChangeApiDetailTab={setApiDetailTab}
              designerTarget={designerTarget}
              onChangeDesignerTarget={setDesignerTarget}
              policyFocusStage={policyFocusStage}
              guidedMode={guidedMode}
              busy={busy}
              onSelectApi={setSelectedApiId}
              onOpenConsumers={() => setNav("consumers")}
              onSavePolicy={handleSavePolicy}
              onSaveFlow={handleSavePolicyFlow}
              onTogglePolicy={handleTogglePolicy}
              onDeletePolicy={handleDeletePolicy}
              onRefreshPreview={() => refreshPreview(env, activeActor)}
              onOpenPlayground={(rt) => {
                setPlaygroundRoute(rt);
                setPlaygroundOpen(true);
                setPlaygroundTested(true);
              }}
              onCreateApi={async ({ name, slug, basePath, protocol, version, status }) => {
                try {
                  await apiCall("/api/v1/apis", {
                    method: "POST",
                    body: JSON.stringify({ name, slug, basePath, protocol, version, status }),
                  });
                  toast.success(`API "${name}" created.`);
                  await loadAll();
                  return true;
                } catch (err) {
                  toast.error(err instanceof Error ? err.message : String(err));
                  return false;
                }
              }}
              onUpdateApiStatus={async ({ apiId, status }) => {
                try {
                  await apiCall(`/api/v1/apis/${apiId}`, {
                    method: "PATCH",
                    body: JSON.stringify({ status }),
                  });
                  toast.success(`API status updated to ${status}.`);
                  await loadAll();
                } catch (err) {
                  toast.error(err instanceof Error ? err.message : String(err));
                }
              }}
              onDeleteApi={async (apiId) => {
                try {
                  await apiCall(`/api/v1/apis/${apiId}`, { method: "DELETE" });
                  if (selectedApiId === apiId) {
                    setSelectedApiId("");
                  }
                  toast.success("API deleted.");
                  await loadAll();
                } catch (err) {
                  toast.error(err instanceof Error ? err.message : String(err));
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
                  toast.success(
                    `Imported OpenAPI "${imported.api?.name ?? "API"}" (${imported.routes?.length ?? 0} routes).`
                  );
                  await loadAll();
                } catch (err) {
                  toast.error(err instanceof Error ? err.message : String(err));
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
                  toast.success(
                    `OpenAPI Re-Synced: ${data.preservedRouteIds?.length ?? 0} preserved (with policies), ${data.addedRoutes?.length ?? 0} added.`
                  );
                  await loadAll();
                } catch (err) {
                  toast.error(err instanceof Error ? err.message : String(err));
                }
              }}
              onExportGitOps={async (format) => {
                try {
                  const res = await fetch(`/api/v1/export?format=${format}`, {
                    headers: { "x-actor-id": activeActor || "admin" },
                  });
                  if (!res.ok) throw new Error(`Export HTTP ${res.status}`);
                  const text = await res.text();
                  toast.success(`Exported GitOps ${format.toUpperCase()} bundle.`);
                  return text;
                } catch (err) {
                  toast.error(err instanceof Error ? err.message : String(err));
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
                  toast.success(
                    `GitOps imported: ${summary.apisUpserted ?? 0} APIs, ${summary.routesUpserted ?? 0} routes, ${summary.policiesUpserted ?? 0} policies.`
                  );
                  await loadAll();
                } catch (err) {
                  toast.error(err instanceof Error ? err.message : String(err));
                }
              }}
              onCreateRoute={async ({ apiId, method, pathPattern }) => {
                try {
                  await apiCall("/api/v1/routes", {
                    method: "POST",
                    body: JSON.stringify({ apiId, method, pathPattern, mockEnabled: false }),
                  });
                  toast.success(`Route ${method} ${pathPattern} added.`);
                  await loadAll();
                } catch (err) {
                  toast.error(err instanceof Error ? err.message : String(err));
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
                  toast.error(err instanceof Error ? err.message : String(err));
                }
              }}
              onDeleteRoute={async (routeId) => {
                try {
                  await apiCall(`/api/v1/routes/${routeId}`, { method: "DELETE" });
                  toast.success("Route deleted.");
                  await loadAll();
                } catch (err) {
                  toast.error(err instanceof Error ? err.message : String(err));
                }
              }}
              onOpenPolicyDesigner={(target) => {
                openApiPolicyFlow(target);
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
                  toast.success(`Template "${name}" saved.`);
                  await loadAll();
                } catch (err) {
                  toast.error(err instanceof Error ? err.message : String(err));
                }
              }}
              onDeleteTemplate={async (id) => {
                try {
                  await apiCall(`/api/v1/policy-templates/${id}`, { method: "DELETE" });
                  toast.success("Template deleted.");
                  await loadAll();
                } catch (err) {
                  toast.error(err instanceof Error ? err.message : String(err));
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
                  toast.success(
                    `Applied template "${tpl.name}" (${tpl.policiesJson.length} stages) to API.`
                  );
                  await loadAll();
                } catch (err) {
                  toast.error(err instanceof Error ? err.message : String(err));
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
                  toast.success(`Alias ${name} (${env}) saved.`);
                  await loadAll();
                  return true;
                } catch (err) {
                  toast.error(err instanceof Error ? err.message : String(err));
                  return false;
                }
              }}
              onUpdateAlias={async ({ id, env: targetEnv, name, value, isSecret }) => {
                try {
                  await apiCall(`/api/v1/aliases/${id}`, {
                    method: "PATCH",
                    body: JSON.stringify({
                      env: targetEnv,
                      name,
                      ...(value !== undefined ? { value } : {}),
                      isSecret,
                    }),
                  });
                  toast.success(`Alias ${name} (${targetEnv}) updated.`);
                  await loadAll();
                  return true;
                } catch (err) {
                  toast.error(err instanceof Error ? err.message : String(err));
                  return false;
                }
              }}
              onDeleteAlias={async (id) => {
                try {
                  await apiCall(`/api/v1/aliases/${id}`, { method: "DELETE" });
                  toast.success("Alias deleted.");
                  await loadAll();
                } catch (err) {
                  toast.error(err instanceof Error ? err.message : String(err));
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
              initialSubTab={consumersSubTab.tab}
              subTabToken={consumersSubTab.token}
              guidedMode={guidedMode}
              busy={busy}
              onCreateApp={async ({ name, apiKey }) => {
                try {
                  const res = await apiCall("/api/v1/applications", {
                    method: "POST",
                    body: JSON.stringify({ name, apiKey, status: "ACTIVE" }),
                  });
                  const data = res.data as { apiKey?: string };
                  toast.success(`Application created. API Key: ${data.apiKey ?? "(hashed)"}`);
                  await loadAll();
                  return true;
                } catch (err) {
                  toast.error(err instanceof Error ? err.message : String(err));
                  return false;
                }
              }}
              onDeleteApp={async (appId) => {
                try {
                  await apiCall(`/api/v1/applications/${appId}`, { method: "DELETE" });
                  toast.success("Application deleted.");
                  await loadAll();
                } catch (err) {
                  toast.error(err instanceof Error ? err.message : String(err));
                }
              }}
              onRotateAppKey={async ({ appId, gracePeriodHours }) => {
                try {
                  const res = await apiCall(`/api/v1/applications/${appId}`, {
                    method: "PATCH",
                    body: JSON.stringify({ rotateApiKey: true, gracePeriodHours }),
                  });
                  const data = res.data as { apiKey?: string };
                  toast.success(
                    `API Key rotated (${gracePeriodHours}h grace). New key: ${data.apiKey ?? "(generated)"} — click Publish to sync to Data Plane.`
                  );
                  await loadAll();
                } catch (err) {
                  toast.error(err instanceof Error ? err.message : String(err));
                }
              }}
              onRevokeAppKey={async ({ appId, revokeKeyId }) => {
                try {
                  await apiCall(`/api/v1/applications/${appId}`, {
                    method: "PATCH",
                    body: JSON.stringify({ revokeKeyId }),
                  });
                  toast.success("Retiring API Key revoked. Click Publish to sync to Data Plane.");
                  await loadAll();
                } catch (err) {
                  toast.error(err instanceof Error ? err.message : String(err));
                }
              }}
              onCreatePackage={async ({ name, apiIds }) => {
                try {
                  await apiCall("/api/v1/packages", {
                    method: "POST",
                    body: JSON.stringify({ name, apiIds }),
                  });
                  toast.success(`Package "${name}" created.`);
                  await loadAll();
                  return true;
                } catch (err) {
                  toast.error(err instanceof Error ? err.message : String(err));
                  return false;
                }
              }}
              onDeletePackage={async (packageId) => {
                try {
                  await apiCall(`/api/v1/packages/${packageId}`, { method: "DELETE" });
                  toast.success("Package deleted.");
                  await loadAll();
                } catch (err) {
                  toast.error(err instanceof Error ? err.message : String(err));
                }
              }}
              onCreatePlan={async ({ packageId, name, rateLimitRpm, monthlyQuota }) => {
                try {
                  await apiCall("/api/v1/plans", {
                    method: "POST",
                    body: JSON.stringify({ packageId, name, rateLimitRpm, monthlyQuota }),
                  });
                  toast.success(`Plan "${name}" created.`);
                  await loadAll();
                  return true;
                } catch (err) {
                  toast.error(err instanceof Error ? err.message : String(err));
                  return false;
                }
              }}
              onDeletePlan={async (planId) => {
                try {
                  await apiCall(`/api/v1/plans/${planId}`, { method: "DELETE" });
                  toast.success("Plan deleted.");
                  await loadAll();
                } catch (err) {
                  toast.error(err instanceof Error ? err.message : String(err));
                }
              }}
              onCreateSubscription={async ({ applicationId, planId }) => {
                try {
                  await apiCall("/api/v1/subscriptions", {
                    method: "POST",
                    body: JSON.stringify({ applicationId, planId, status: "ACTIVE" }),
                  });
                  toast.success(
                    `Subscription activated. Click Publish v${draftVersion} to sync quotas to Data Plane.`
                  );
                  await loadAll();
                  return true;
                } catch (err) {
                  toast.error(err instanceof Error ? err.message : String(err));
                  return false;
                }
              }}
              onDeleteSubscription={async (subscriptionId) => {
                try {
                  await apiCall(`/api/v1/subscriptions/${subscriptionId}`, { method: "DELETE" });
                  toast.success("Subscription removed.");
                  await loadAll();
                } catch (err) {
                  toast.error(err instanceof Error ? err.message : String(err));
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
                  toast.success("Your password has been updated.");
                  await loadAll();
                  return true;
                } catch (err) {
                  toast.error(err instanceof Error ? err.message : String(err));
                  return false;
                }
              }}
              onCreateUser={async (input) => {
                try {
                  await apiCall("/api/v1/users", {
                    method: "POST",
                    body: JSON.stringify(input),
                  });
                  toast.success(`User "@${input.username}" created.`);
                  await loadAll();
                  return true;
                } catch (err) {
                  toast.error(err instanceof Error ? err.message : String(err));
                  return false;
                }
              }}
              onUpdateUser={async (userId, patch) => {
                try {
                  await apiCall(`/api/v1/users/${userId}`, {
                    method: "PATCH",
                    body: JSON.stringify(patch),
                  });
                  toast.success(
                    patch.resetPassword
                      ? "User password reset."
                      : patch.unlock
                        ? "User lockout cleared."
                        : "User updated."
                  );
                  await loadAll();
                  return true;
                } catch (err) {
                  toast.error(err instanceof Error ? err.message : String(err));
                  return false;
                }
              }}
              onDeleteUser={async (userId) => {
                try {
                  await apiCall(`/api/v1/users/${userId}`, { method: "DELETE" });
                  toast.success("User deleted.");
                  await loadAll();
                } catch (err) {
                  toast.error(err instanceof Error ? err.message : String(err));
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
                  toast.success(`Team "${name}" saved.`);
                  await loadAll();
                } catch (err) {
                  toast.error(err instanceof Error ? err.message : String(err));
                }
              }}
              onRollbackSnapshot={async (version) => {
                try {
                  const res = await apiCall(`/api/v1/snapshots/${version}/rollback`, {
                    method: "POST",
                    body: JSON.stringify({ publishedBy: activeActor || "admin-ui" }),
                  });
                  const snap = res.snapshot as { version?: number } | undefined;
                  toast.success(
                    `Rolled back to v${version} (re-published as v${snap?.version ?? "?"}).`
                  );
                  await loadAll();
                } catch (err) {
                  toast.error(err instanceof Error ? err.message : String(err));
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
                    throw new Error(
                      typeof json.error === "string" ? json.error : `HTTP ${res.status}`
                    );
                  }
                  return json as unknown as {
                    from: { label: string; version: number | null };
                    to: { label: string; version: number | null };
                    summary: { added: number; removed: number; hasChanges: boolean };
                    lines: Array<{ kind: "context" | "add" | "remove"; text: string }>;
                  };
                } catch (err) {
                  toast.error(err instanceof Error ? err.message : String(err));
                  return null;
                }
              }}
            />
          )}
        </main>

        <PromoteEnvironmentDialog
          open={promoteOpen}
          sourceEnv={promoteSourceEnv}
          targetEnv={promoteTargetEnv}
          preflight={promotePreflight}
          busy={busy}
          onClose={() => setPromoteOpen(false)}
          onChangeSourceEnv={(nextSrc) => {
            setPromoteSourceEnv(nextSrc);
            void runPromotePreflight(nextSrc, promoteTargetEnv);
          }}
          onChangeTargetEnv={(nextDst) => {
            setPromoteTargetEnv(nextDst);
            void runPromotePreflight(promoteSourceEnv, nextDst);
          }}
          onConfigureMissingAliases={() => {
            setPromoteOpen(false);
            setEnv(promoteTargetEnv);
            setNav("aliases");
          }}
          onRecheck={() => void runPromotePreflight(promoteSourceEnv, promoteTargetEnv)}
          onExecutePromote={handleExecutePromote}
        />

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
          onDiscardChanges={handleDiscardDraftChanges}
          onDiscardItem={handleDiscardDraftItem}
          onEditGlobalSecurity={() => {
            setPublishReviewOpen(false);
            if (apis[0]) {
              openApiPolicyFlow({ kind: "API", apiId: apis[0].id }, 1);
            } else {
              setNav("apis");
            }
          }}
          onEditRoute={(routeId) => {
            setPublishReviewOpen(false);
            openApiPolicyFlow({ kind: "ROUTE", routeId });
          }}
          onEditConsumers={() => {
            setPublishReviewOpen(false);
            setNav("consumers");
          }}
          onGoToPolicies={() => {
            setPublishReviewOpen(false);
            if (apis[0]) {
              openApiPolicyFlow({ kind: "API", apiId: apis[0].id });
            } else {
              setNav("apis");
            }
          }}
          onGoToAliases={() => {
            setPublishReviewOpen(false);
            setNav("aliases");
          }}
        />

        <GlobalSearchModal
          open={searchOpen}
          data={{
            apis,
            routes,
            policies,
            apps,
            packages,
            plans,
            aliases,
            templates,
          }}
          onClose={() => setSearchOpen(false)}
          onSelectAction={handleSelectSearchAction}
        />

        <QuickGlossaryModal open={glossaryOpen} onClose={() => setGlossaryOpen(false)} />
      </SidebarInset>
    </SidebarProvider>
  );
}
