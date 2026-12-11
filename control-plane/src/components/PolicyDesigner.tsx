"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, ArrowRight, BookOpen, Code2, ExternalLink, GitCompare, Lightbulb, Sparkles, Wrench } from "lucide-react";
import {
  POLICY_PRESETS,
  computeJsonLineDiff,
  detectQuickFixes,
  extractEffectiveSliceForTarget,
  findDuplicateRoutingPolicies,
  type PolicyPreset,
  type QuickFixSuggestion,
} from "@/lib/policy-designer-helpers";
import { getStageGuide, type StagePolicyGuide } from "@/lib/policy-guides";
import {
  DryRunSimulator,
  DynamicRateCanarySvg,
  PipelinePositionSvg,
  ScopePrecedenceWaterfallSvg,
} from "./GuideDiagrams";
import HelpTooltip from "./HelpTooltip";
import { AlertIcon, CheckCircleIcon, ChevronDownIcon, StageIcon } from "./icons";
import {
  DEFAULT_UPSTREAM_URL,
  STAGE_DEFINITIONS,
  type ApiRecord,
  type ApplicationRecord,
  type DesignerTarget,
  type EnvName,
  type PolicyRecord,
  type PolicyScopeType,
  type PreviewResult,
  type RouteRecord,
  type SnapshotRecord,
} from "./types";

interface PolicyDesignerProps {
  env: EnvName;
  apis: ApiRecord[];
  routes: RouteRecord[];
  policies: PolicyRecord[];
  apps: ApplicationRecord[];
  target: DesignerTarget;
  preview: PreviewResult | null;
  latestSnapshot?: SnapshotRecord | null;
  guidedMode?: boolean;
  busy: boolean;
  onSavePolicy: (params: {
    existingId?: string;
    scopeType: PolicyScopeType;
    scopeId: string | null;
    stage: number;
    policyType: string;
    configJson: Record<string, unknown>;
    enabled: boolean;
    priority: number;
  }) => Promise<void>;
  onTogglePolicy: (policy: PolicyRecord) => Promise<void>;
  onDeletePolicy: (policyId: string) => Promise<void>;
  onRefreshPreview: () => Promise<void>;
  onOpenPlayground?: (route: RouteRecord | null) => void;
}

const SCOPE_RANK: Record<PolicyScopeType, number> = {
  API: 1,
  RESOURCE: 2,
  METHOD: 3,
  GLOBAL: 4,
};

function scopeLabel(scopeType: PolicyScopeType | null): string {
  switch (scopeType) {
    case "GLOBAL":
      return "Global";
    case "METHOD":
      return "Method Override";
    case "RESOURCE":
      return "Resource";
    case "API":
      return "API";
    default:
      return "Default";
  }
}

function scopeBadgeClass(scopeType: PolicyScopeType | null): string {
  switch (scopeType) {
    case "GLOBAL":
      return "gw-badge scope-global";
    case "METHOD":
      return "gw-badge scope-method";
    case "RESOURCE":
      return "gw-badge scope-resource";
    case "API":
      return "gw-badge scope-api";
    default:
      return "gw-badge";
  }
}

function matchesTarget(policy: PolicyRecord, target: DesignerTarget, routes: RouteRecord[]): boolean {
  if (target.kind === "GLOBAL") {
    return policy.scopeType === "GLOBAL";
  }
  if (target.kind === "API") {
    if (policy.scopeType === "GLOBAL") return policy.scopeId === null || policy.scopeId === "";
    return policy.scopeType === "API" && policy.scopeId === target.apiId;
  }
  const route = routes.find((r) => r.id === target.routeId);
  if (!route) return policy.scopeType === "GLOBAL";
  switch (policy.scopeType) {
    case "GLOBAL":
      return policy.scopeId === null || policy.scopeId === "";
    case "API":
      return policy.scopeId === route.apiId;
    case "RESOURCE":
      return (
        policy.scopeId === `${route.apiId}:${route.pathPattern}` ||
        policy.scopeId === route.pathPattern
      );
    case "METHOD":
      return (
        policy.scopeId === route.id ||
        policy.scopeId === `${route.method.toUpperCase()}:${route.pathPattern}`
      );
  }
}

function defaultScopeForTarget(stage: number, target: DesignerTarget): {
  scopeType: PolicyScopeType;
  scopeId: string | null;
} {
  if (target.kind === "GLOBAL" || stage === 1) {
    return { scopeType: "GLOBAL", scopeId: null };
  }
  if (target.kind === "API") {
    return { scopeType: "API", scopeId: target.apiId };
  }
  const def = STAGE_DEFINITIONS.find((s) => s.stage === stage);
  if (def?.defaultScope === "GLOBAL") {
    return { scopeType: "GLOBAL", scopeId: null };
  }
  if (def?.defaultScope === "API") {
    return { scopeType: "API", scopeId: null };
  }
  return { scopeType: "METHOD", scopeId: target.routeId };
}

function resolveScopeId(
  scopeType: PolicyScopeType,
  target: DesignerTarget,
  routes: RouteRecord[],
  apis: ApiRecord[]
): string | null {
  if (scopeType === "GLOBAL") return null;
  if (target.kind === "ROUTE") {
    const route = routes.find((r) => r.id === target.routeId);
    if (!route) return null;
    if (scopeType === "API") return route.apiId;
    if (scopeType === "RESOURCE") return `${route.apiId}:${route.pathPattern}`;
    return route.id;
  }
  if (target.kind === "API") {
    if (scopeType === "API") return target.apiId;
    const firstRoute = routes.find((r) => r.apiId === target.apiId);
    if (scopeType === "RESOURCE" && firstRoute) {
      return `${target.apiId}:${firstRoute.pathPattern}`;
    }
    if (scopeType === "METHOD" && firstRoute) {
      return firstRoute.id;
    }
    return target.apiId;
  }
  if (scopeType === "API" && apis[0]) return apis[0].id;
  if (scopeType === "METHOD" && routes[0]) return routes[0].id;
  if (scopeType === "RESOURCE" && routes[0]) return `${routes[0].apiId}:${routes[0].pathPattern}`;
  return null;
}

type AuthPreset = "JWT_API_KEY" | "API_KEY" | "JWT" | "OAUTH2" | "BASIC" | "IP";

function methodsToPreset(methods: unknown): AuthPreset {
  const arr = Array.isArray(methods) ? methods.map(String) : [];
  if (arr.includes("JWT") && arr.includes("API_KEY")) return "JWT_API_KEY";
  if (arr.includes("JWT")) return "JWT";
  if (arr.includes("OAUTH2")) return "OAUTH2";
  if (arr.includes("BASIC")) return "BASIC";
  if (arr.includes("IP")) return "IP";
  return "API_KEY";
}

function presetToMethods(preset: AuthPreset): string[] {
  switch (preset) {
    case "JWT_API_KEY":
      return ["JWT", "API_KEY"];
    case "JWT":
      return ["JWT"];
    case "OAUTH2":
      return ["OAUTH2"];
    case "BASIC":
      return ["BASIC"];
    case "IP":
      return ["IP"];
    case "API_KEY":
    default:
      return ["API_KEY"];
  }
}

export default function PolicyDesigner({
  env,
  apis,
  routes,
  policies,
  apps,
  target,
  preview,
  latestSnapshot,
  guidedMode = true,
  busy,
  onSavePolicy,
  onTogglePolicy,
  onDeletePolicy,
  onRefreshPreview,
  onOpenPlayground,
}: PolicyDesignerProps) {
  const conflictCount = preview ? (preview.valid ? 0 : preview.errors.length) : 0;
  const quickFixes = useMemo(
    () => (preview && !preview.valid ? detectQuickFixes(preview.errors) : []),
    [preview]
  );
  const firstConflictStage = quickFixes[0]?.stage ?? (conflictCount > 0 ? 5 : null);

  const [expandedStage, setExpandedStage] = useState<number | null>(() => firstConflictStage);
  const [guideFocusStage, setGuideFocusStage] = useState<number>(() => firstConflictStage ?? 3);
  const [pendingSwitchTarget, setPendingSwitchTarget] = useState<number | "COLLAPSE" | null>(null);
  const [inspectorTab, setInspectorTab] = useState<"guide" | "effective" | "diff">(() =>
    guidedMode ? "guide" : "effective"
  );
  const [rawJsonMode, setRawJsonMode] = useState(false);
  const [applyingPresetId, setApplyingPresetId] = useState<string | null>(null);
  const [applyingFixId, setApplyingFixId] = useState<string | null>(null);
  const [appliedGuideNotice, setAppliedGuideNotice] = useState<string | null>(null);

  const stageSummaryMap = useMemo(() => {
    const map = new Map<
      number,
      {
        allMatching: PolicyRecord[];
        enabledWinning: PolicyRecord | null;
        primaryRecord: PolicyRecord | null;
      }
    >();
    for (const def of STAGE_DEFINITIONS) {
      const matching = policies
        .filter((p) => p.stage === def.stage && matchesTarget(p, target, routes))
        .sort((a, b) => {
          const rankDiff = SCOPE_RANK[a.scopeType] - SCOPE_RANK[b.scopeType];
          if (rankDiff !== 0) return rankDiff;
          return a.priority - b.priority;
        });
      const enabledOnly = matching.filter((p) => p.enabled);
      const enabledWinning = enabledOnly.length > 0 ? enabledOnly[enabledOnly.length - 1] : null;
      const primaryRecord =
        enabledWinning ?? (matching.length > 0 ? matching[matching.length - 1] : null);
      map.set(def.stage, { allMatching: matching, enabledWinning, primaryRecord });
    }
    return map;
  }, [policies, routes, target]);

  const selectedStage = expandedStage ?? guideFocusStage;
  const activeStageDef =
    STAGE_DEFINITIONS.find((s) => s.stage === selectedStage) ?? STAGE_DEFINITIONS[2];
  const activeStageGuide = useMemo(() => getStageGuide(selectedStage), [selectedStage]);
  const activeStageInfo = stageSummaryMap.get(selectedStage);

  const configuredStagesList = useMemo(() => {
    const nums: number[] = [];
    for (const def of STAGE_DEFINITIONS) {
      const info = stageSummaryMap.get(def.stage);
      if (info?.enabledWinning || def.stage === 7 || def.stage === 8) {
        nums.push(def.stage);
      }
    }
    return nums;
  }, [stageSummaryMap]);

  const activeRouteObj = useMemo(
    () =>
      target.kind === "ROUTE" ? routes.find((r) => r.id === target.routeId) ?? null : null,
    [routes, target]
  );

  const [editPolicyId, setEditPolicyId] = useState<string | undefined>(undefined);
  const [editScopeType, setEditScopeType] = useState<PolicyScopeType>("METHOD");
  const [editEnabled, setEditEnabled] = useState<boolean>(true);
  const [editPriority, setEditPriority] = useState<number>(0);
  const [draftConfig, setDraftConfig] = useState<Record<string, unknown>>(
    activeStageDef.defaultConfig
  );
  const [rawJsonText, setRawJsonText] = useState<string>(
    JSON.stringify(activeStageDef.defaultConfig, null, 2)
  );
  const [rawJsonError, setRawJsonError] = useState<string | null>(null);
  const [copiedJson, setCopiedJson] = useState(false);
  const [baselineSnapshot, setBaselineSnapshot] = useState<{
    scopeType: PolicyScopeType;
    enabled: boolean;
    priority: number;
    json: string;
  }>({
    scopeType: "METHOD",
    enabled: true,
    priority: 0,
    json: JSON.stringify(activeStageDef.defaultConfig, null, 2),
  });

  const liveStageConfigs = useMemo(() => {
    const map: Record<number, Record<string, unknown> | null> = {};
    for (const def of STAGE_DEFINITIONS) {
      if (expandedStage === def.stage) {
        map[def.stage] = draftConfig;
      } else {
        map[def.stage] = stageSummaryMap.get(def.stage)?.enabledWinning?.configJson ?? null;
      }
    }
    return map;
  }, [draftConfig, expandedStage, stageSummaryMap]);

  // Reset accordion on Target switch; auto-expand first conflict stage when preview arrives
  const targetIdentityKey =
    target.kind === "GLOBAL"
      ? "GLOBAL"
      : target.kind === "API"
        ? `API:${target.apiId}`
        : `ROUTE:${target.routeId}`;
  const lastTargetRef = useRef<string>(targetIdentityKey);
  const autoExpandedConflictKeyRef = useRef<string | null>(
    firstConflictStage !== null ? `${targetIdentityKey}:${firstConflictStage}` : null
  );

  useEffect(() => {
    if (lastTargetRef.current !== targetIdentityKey) {
      lastTargetRef.current = targetIdentityKey;
      setExpandedStage(firstConflictStage);
      setPendingSwitchTarget(null);
      autoExpandedConflictKeyRef.current =
        firstConflictStage !== null ? `${targetIdentityKey}:${firstConflictStage}` : null;
      return;
    }
    if (firstConflictStage !== null) {
      const conflictKey = `${targetIdentityKey}:${firstConflictStage}`;
      if (autoExpandedConflictKeyRef.current !== conflictKey) {
        autoExpandedConflictKeyRef.current = conflictKey;
        setExpandedStage((prev) => prev ?? firstConflictStage);
      }
    }
  }, [firstConflictStage, targetIdentityKey]);

  // Sync accordion form draft when expanded stage, target, or stored policies change
  useEffect(() => {
    if (expandedStage === null) {
      setPendingSwitchTarget(null);
      return;
    }
    const stageDef =
      STAGE_DEFINITIONS.find((s) => s.stage === expandedStage) ?? STAGE_DEFINITIONS[2];
    const info = stageSummaryMap.get(expandedStage);
    const record = info?.primaryRecord ?? null;
    if (record) {
      const merged = { ...stageDef.defaultConfig, ...record.configJson };
      const serialized = JSON.stringify(merged, null, 2);
      setEditPolicyId(record.id);
      setEditScopeType(record.scopeType);
      setEditEnabled(record.enabled);
      setEditPriority(record.priority);
      setDraftConfig(merged);
      setRawJsonText(serialized);
      setBaselineSnapshot({
        scopeType: record.scopeType,
        enabled: record.enabled,
        priority: record.priority,
        json: serialized,
      });
    } else {
      const fallback = defaultScopeForTarget(expandedStage, target);
      const resolvedScope =
        fallback.scopeType === "API" && target.kind === "ROUTE"
          ? "METHOD"
          : fallback.scopeType;
      const serialized = JSON.stringify(stageDef.defaultConfig, null, 2);
      setEditPolicyId(undefined);
      setEditScopeType(resolvedScope);
      setEditEnabled(true);
      setEditPriority(0);
      setDraftConfig(stageDef.defaultConfig);
      setRawJsonText(serialized);
      setBaselineSnapshot({
        scopeType: resolvedScope,
        enabled: true,
        priority: 0,
        json: serialized,
      });
    }
    setRawJsonError(null);
    setPendingSwitchTarget(null);
  }, [expandedStage, stageSummaryMap, target]);

  const currentSerializedConfig = rawJsonMode
    ? rawJsonText
    : JSON.stringify(draftConfig, null, 2);

  const isDirty =
    expandedStage !== null &&
    (editScopeType !== baselineSnapshot.scopeType ||
      editEnabled !== baselineSnapshot.enabled ||
      editPriority !== baselineSnapshot.priority ||
      currentSerializedConfig !== baselineSnapshot.json);

  function requestAccordionToggle(stageNum: number) {
    setGuideFocusStage(stageNum);
    const nextGoal: number | "COLLAPSE" =
      expandedStage === stageNum ? "COLLAPSE" : stageNum;
    if (expandedStage !== null && isDirty) {
      setPendingSwitchTarget(nextGoal);
      return;
    }
    setPendingSwitchTarget(null);
    setExpandedStage(nextGoal === "COLLAPSE" ? null : nextGoal);
  }

  function confirmDiscardAndSwitch() {
    if (pendingSwitchTarget === null) return;
    const goal = pendingSwitchTarget;
    setPendingSwitchTarget(null);
    setRawJsonError(null);
    setExpandedStage(goal === "COLLAPSE" ? null : goal);
  }

  const pendingExampleRef = useRef<{ stage: number; configJson: Record<string, unknown> } | null>(
    null
  );

  useEffect(() => {
    if (
      pendingExampleRef.current &&
      expandedStage === pendingExampleRef.current.stage
    ) {
      const { configJson } = pendingExampleRef.current;
      pendingExampleRef.current = null;
      const serialized = JSON.stringify(configJson, null, 2);
      setDraftConfig(configJson);
      setRawJsonText(serialized);
      setRawJsonMode(false);
      setEditEnabled(true);
    }
  }, [expandedStage]);

  function handleApplySafeExample(guide: StagePolicyGuide) {
    setGuideFocusStage(guide.stage);
    const cloned = JSON.parse(JSON.stringify(guide.safeExample.configJson)) as Record<
      string,
      unknown
    >;
    if (expandedStage === guide.stage) {
      setDraftConfig(cloned);
      setRawJsonText(JSON.stringify(cloned, null, 2));
      setRawJsonMode(false);
      setEditEnabled(true);
    } else {
      pendingExampleRef.current = { stage: guide.stage, configJson: cloned };
      setPendingSwitchTarget(null);
      setExpandedStage(guide.stage);
    }
    setAppliedGuideNotice(`Applied Stage ${guide.stage} safe example to draft — review and click Save Changes.`);
    setTimeout(() => setAppliedGuideNotice(null), 4000);
  }

  function updateDraft(patch: Record<string, unknown>) {
    setDraftConfig((prev) => {
      const next = { ...prev, ...patch };
      setRawJsonText(JSON.stringify(next, null, 2));
      return next;
    });
  }

  function handleScopeSwitchInInspector(nextScope: PolicyScopeType) {
    setEditScopeType(nextScope);
    const computedScopeId = resolveScopeId(nextScope, target, routes, apis);
    const existingForScope = (activeStageInfo?.allMatching ?? []).find(
      (p) => p.scopeType === nextScope && (p.scopeId ?? null) === computedScopeId
    );
    if (existingForScope) {
      setEditPolicyId(existingForScope.id);
      setEditEnabled(existingForScope.enabled);
      setEditPriority(existingForScope.priority);
      const merged = { ...activeStageDef.defaultConfig, ...existingForScope.configJson };
      const serialized = JSON.stringify(merged, null, 2);
      setDraftConfig(merged);
      setRawJsonText(serialized);
    } else {
      setEditPolicyId(undefined);
    }
  }

  function handleCancelInspector() {
    setPendingSwitchTarget(null);
    const record = activeStageInfo?.primaryRecord ?? null;
    if (record) {
      const merged = { ...activeStageDef.defaultConfig, ...record.configJson };
      const serialized = JSON.stringify(merged, null, 2);
      setEditPolicyId(record.id);
      setEditScopeType(record.scopeType);
      setEditEnabled(record.enabled);
      setEditPriority(record.priority);
      setDraftConfig(merged);
      setRawJsonText(serialized);
      setBaselineSnapshot({
        scopeType: record.scopeType,
        enabled: record.enabled,
        priority: record.priority,
        json: serialized,
      });
    } else {
      const fallback = defaultScopeForTarget(selectedStage, target);
      const resolvedScope =
        fallback.scopeType === "API" && target.kind === "ROUTE"
          ? "METHOD"
          : fallback.scopeType;
      const serialized = JSON.stringify(activeStageDef.defaultConfig, null, 2);
      setEditPolicyId(undefined);
      setEditScopeType(resolvedScope);
      setEditEnabled(true);
      setEditPriority(0);
      setDraftConfig(activeStageDef.defaultConfig);
      setRawJsonText(serialized);
      setBaselineSnapshot({
        scopeType: resolvedScope,
        enabled: true,
        priority: 0,
        json: serialized,
      });
    }
    setRawJsonError(null);
  }

  async function handleSaveInspector(e: React.FormEvent) {
    e.preventDefault();
    if (expandedStage === null) return;
    let finalConfig = draftConfig;
    if (rawJsonMode) {
      try {
        finalConfig = JSON.parse(rawJsonText) as Record<string, unknown>;
        setRawJsonError(null);
      } catch (err) {
        setRawJsonError(err instanceof Error ? err.message : "Invalid JSON");
        return;
      }
    }
    const scopeId = resolveScopeId(editScopeType, target, routes, apis);
    await onSavePolicy({
      existingId: editPolicyId,
      scopeType: editScopeType,
      scopeId,
      stage: expandedStage,
      policyType: activeStageDef.policyType,
      configJson: finalConfig,
      enabled: editEnabled,
      priority: editPriority,
    });
    setPendingSwitchTarget(null);
    setBaselineSnapshot({
      scopeType: editScopeType,
      enabled: editEnabled,
      priority: editPriority,
      json: JSON.stringify(finalConfig, null, 2),
    });
  }

  const effectivePreviewData = useMemo(
    () =>
      extractEffectiveSliceForTarget(
        preview?.snapshot as Record<string, unknown> | undefined,
        target
      ),
    [preview, target]
  );

  const publishedSliceData = useMemo(
    () => extractEffectiveSliceForTarget(latestSnapshot?.payloadJson ?? null, target),
    [latestSnapshot, target]
  );

  const diffSummary = useMemo(
    () => computeJsonLineDiff(publishedSliceData, effectivePreviewData),
    [publishedSliceData, effectivePreviewData]
  );

  async function handleApplyPreset(preset: PolicyPreset) {
    const scopeType: PolicyScopeType =
      target.kind === "ROUTE" ? "METHOD" : apis.length > 0 ? "API" : "METHOD";
    const scopeId = resolveScopeId(scopeType, target, routes, apis);
    if (!scopeId) return;

    setApplyingPresetId(preset.id);
    try {
      for (const entry of preset.policies) {
        if (entry.stage === 5 && target.kind === "ROUTE") {
          const route = routes.find((r) => r.id === target.routeId);
          if (route) {
            for (const dup of findDuplicateRoutingPolicies(route, policies)) {
              if (dup.scopeType !== scopeType || dup.scopeId !== scopeId) {
                await onTogglePolicy(dup);
              }
            }
          }
        }
        const existing = policies.find(
          (p) =>
            p.stage === entry.stage &&
            p.scopeType === scopeType &&
            (p.scopeId ?? null) === scopeId
        );
        await onSavePolicy({
          existingId: existing?.id,
          scopeType,
          scopeId,
          stage: entry.stage,
          policyType: entry.policyType,
          configJson: entry.configJson,
          enabled: true,
          priority: existing?.priority ?? 0,
        });
      }
      await onRefreshPreview();
    } finally {
      setApplyingPresetId(null);
    }
  }

  async function handleRunQuickFix(fix: QuickFixSuggestion) {
    setApplyingFixId(fix.id);
    try {
      const route = routes.find((r) => r.id === fix.routeId);
      if (fix.kind === "ENABLE_AUTH") {
        const disabledAuth = policies.find(
          (p) =>
            !p.enabled &&
            (p.stage === 3 || p.policyType === "IDENTIFY_AND_AUTHORIZE") &&
            (p.scopeId === fix.routeId || (route && p.scopeId === route.apiId))
        );
        if (disabledAuth) {
          await onTogglePolicy(disabledAuth);
        } else {
          const authDef = STAGE_DEFINITIONS.find((s) => s.stage === 3);
          await onSavePolicy({
            scopeType: "METHOD",
            scopeId: fix.routeId,
            stage: 3,
            policyType: "IDENTIFY_AND_AUTHORIZE",
            configJson: authDef?.defaultConfig ?? {
              methods: ["API_KEY"],
              lookup_mode: "REGISTERED_APPS",
              api_key_header: "X-API-Key",
              allowed_app_ids: [],
            },
            enabled: true,
            priority: 0,
          });
        }
        setExpandedStage(3);
      } else if (fix.kind === "ADD_ROUTING") {
        const disabledRouting = policies.find(
          (p) =>
            !p.enabled &&
            (p.stage === 5 || p.policyType === "ROUTING") &&
            (p.scopeId === fix.routeId || (route && p.scopeId === route.apiId))
        );
        if (disabledRouting) {
          await onTogglePolicy(disabledRouting);
        } else {
          const routingDef = STAGE_DEFINITIONS.find((s) => s.stage === 5);
          await onSavePolicy({
            scopeType: "METHOD",
            scopeId: fix.routeId,
            stage: 5,
            policyType: "ROUTING",
            configJson: routingDef?.defaultConfig ?? {
              strategy: "STRAIGHT_THROUGH",
              connect_timeout_ms: 2000,
              read_timeout_ms: 5000,
              upstreams: [{ url: DEFAULT_UPSTREAM_URL, weight: 1 }],
            },
            enabled: true,
            priority: 0,
          });
        }
        setExpandedStage(5);
      } else if (fix.kind === "RESOLVE_ROUTING_CONFLICT" && route) {
        const toDisable = findDuplicateRoutingPolicies(route, policies);
        for (const pol of toDisable) {
          await onTogglePolicy(pol);
        }
        setExpandedStage(5);
      }
      setPendingSwitchTarget(null);
      await onRefreshPreview();
    } finally {
      setApplyingFixId(null);
    }
  }

  return (
    <div className="gw-designer-layout">
      {/* Center 8-Stage Pipeline Canvas */}
      <section className="gw-designer-main">
        <div className="gw-designer-header">
          <div>
            <h1>API Gateway Policy Designer</h1>
            <p>Define execution stages and middleware for incoming traffic.</p>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
            {onOpenPlayground && (
              <button
                type="button"
                className="gw-btn sm"
                onClick={() => {
                  const routeObj =
                    target.kind === "ROUTE"
                      ? routes.find((r) => r.id === target.routeId) ?? null
                      : target.kind === "API"
                        ? routes.find((r) => r.apiId === target.apiId) ?? null
                        : routes[0] ?? null;
                  onOpenPlayground(routeObj);
                }}
              >
                Try It
              </button>
            )}
            <button
              type="button"
              onClick={() => void onRefreshPreview()}
              className={`gw-valid-pill ${conflictCount === 0 ? "ok" : "err"}`}
              style={{ cursor: "pointer" }}
              title="Click to re-validate policy compilation"
            >
              {conflictCount === 0 ? <CheckCircleIcon /> : <AlertIcon />}
              <span>
                {conflictCount === 0
                  ? "Valid - 0 Conflicts"
                  : `${conflictCount} Conflict${conflictCount > 1 ? "s" : ""}`}
              </span>
            </button>
          </div>
        </div>

        <div className="gw-presets-bar" aria-label="1-Click Policy Presets">
          <span className="gw-presets-label">
            <Sparkles size={13} strokeWidth={2} aria-hidden="true" />
            1-Click Presets:
          </span>
          <div className="gw-presets-actions">
            {POLICY_PRESETS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                className="gw-btn sm gw-preset-btn"
                title={preset.summary}
                disabled={busy || Boolean(applyingPresetId) || (apis.length === 0 && routes.length === 0)}
                onClick={() => void handleApplyPreset(preset)}
              >
                {applyingPresetId === preset.id ? "Applying..." : preset.name}
              </button>
            ))}
          </div>
        </div>

        {conflictCount > 0 && preview && (
          <div className="gw-conflict-box">
            <strong>Policy Compiler Validation ({env}):</strong>
            <ul>
              {preview.errors.map((err, i) => (
                <li key={i}>{err}</li>
              ))}
            </ul>
            {quickFixes.length > 0 && (
              <div className="gw-quickfix-list">
                {quickFixes.map((fix) => (
                  <button
                    key={fix.id}
                    type="button"
                    className="gw-btn sm gw-quickfix-btn"
                    disabled={busy || Boolean(applyingFixId)}
                    onClick={() => void handleRunQuickFix(fix)}
                  >
                    <Wrench size={12} strokeWidth={2} aria-hidden="true" />
                    <span>{applyingFixId === fix.id ? "Fixing..." : `Quick Fix: ${fix.label}`}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        <div className="gw-stage-list">
          {STAGE_DEFINITIONS.map((def) => {
            const info = stageSummaryMap.get(def.stage);
            const activeRec = info?.enabledWinning;
            const anyRec = info?.primaryRecord;
            const isExpanded = expandedStage === def.stage;
            const isOn = Boolean(activeRec) || def.stage === 7 || def.stage === 8;
            const displayedScope = activeRec?.scopeType ?? anyRec?.scopeType ?? null;

            return (
              <div
                key={def.stage}
                className={`gw-stage-accordion ${isExpanded ? "expanded" : ""}`}
              >
                <div
                  role="button"
                  tabIndex={0}
                  aria-expanded={isExpanded}
                  aria-controls={`stage-panel-${def.stage}`}
                  onClick={() => requestAccordionToggle(def.stage)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      requestAccordionToggle(def.stage);
                    }
                  }}
                  className={`gw-stage-row ${isExpanded ? "selected" : ""}`}
                >
                  <div className="gw-stage-left">
                    <span className={`gw-stage-icon s${def.stage}`}>
                      <StageIcon stage={def.stage} />
                    </span>
                    <span className="gw-stage-title">
                      {def.stage}. {def.name}
                    </span>
                    {isExpanded && isDirty && (
                      <span className="gw-badge warn" style={{ fontSize: "11px" }}>
                        Unsaved
                      </span>
                    )}
                  </div>

                  <div className="gw-stage-right" onClick={(e) => e.stopPropagation()}>
                    <span className={scopeBadgeClass(displayedScope)}>
                      {displayedScope
                        ? scopeLabel(displayedScope)
                        : def.stage === 7 || def.stage === 8
                          ? "Global"
                          : "Unconfigured"}
                    </span>

                    <button
                      type="button"
                      aria-label={`Toggle ${def.name}`}
                      className={`gw-switch with-text ${isOn ? "on" : ""}`}
                      disabled={busy}
                      onClick={() => {
                        if (anyRec) {
                          void onTogglePolicy(anyRec);
                        } else {
                          requestAccordionToggle(def.stage);
                        }
                      }}
                    >
                      <span className="gw-switch-label">{isOn ? "On" : ""}</span>
                      <span className="gw-switch-thumb" />
                    </button>

                    <button
                      type="button"
                      aria-label={`${isExpanded ? "Collapse" : "Configure"} ${def.name}`}
                      className="gw-icon-btn"
                      onClick={() => requestAccordionToggle(def.stage)}
                      title={isExpanded ? `Collapse ${def.name}` : `Configure ${def.name}`}
                    >
                      <span className={`gw-stage-chevron ${isExpanded ? "open" : ""}`}>
                        <ChevronDownIcon size={15} />
                      </span>
                    </button>
                  </div>
                </div>

                {isExpanded && (
                  <div
                    id={`stage-panel-${def.stage}`}
                    role="region"
                    aria-label={`${def.name} Settings`}
                    className="gw-stage-accordion-body"
                  >
                    {pendingSwitchTarget !== null && (
                      <div className="gw-unsaved-warning" role="alert">
                        <span>
                          Stage {def.stage} ({def.name}) has unsaved changes.
                        </span>
                        <div style={{ display: "flex", gap: "8px", flexShrink: 0 }}>
                          <button
                            type="button"
                            className="gw-btn sm"
                            onClick={() => setPendingSwitchTarget(null)}
                          >
                            Stay &amp; Save
                          </button>
                          <button
                            type="button"
                            className="gw-btn sm danger-outline"
                            onClick={confirmDiscardAndSwitch}
                          >
                            {pendingSwitchTarget === "COLLAPSE"
                              ? "Discard & Collapse"
                              : `Discard & Switch to Stage ${pendingSwitchTarget}`}
                          </button>
                        </div>
                      </div>
                    )}

                    <form onSubmit={(e) => void handleSaveInspector(e)}>
                      <div className="gw-inspector-heading" style={{ marginBottom: "6px" }}>
                        <h2>{def.name} Settings</h2>
                        <span className="gw-stage-counter">Stage {def.stage} of 8</span>
                      </div>
                      <p className="gw-inspector-desc">{def.description}</p>

                      {/* Scope & Raw JSON Switcher */}
                      <div className="gw-scope-meta-bar">
                        <div style={{ display: "flex", alignItems: "center", gap: "6px", flex: 1 }}>
                          <span style={{ fontSize: "12px", fontWeight: 600, color: "var(--text-muted)", display: "inline-flex", alignItems: "center", gap: "4px" }}>
                            Scope:
                            <HelpTooltip fieldKey="scope_precedence" guidedMode={guidedMode} />
                          </span>
                          <select
                            aria-label="Policy Scope"
                            className="gw-select"
                            style={{ padding: "4px 8px", fontSize: "12px", maxWidth: "180px" }}
                            value={editScopeType}
                            onChange={(e) =>
                              handleScopeSwitchInInspector(e.target.value as PolicyScopeType)
                            }
                          >
                            <option value="GLOBAL">GLOBAL</option>
                            <option value="API" disabled={apis.length === 0}>
                              API
                            </option>
                            <option value="RESOURCE" disabled={routes.length === 0}>
                              RESOURCE
                            </option>
                            <option value="METHOD" disabled={routes.length === 0}>
                              METHOD
                            </option>
                          </select>
                        </div>
                        <button
                          type="button"
                          className="gw-btn sm"
                          onClick={() => setRawJsonMode((v) => !v)}
                        >
                          {rawJsonMode ? "Form View" : "Raw JSON"}
                        </button>
                      </div>

                      {rawJsonMode ? (
                        <div>
                          <div className="gw-field">
                            <label>Policy Config JSON (supports {"${alias.NAME}"})</label>
                            <textarea
                              className="gw-textarea"
                              style={{ minHeight: "220px" }}
                              value={rawJsonText}
                              onChange={(e) => {
                                setRawJsonText(e.target.value);
                                setRawJsonError(null);
                              }}
                            />
                            {rawJsonError && (
                              <div style={{ color: "var(--red-text)", fontSize: "12px", marginTop: "4px" }}>
                                {rawJsonError}
                              </div>
                            )}
                          </div>
                          <div className="gw-field">
                            <label>Priority</label>
                            <input
                              type="number"
                              className="gw-input"
                              value={editPriority}
                              onChange={(e) => setEditPriority(Number(e.target.value))}
                            />
                          </div>
                        </div>
                      ) : (
                        <StageStructuredForm
                          stage={def.stage}
                          config={draftConfig}
                          apps={apps}
                          guidedMode={guidedMode}
                          onUpdate={updateDraft}
                        />
                      )}

                      <div className="gw-toggle-row" style={{ borderTop: "1px solid var(--border)", marginTop: "8px" }}>
                        <span className="gw-toggle-row-label">Stage Enabled</span>
                        <button
                          type="button"
                          aria-label="Stage Enabled"
                          className={`gw-switch blue ${editEnabled ? "on" : ""}`}
                          onClick={() => setEditEnabled((v) => !v)}
                        >
                          <span className="gw-switch-thumb" />
                        </button>
                      </div>

                      <div className="gw-accordion-footer">
                        {editPolicyId && (
                          <button
                            type="button"
                            className="gw-btn sm danger-outline"
                            disabled={busy}
                            onClick={() => void onDeletePolicy(editPolicyId)}
                          >
                            Delete
                          </button>
                        )}
                        <div className="gw-inspector-footer-actions">
                          <button
                            type="button"
                            className="gw-btn"
                            disabled={busy}
                            onClick={handleCancelInspector}
                          >
                            Cancel
                          </button>
                          <button type="submit" className="gw-btn dark" disabled={busy}>
                            Save Changes
                          </button>
                        </div>
                      </div>
                    </form>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </section>

      {/* Right Guide, Effective JSON & Diff Inspector */}
      <aside className="gw-inspector">
        <div className="gw-inspector-tabs" role="tablist" aria-label="Effective Policy Inspector">
          <button
            type="button"
            role="tab"
            aria-selected={inspectorTab === "guide"}
            className={`gw-inspector-tab ${inspectorTab === "guide" ? "active" : ""}`}
            onClick={() => setInspectorTab("guide")}
          >
            <BookOpen size={14} strokeWidth={1.9} aria-hidden="true" />
            <span>Guide</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={inspectorTab === "effective"}
            className={`gw-inspector-tab ${inspectorTab === "effective" ? "active" : ""}`}
            onClick={() => setInspectorTab("effective")}
          >
            <Code2 size={14} strokeWidth={1.9} aria-hidden="true" />
            <span>Effective JSON</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={inspectorTab === "diff"}
            className={`gw-inspector-tab ${inspectorTab === "diff" ? "active" : ""}`}
            onClick={() => setInspectorTab("diff")}
          >
            <GitCompare size={14} strokeWidth={1.9} aria-hidden="true" />
            <span>Diff</span>
            {diffSummary.hasChanges && (
              <span className="gw-diff-count-pill">
                +{diffSummary.added}/-{diffSummary.removed}
              </span>
            )}
          </button>
        </div>

        {inspectorTab === "guide" ? (
          <div className="gw-inspector-body gw-guide-panel">
            <div className="gw-inspector-heading" style={{ marginBottom: "8px" }}>
              <h2>{activeStageGuide.title}</h2>
              <span className="gw-stage-counter" style={{ display: "inline-flex", alignItems: "center", gap: "4px" }}>
                Stage {activeStageGuide.stage} of 8
                <HelpTooltip fieldKey="scope_precedence" guidedMode={guidedMode} align="right" />
              </span>
            </div>

            <div className="gw-guide-stage-pills" aria-label="Select stage guide">
              {STAGE_DEFINITIONS.map((s) => (
                <button
                  key={s.stage}
                  type="button"
                  className={`gw-guide-stage-pill ${selectedStage === s.stage ? "active" : ""}`}
                  onClick={() => setGuideFocusStage(s.stage)}
                  title={`${s.stage}. ${s.name}`}
                >
                  {s.stage}
                </button>
              ))}
            </div>

            <PipelinePositionSvg
              activeStage={selectedStage}
              configuredStages={configuredStagesList}
              onSelectStage={(s) => setGuideFocusStage(s)}
            />

            <ScopePrecedenceWaterfallSvg
              stage={selectedStage}
              matchingPolicies={activeStageInfo?.allMatching ?? []}
            />

            <DynamicRateCanarySvg
              stage5Config={liveStageConfigs[5]}
              stage6Config={liveStageConfigs[6]}
            />

            <div className="gw-guide-section">
              <div className="gw-guide-section-title">What does this stage do?</div>
              <div className="gw-guide-callout">{activeStageGuide.whatDoesItDo}</div>
              {guidedMode && (
                <p className="gw-field-hint" style={{ marginTop: "6px" }}>
                  <strong>When to enable:</strong> {activeStageGuide.whenToUse}
                </p>
              )}
            </div>

            <div className="gw-guide-section">
              <div className="gw-guide-section-title">How Data Flows</div>
              <div className="gw-guide-flow">
                {activeStageGuide.dataFlowSteps.map((step, idx) => (
                  <div key={step.label} className="gw-guide-flow-item">
                    <div className="gw-guide-flow-box">
                      <span className="gw-guide-flow-label">{step.label}</span>
                      <span className="gw-guide-flow-detail">{step.detail}</span>
                    </div>
                    {idx < activeStageGuide.dataFlowSteps.length - 1 && (
                      <ArrowRight size={13} className="gw-guide-flow-arrow" aria-hidden="true" />
                    )}
                  </div>
                ))}
              </div>
            </div>

            <div className="gw-guide-section">
              <div className="gw-guide-section-title">Quick Tip</div>
              <div className="gw-guide-tip-card">
                <Lightbulb size={15} className="gw-guide-tip-icon" aria-hidden="true" />
                <span>{activeStageGuide.quickTip}</span>
              </div>
            </div>

            <div className="gw-guide-section">
              <div className="gw-guide-section-title">Common Pitfalls</div>
              <ul className="gw-guide-pitfalls">
                {activeStageGuide.commonPitfalls.map((pitfall, idx) => (
                  <li key={idx}>
                    <AlertTriangle size={12} aria-hidden="true" />
                    <span>{pitfall}</span>
                  </li>
                ))}
              </ul>
            </div>

            <div className="gw-guide-section">
              <div className="gw-guide-section-title">Before / After Example</div>
              <div className="gw-guide-before-after">
                <div className="gw-guide-code-col">
                  <div className="gw-guide-code-label before">
                    {activeStageGuide.beforeAfter.beforeLabel}
                  </div>
                  <pre className="gw-guide-code">{activeStageGuide.beforeAfter.beforeCode}</pre>
                </div>
                <div className="gw-guide-code-col">
                  <div className="gw-guide-code-label after">
                    {activeStageGuide.beforeAfter.afterLabel}
                  </div>
                  <pre className="gw-guide-code">{activeStageGuide.beforeAfter.afterCode}</pre>
                </div>
              </div>
              <button
                type="button"
                className="gw-btn gw-guide-apply-btn"
                disabled={busy}
                onClick={() => handleApplySafeExample(activeStageGuide)}
              >
                <ExternalLink size={13} strokeWidth={2} aria-hidden="true" />
                <span>{activeStageGuide.safeExample.label}</span>
              </button>
              {appliedGuideNotice && (
                <div className="gw-guide-applied-msg" role="status">
                  {appliedGuideNotice}
                </div>
              )}
            </div>

            <DryRunSimulator route={activeRouteObj} stageConfigs={liveStageConfigs} />
          </div>
        ) : inspectorTab === "effective" ? (
          <div className="gw-inspector-body">
            <div className="gw-inspector-heading" style={{ marginBottom: "10px" }}>
              <h2>Compiled Effective Policy</h2>
              <button
                type="button"
                className="gw-btn sm"
                onClick={() => {
                  const text = JSON.stringify(effectivePreviewData ?? preview ?? {}, null, 2);
                  void navigator.clipboard?.writeText(text);
                  setCopiedJson(true);
                  setTimeout(() => setCopiedJson(false), 1500);
                }}
              >
                {copiedJson ? "Copied" : "Copy JSON"}
              </button>
            </div>
            <p className="gw-inspector-desc">
              Environment: <strong>{env}</strong> · Precedence:{" "}
              <span className="gw-mono">Global &gt; Method &gt; Resource &gt; API</span>
            </p>
            <pre className="gw-pre">
              {JSON.stringify(effectivePreviewData ?? { status: "No preview loaded" }, null, 2)}
            </pre>
          </div>
        ) : (
          <div className="gw-inspector-body">
            <div className="gw-inspector-heading" style={{ marginBottom: "10px" }}>
              <h2>Draft vs Published Diff</h2>
              <span className="gw-stage-counter">
                {latestSnapshot ? `Published v${latestSnapshot.version}` : "No snapshot yet"}
              </span>
            </div>
            <p className="gw-inspector-desc">
              Comparing {latestSnapshot ? `published v${latestSnapshot.version}` : "empty baseline"} against{" "}
              <strong>{env}</strong> draft preview ({diffSummary.added} added, {diffSummary.removed} removed)
            </p>
            {!diffSummary.hasChanges ? (
              <div className="gw-diff-empty">No differences between published snapshot and draft preview.</div>
            ) : (
              <div className="gw-diff-view" role="region" aria-label="Effective policy line diff">
                {diffSummary.lines.map((entry, idx) => (
                  <div key={idx} className={`gw-diff-line ${entry.kind}`}>
                    <span className="gw-diff-marker">
                      {entry.kind === "add" ? "+" : entry.kind === "remove" ? "-" : " "}
                    </span>
                    <span className="gw-diff-code">{entry.text}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </aside>
    </div>
  );
}

/* Structured Form Renderer for all 8 Pipeline Stages */
function StageStructuredForm({
  stage,
  config,
  apps,
  guidedMode,
  onUpdate,
}: {
  stage: number;
  config: Record<string, unknown>;
  apps: ApplicationRecord[];
  guidedMode: boolean;
  onUpdate: (patch: Record<string, unknown>) => void;
}) {
  if (stage === 1) {
    const denylist = Array.isArray(config.ip_denylist)
      ? config.ip_denylist.map(String).join(", ")
      : "";
    return (
      <>
        <div className="gw-toggle-row">
          <span className="gw-toggle-row-label gw-label-with-help">
            Trust X-Forwarded-For
            <HelpTooltip fieldKey="trust_x_forwarded_for" guidedMode={guidedMode} />
          </span>
          <button
            type="button"
            className={`gw-switch blue ${Boolean(config.trust_x_forwarded_for) ? "on" : ""}`}
            onClick={() =>
              onUpdate({ trust_x_forwarded_for: !Boolean(config.trust_x_forwarded_for) })
            }
          >
            <span className="gw-switch-thumb" />
          </button>
        </div>
        <div className="gw-field">
          <label className="gw-label-with-help">
            Max Body Bytes
            <HelpTooltip fieldKey="max_body_bytes" guidedMode={guidedMode} />
          </label>
          <input
            type="number"
            className="gw-input"
            value={Number(config.max_body_bytes ?? 1048576)}
            onChange={(e) => onUpdate({ max_body_bytes: Number(e.target.value) })}
          />
        </div>
        <div className="gw-field">
          <label className="gw-label-with-help">
            Max JSON Depth
            <HelpTooltip fieldKey="max_json_depth" guidedMode={guidedMode} />
          </label>
          <input
            type="number"
            className="gw-input"
            value={Number(config.max_json_depth ?? 16)}
            onChange={(e) => onUpdate({ max_json_depth: Number(e.target.value) })}
          />
        </div>
        <div className="gw-field">
          <label className="gw-label-with-help">
            Global RPS Limit
            <HelpTooltip fieldKey="global_rps_limit" guidedMode={guidedMode} />
          </label>
          <input
            type="number"
            className="gw-input"
            value={Number(config.global_rps_limit ?? 5000)}
            onChange={(e) => onUpdate({ global_rps_limit: Number(e.target.value) })}
          />
        </div>
        <div className="gw-field">
          <label className="gw-label-with-help">
            IP Denylist (comma-separated CIDR / IP)
            <HelpTooltip fieldKey="ip_denylist" guidedMode={guidedMode} />
          </label>
          <input
            className="gw-input"
            placeholder="203.0.113.10, 198.51.100.0/24"
            value={denylist}
            onChange={(e) =>
              onUpdate({
                ip_denylist: e.target.value
                  .split(",")
                  .map((s) => s.trim())
                  .filter(Boolean),
              })
            }
          />
        </div>
      </>
    );
  }

  if (stage === 2) {
    return (
      <>
        <div className="gw-toggle-row">
          <div>
            <div className="gw-toggle-row-label gw-label-with-help">
              Require HTTPS / TLS
              <HelpTooltip fieldKey="require_https" guidedMode={guidedMode} />
            </div>
            <div className="gw-field-hint">Enforce TLS or trusted X-Forwarded-Proto: https</div>
          </div>
          <button
            type="button"
            className={`gw-switch blue ${Boolean(config.require_https) ? "on" : ""}`}
            onClick={() => onUpdate({ require_https: !Boolean(config.require_https) })}
          >
            <span className="gw-switch-thumb" />
          </button>
        </div>
        <div className="gw-field">
          <label className="gw-label-with-help">
            Plain HTTP Action
            <HelpTooltip fieldKey="on_plain_http" guidedMode={guidedMode} />
          </label>
          <select
            className="gw-select"
            value={String(config.on_plain_http ?? "REJECT_403")}
            onChange={(e) => onUpdate({ on_plain_http: e.target.value })}
          >
            <option value="REJECT_403">Reject with HTTP 403 (RFC 7807)</option>
            <option value="REDIRECT_308">Redirect to HTTPS (HTTP 308)</option>
          </select>
        </div>
      </>
    );
  }

  if (stage === 3) {
    const preset = methodsToPreset(config.methods);
    const allowedAppIds = Array.isArray(config.allowed_app_ids)
      ? config.allowed_app_ids.map(String).join(", ")
      : "";
    return (
      <>
        <div className="gw-field">
          <label className="gw-label-with-help">
            Authorization Type
            <HelpTooltip fieldKey="auth_methods" guidedMode={guidedMode} />
          </label>
          <select
            className="gw-select"
            value={preset}
            onChange={(e) =>
              onUpdate({ methods: presetToMethods(e.target.value as AuthPreset) })
            }
          >
            <option value="JWT_API_KEY">JWT + API Key</option>
            <option value="API_KEY">API Key</option>
            <option value="JWT">JWT (JWKS)</option>
            <option value="OAUTH2">OAuth2 / OIDC</option>
            <option value="BASIC">HTTP Basic</option>
            <option value="IP">IP / Hostname</option>
          </select>
        </div>

        <div className="gw-field">
          <label className="gw-label-with-help">
            API Key Header
            <HelpTooltip fieldKey="api_key_header" guidedMode={guidedMode} />
          </label>
          <input
            className="gw-input"
            placeholder="x-api-key"
            value={String(config.api_key_header ?? "x-api-key")}
            onChange={(e) => onUpdate({ api_key_header: e.target.value })}
          />
        </div>

        <div className="gw-field">
          <label className="gw-label-with-help">
            JWT JWKS URL
            <HelpTooltip fieldKey="jwks_uri" guidedMode={guidedMode} />
          </label>
          <input
            className="gw-input"
            placeholder="https://auth.api.v1/keys"
            value={String(config.jwks_uri ?? "")}
            onChange={(e) => onUpdate({ jwks_uri: e.target.value })}
          />
        </div>

        <div className="gw-field">
          <label className="gw-label-with-help">
            Lookup Mode
            <HelpTooltip fieldKey="lookup_mode" guidedMode={guidedMode} />
          </label>
          <select
            className="gw-select"
            value={String(config.lookup_mode ?? "REGISTERED_APPS")}
            onChange={(e) => onUpdate({ lookup_mode: e.target.value })}
          >
            <option value="REGISTERED_APPS">REGISTERED_APPS</option>
            <option value="GLOBAL_APPS">GLOBAL_APPS</option>
            <option value="DEFAULT_APP">DEFAULT_APP</option>
          </select>
        </div>

        {String(config.lookup_mode ?? "REGISTERED_APPS") === "REGISTERED_APPS" && (
          <div className="gw-field">
            <label className="gw-label-with-help">
              Allowed App IDs
              <HelpTooltip fieldKey="allowed_app_ids" guidedMode={guidedMode} />
            </label>
            <input
              className="gw-input"
              placeholder={apps[0]?.id ? `e.g. ${apps[0].id}` : "app_1, app_2"}
              value={allowedAppIds}
              onChange={(e) =>
                onUpdate({
                  allowed_app_ids: e.target.value
                    .split(",")
                    .map((s) => s.trim())
                    .filter(Boolean),
                })
              }
            />
          </div>
        )}

        <div className="gw-toggle-row">
          <span className="gw-toggle-row-label">Enforce rate limits on failure</span>
          <button
            type="button"
            className={`gw-switch blue ${Boolean(config.enforce_rate_limits_on_failure) ? "on" : ""}`}
            onClick={() =>
              onUpdate({
                enforce_rate_limits_on_failure: !Boolean(config.enforce_rate_limits_on_failure),
              })
            }
          >
            <span className="gw-switch-thumb" />
          </button>
        </div>

        <div className="gw-toggle-row">
          <span className="gw-toggle-row-label">Cache verified tokens</span>
          <button
            type="button"
            className={`gw-switch blue ${config.cache_verified_tokens !== false ? "on" : ""}`}
            onClick={() =>
              onUpdate({
                cache_verified_tokens: !(config.cache_verified_tokens !== false),
              })
            }
          >
            <span className="gw-switch-thumb" />
          </button>
        </div>
      </>
    );
  }

  if (stage === 4) {
    const setHeadersObj =
      config.set_headers && typeof config.set_headers === "object"
        ? (config.set_headers as Record<string, string>)
        : {};
    const entries = Object.entries(setHeadersObj);
    const stripList = Array.isArray(config.strip_headers)
      ? config.strip_headers.map(String).join(", ")
      : "";

    return (
      <>
        <div className="gw-field">
          <label className="gw-label-with-help">
            Set Request Headers
            <HelpTooltip fieldKey="set_headers" guidedMode={guidedMode} />
          </label>
          {entries.map(([k, v], idx) => (
            <div key={idx} className="gw-kv-row">
              <input
                className="gw-input"
                placeholder="Header-Name"
                value={k}
                onChange={(e) => {
                  const nextEntries = [...entries];
                  nextEntries[idx] = [e.target.value, v];
                  onUpdate({ set_headers: Object.fromEntries(nextEntries) });
                }}
              />
              <input
                className="gw-input"
                placeholder="${auth.application_id}"
                value={String(v)}
                onChange={(e) => {
                  const nextEntries = [...entries];
                  nextEntries[idx] = [k, e.target.value];
                  onUpdate({ set_headers: Object.fromEntries(nextEntries) });
                }}
              />
              <button
                type="button"
                className="gw-btn sm"
                onClick={() => {
                  const nextEntries = entries.filter((_, i) => i !== idx);
                  onUpdate({ set_headers: Object.fromEntries(nextEntries) });
                }}
              >
                ×
              </button>
            </div>
          ))}
          <button
            type="button"
            className="gw-btn sm"
            onClick={() =>
              onUpdate({
                set_headers: { ...setHeadersObj, [`X-Custom-${entries.length + 1}`]: "" },
              })
            }
          >
            + Add Header
          </button>
        </div>
        <div className="gw-field">
          <label className="gw-label-with-help">
            Strip Request Headers (comma-separated)
            <HelpTooltip fieldKey="strip_headers" guidedMode={guidedMode} />
          </label>
          <input
            className="gw-input"
            placeholder="X-Internal-Secret, Cookie"
            value={stripList}
            onChange={(e) =>
              onUpdate({
                strip_headers: e.target.value
                  .split(",")
                  .map((s) => s.trim())
                  .filter(Boolean),
              })
            }
          />
        </div>
      </>
    );
  }

  if (stage === 5) {
    const upstreams = Array.isArray(config.upstreams)
      ? (config.upstreams as Array<{ url: string; weight?: number }>)
      : [{ url: String(config.upstream_url ?? DEFAULT_UPSTREAM_URL), weight: 1 }];

    return (
      <>
        <div className="gw-field">
          <label className="gw-label-with-help">
            Routing Strategy
            <HelpTooltip fieldKey="routing_strategy" guidedMode={guidedMode} />
          </label>
          <select
            className="gw-select"
            value={String(config.strategy ?? "STRAIGHT_THROUGH")}
            onChange={(e) => onUpdate({ strategy: e.target.value })}
          >
            <option value="STRAIGHT_THROUGH">STRAIGHT_THROUGH</option>
            <option value="LOAD_BALANCER">LOAD_BALANCER</option>
            <option value="CONDITIONAL">CONDITIONAL</option>
            <option value="DYNAMIC">DYNAMIC</option>
          </select>
        </div>

        {String(config.strategy ?? "STRAIGHT_THROUGH") === "LOAD_BALANCER" && (
          <div className="gw-field">
            <label>Load Balancer Algorithm</label>
            <select
              className="gw-select"
              value={String(config.algorithm ?? "WEIGHTED_ROUND_ROBIN")}
              onChange={(e) => onUpdate({ algorithm: e.target.value })}
            >
              <option value="ROUND_ROBIN">ROUND_ROBIN</option>
              <option value="WEIGHTED_ROUND_ROBIN">WEIGHTED_ROUND_ROBIN</option>
              <option value="LEAST_CONN">LEAST_CONN</option>
            </select>
          </div>
        )}

        <div className="gw-grid-2" style={{ gap: "8px" }}>
          <div className="gw-field">
            <label>Connect Timeout (ms)</label>
            <input
              type="number"
              className="gw-input"
              value={Number(config.connect_timeout_ms ?? 2000)}
              onChange={(e) => onUpdate({ connect_timeout_ms: Number(e.target.value) })}
            />
          </div>
          <div className="gw-field">
            <label>Read Timeout (ms)</label>
            <input
              type="number"
              className="gw-input"
              value={Number(config.read_timeout_ms ?? 5000)}
              onChange={(e) => onUpdate({ read_timeout_ms: Number(e.target.value) })}
            />
          </div>
        </div>

        <div className="gw-field">
          <label className="gw-label-with-help">
            Strip Prefix
            <HelpTooltip fieldKey="strip_prefix" guidedMode={guidedMode} />
          </label>
          <input
            className="gw-input"
            placeholder="/v1"
            value={String(config.strip_prefix ?? "")}
            onChange={(e) => onUpdate({ strip_prefix: e.target.value })}
          />
        </div>

        <div className="gw-field">
          <label className="gw-label-with-help">
            Upstreams (URL & Weight; supports {"${alias.NAME}"})
            <HelpTooltip fieldKey="upstreams" guidedMode={guidedMode} />
          </label>
          {upstreams.map((u, idx) => (
            <div key={idx} className="gw-kv-row" style={{ gridTemplateColumns: "1fr 64px auto" }}>
              <input
                className="gw-input"
                placeholder={DEFAULT_UPSTREAM_URL}
                value={u.url ?? ""}
                onChange={(e) => {
                  const next = upstreams.map((item, i) =>
                    i === idx ? { ...item, url: e.target.value } : item
                  );
                  onUpdate({ upstreams: next });
                }}
              />
              <input
                type="number"
                min={1}
                className="gw-input"
                value={u.weight ?? 1}
                onChange={(e) => {
                  const next = upstreams.map((item, i) =>
                    i === idx ? { ...item, weight: Number(e.target.value) } : item
                  );
                  onUpdate({ upstreams: next });
                }}
              />
              <button
                type="button"
                className="gw-btn sm"
                disabled={upstreams.length <= 1}
                onClick={() =>
                  onUpdate({ upstreams: upstreams.filter((_, i) => i !== idx) })
                }
              >
                ×
              </button>
            </div>
          ))}
          <button
            type="button"
            className="gw-btn sm"
            onClick={() =>
              onUpdate({
                upstreams: [...upstreams, { url: DEFAULT_UPSTREAM_URL, weight: 1 }],
              })
            }
          >
            + Add Upstream
          </button>
        </div>
      </>
    );
  }

  if (stage === 6) {
    const rateLimits = Array.isArray(config.rate_limits)
      ? (config.rate_limits as Array<{ key_by: string; limit: number; window_secs: number }>)
      : [];
    const primaryLimit = rateLimits[0] ?? { key_by: "APPLICATION", limit: 120, window_secs: 60 };
    const cacheCfg =
      config.cache && typeof config.cache === "object"
        ? (config.cache as { enabled?: boolean; ttl_secs?: number })
        : { enabled: false, ttl_secs: 30 };
    const logCfg =
      config.log_invocation && typeof config.log_invocation === "object"
        ? (config.log_invocation as { enabled?: boolean; mask_fields?: string[] })
        : { enabled: true, mask_fields: [] };

    return (
      <>
        <div className="gw-field">
          <label className="gw-label-with-help">
            Rate Limit Key By
            <HelpTooltip fieldKey="rate_limits" guidedMode={guidedMode} />
          </label>
          <select
            className="gw-select"
            value={primaryLimit.key_by}
            onChange={(e) =>
              onUpdate({
                rate_limits: [{ ...primaryLimit, key_by: e.target.value }],
              })
            }
          >
            <option value="APPLICATION">APPLICATION</option>
            <option value="IP">IP</option>
            <option value="GLOBAL">GLOBAL</option>
          </select>
        </div>
        <div className="gw-grid-2" style={{ gap: "8px" }}>
          <div className="gw-field">
            <label>Limit (Requests)</label>
            <input
              type="number"
              className="gw-input"
              value={primaryLimit.limit}
              onChange={(e) =>
                onUpdate({
                  rate_limits: [{ ...primaryLimit, limit: Number(e.target.value) }],
                })
              }
            />
          </div>
          <div className="gw-field">
            <label>Window (secs)</label>
            <input
              type="number"
              className="gw-input"
              value={primaryLimit.window_secs}
              onChange={(e) =>
                onUpdate({
                  rate_limits: [{ ...primaryLimit, window_secs: Number(e.target.value) }],
                })
              }
            />
          </div>
        </div>
        <div className="gw-toggle-row">
          <span className="gw-toggle-row-label gw-label-with-help">
            Service Result Cache (GET)
            <HelpTooltip fieldKey="cache" guidedMode={guidedMode} />
          </span>
          <button
            type="button"
            className={`gw-switch blue ${Boolean(cacheCfg.enabled) ? "on" : ""}`}
            onClick={() =>
              onUpdate({ cache: { ...cacheCfg, enabled: !Boolean(cacheCfg.enabled) } })
            }
          >
            <span className="gw-switch-thumb" />
          </button>
        </div>
        {cacheCfg.enabled && (
          <div className="gw-field">
            <label>Cache TTL (seconds)</label>
            <input
              type="number"
              className="gw-input"
              value={Number(cacheCfg.ttl_secs ?? 30)}
              onChange={(e) =>
                onUpdate({ cache: { ...cacheCfg, ttl_secs: Number(e.target.value) } })
              }
            />
          </div>
        )}
        <div className="gw-toggle-row">
          <span className="gw-toggle-row-label">Log Invocation</span>
          <button
            type="button"
            className={`gw-switch blue ${logCfg.enabled !== false ? "on" : ""}`}
            onClick={() =>
              onUpdate({
                log_invocation: { ...logCfg, enabled: !(logCfg.enabled !== false) },
              })
            }
          >
            <span className="gw-switch-thumb" />
          </button>
        </div>
      </>
    );
  }

  if (stage === 7) {
    const corsCfg =
      config.cors && typeof config.cors === "object"
        ? (config.cors as { allow_origins?: string[]; allow_methods?: string[] })
        : { allow_origins: ["*"], allow_methods: ["GET", "POST"] };
    const stripHeaders = Array.isArray(config.strip_headers)
      ? config.strip_headers.map(String).join(", ")
      : "Server, X-Powered-By";
    return (
      <>
        <div className="gw-field">
          <label className="gw-label-with-help">
            CORS Allow Origins (comma-separated)
            <HelpTooltip fieldKey="cors" guidedMode={guidedMode} />
          </label>
          <input
            className="gw-input"
            value={(corsCfg.allow_origins ?? ["*"]).join(", ")}
            onChange={(e) =>
              onUpdate({
                cors: {
                  ...corsCfg,
                  allow_origins: e.target.value
                    .split(",")
                    .map((s) => s.trim())
                    .filter(Boolean),
                },
              })
            }
          />
        </div>
        <div className="gw-field">
          <label>CORS Allow Methods (comma-separated)</label>
          <input
            className="gw-input"
            value={(corsCfg.allow_methods ?? ["GET", "POST"]).join(", ")}
            onChange={(e) =>
              onUpdate({
                cors: {
                  ...corsCfg,
                  allow_methods: e.target.value
                    .split(",")
                    .map((s) => s.trim().toUpperCase())
                    .filter(Boolean),
                },
              })
            }
          />
        </div>
        <div className="gw-field">
          <label>Strip Response Headers</label>
          <input
            className="gw-input"
            value={stripHeaders}
            onChange={(e) =>
              onUpdate({
                strip_headers: e.target.value
                  .split(",")
                  .map((s) => s.trim())
                  .filter(Boolean),
              })
            }
          />
        </div>
      </>
    );
  }

  return (
    <>
      <div className="gw-field">
        <label>Error Payload Format</label>
        <input className="gw-input" value="RFC7807 (application/problem+json)" disabled />
      </div>
      <div className="gw-toggle-row">
        <div>
          <div className="gw-toggle-row-label gw-label-with-help">
            Hide Upstream Details
            <HelpTooltip fieldKey="hide_upstream_details" guidedMode={guidedMode} />
          </div>
          <div className="gw-field-hint">
            Strip stack traces and internal upstream host/IPs from error responses
          </div>
        </div>
        <button
          type="button"
          className={`gw-switch blue ${config.hide_upstream_details !== false ? "on" : ""}`}
          onClick={() =>
            onUpdate({
              hide_upstream_details: !(config.hide_upstream_details !== false),
            })
          }
        >
          <span className="gw-switch-thumb" />
        </button>
      </div>
    </>
  );
}
