"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Play, Sparkles, Wrench } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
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
import { AlertIcon, CheckCircleIcon } from "../icons";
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
} from "../types";
import { InspectorPanel } from "./InspectorPanel";
import { PipelineFlowBoard } from "./PipelineFlowBoard";
import { StageSettingsPanel } from "./StageSettingsPanel";
import { TargetContextCard } from "./TargetContextCard";
import {
  SCOPE_RANK,
  cleanStage3ConfigForSave,
  computeStageOverrideStatus,
  defaultScopeForTarget,
  hydrateStageDraftConfig,
  matchesTarget,
  resolveScopeId,
  type StageOverrideStatus,
} from "./utils";

export interface PolicyDesignerProps {
  env: EnvName;
  apis: ApiRecord[];
  routes: RouteRecord[];
  policies: PolicyRecord[];
  apps: ApplicationRecord[];
  target: DesignerTarget;
  focusStage?: { stage: number; token: number } | null;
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
  onChangeTarget?: (target: DesignerTarget) => void;
  onOpenConsumers?: () => void;
  onOpenPlayground?: (route: RouteRecord | null) => void;
}

export default function PolicyDesigner({
  env,
  apis,
  routes,
  policies,
  apps,
  target,
  focusStage,
  preview,
  latestSnapshot,
  guidedMode = true,
  busy,
  onSavePolicy,
  onTogglePolicy,
  onDeletePolicy,
  onRefreshPreview,
  onChangeTarget,
  onOpenConsumers,
  onOpenPlayground,
}: PolicyDesignerProps) {
  const conflictCount = preview ? (preview.valid ? 0 : preview.errors.length) : 0;
  const quickFixes = useMemo(
    () => (preview && !preview.valid ? detectQuickFixes(preview.errors) : []),
    [preview]
  );
  const firstConflictStage = quickFixes[0]?.stage ?? (conflictCount > 0 ? 5 : null);
  const conflictStageSet = useMemo(() => {
    const set = new Set<number>();
    for (const fix of quickFixes) {
      set.add(fix.stage);
    }
    return set;
  }, [quickFixes]);

  const [selectedStage, setSelectedStage] = useState<number>(
    () => focusStage?.stage ?? firstConflictStage ?? 3
  );
  const [pendingSwitchTarget, setPendingSwitchTarget] = useState<number | null>(null);

  useEffect(() => {
    if (!focusStage) return;
    setSelectedStage(focusStage.stage);
    setPendingSwitchTarget(null);
  }, [focusStage]);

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

  const stageOverrideMap = useMemo(() => {
    const map = new Map<number, StageOverrideStatus>();
    for (const def of STAGE_DEFINITIONS) {
      map.set(
        def.stage,
        computeStageOverrideStatus({
          stage: def.stage,
          target,
          policies,
          apis,
          routes,
        })
      );
    }
    return map;
  }, [apis, policies, routes, target]);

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
    () => (target.kind === "ROUTE" ? routes.find((r) => r.id === target.routeId) ?? null : null),
    [routes, target]
  );

  const targetSummaryLabel = useMemo(() => {
    if (target.kind === "GLOBAL") {
      return `Global (all ${apis.length} APIs · ${routes.length} routes)`;
    }
    if (target.kind === "API") {
      const api = apis.find((a) => a.id === target.apiId);
      return api ? `API · ${api.name} (${api.basePath})` : "API";
    }
    if (activeRouteObj) {
      return `${activeRouteObj.method} ${activeRouteObj.pathPattern}`;
    }
    return "Route";
  }, [activeRouteObj, apis, routes.length, target]);

  const initialRecord = activeStageInfo?.primaryRecord ?? null;
  const initialHydratedConfig = hydrateStageDraftConfig(
    selectedStage,
    activeStageDef.defaultConfig,
    initialRecord?.configJson
  );
  const initialSerializedConfig = JSON.stringify(initialHydratedConfig, null, 2);
  const initialFallbackScope = defaultScopeForTarget(selectedStage, target);
  const initialResolvedScope: PolicyScopeType =
    initialRecord?.scopeType ??
    (initialFallbackScope.scopeType === "API" && target.kind === "ROUTE"
      ? "METHOD"
      : initialFallbackScope.scopeType);

  const [editPolicyId, setEditPolicyId] = useState<string | undefined>(initialRecord?.id);
  const [editScopeType, setEditScopeType] = useState<PolicyScopeType>(initialResolvedScope);
  const [editEnabled, setEditEnabled] = useState<boolean>(initialRecord?.enabled ?? true);
  const [editPriority, setEditPriority] = useState<number>(initialRecord?.priority ?? 0);
  const [draftConfig, setDraftConfig] = useState<Record<string, unknown>>(initialHydratedConfig);
  const [rawJsonText, setRawJsonText] = useState<string>(initialSerializedConfig);
  const [rawJsonError, setRawJsonError] = useState<string | null>(null);
  const [baselineSnapshot, setBaselineSnapshot] = useState<{
    scopeType: PolicyScopeType;
    enabled: boolean;
    priority: number;
    json: string;
  }>({
    scopeType: initialResolvedScope,
    enabled: initialRecord?.enabled ?? true,
    priority: initialRecord?.priority ?? 0,
    json: initialSerializedConfig,
  });

  const liveStageConfigs = useMemo(() => {
    const map: Record<number, Record<string, unknown> | null> = {};
    for (const def of STAGE_DEFINITIONS) {
      if (selectedStage === def.stage) {
        map[def.stage] = draftConfig;
      } else {
        map[def.stage] = stageSummaryMap.get(def.stage)?.enabledWinning?.configJson ?? null;
      }
    }
    return map;
  }, [draftConfig, selectedStage, stageSummaryMap]);

  const targetIdentityKey =
    target.kind === "GLOBAL"
      ? "GLOBAL"
      : target.kind === "API"
        ? `API:${target.apiId}`
        : `ROUTE:${target.routeId}`;
  const lastTargetRef = useRef<string>(targetIdentityKey);
  const autoSelectedConflictKeyRef = useRef<string | null>(
    firstConflictStage !== null ? `${targetIdentityKey}:${firstConflictStage}` : null
  );

  useEffect(() => {
    if (lastTargetRef.current !== targetIdentityKey) {
      lastTargetRef.current = targetIdentityKey;
      if (firstConflictStage !== null) {
        setSelectedStage(firstConflictStage);
      }
      setPendingSwitchTarget(null);
      autoSelectedConflictKeyRef.current =
        firstConflictStage !== null ? `${targetIdentityKey}:${firstConflictStage}` : null;
      return;
    }
    if (firstConflictStage !== null) {
      const conflictKey = `${targetIdentityKey}:${firstConflictStage}`;
      if (autoSelectedConflictKeyRef.current !== conflictKey) {
        autoSelectedConflictKeyRef.current = conflictKey;
        setSelectedStage(firstConflictStage);
      }
    }
  }, [firstConflictStage, targetIdentityKey]);

  useEffect(() => {
    const stageDef =
      STAGE_DEFINITIONS.find((s) => s.stage === selectedStage) ?? STAGE_DEFINITIONS[2];
    const info = stageSummaryMap.get(selectedStage);
    const record = info?.primaryRecord ?? null;
    if (record) {
      const merged = hydrateStageDraftConfig(
        selectedStage,
        stageDef.defaultConfig,
        record.configJson
      );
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
      const hydratedDefault = hydrateStageDraftConfig(selectedStage, stageDef.defaultConfig);
      const serialized = JSON.stringify(hydratedDefault, null, 2);
      setEditPolicyId(undefined);
      setEditScopeType(resolvedScope);
      setEditEnabled(true);
      setEditPriority(0);
      setDraftConfig(hydratedDefault);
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
  }, [selectedStage, stageSummaryMap, target]);

  const currentSerializedConfig = rawJsonMode
    ? rawJsonText
    : JSON.stringify(draftConfig, null, 2);

  const isDirty =
    editScopeType !== baselineSnapshot.scopeType ||
    editEnabled !== baselineSnapshot.enabled ||
    editPriority !== baselineSnapshot.priority ||
    currentSerializedConfig !== baselineSnapshot.json;

  function requestStageSelect(stageNum: number) {
    if (stageNum === selectedStage) return;
    if (isDirty) {
      setPendingSwitchTarget(stageNum);
      return;
    }
    setPendingSwitchTarget(null);
    setSelectedStage(stageNum);
  }

  function confirmDiscardAndSwitch() {
    if (pendingSwitchTarget === null) return;
    const goal = pendingSwitchTarget;
    setPendingSwitchTarget(null);
    setRawJsonError(null);
    setSelectedStage(goal);
  }

  const pendingExampleRef = useRef<{ stage: number; configJson: Record<string, unknown> } | null>(
    null
  );

  useEffect(() => {
    if (pendingExampleRef.current && selectedStage === pendingExampleRef.current.stage) {
      const { configJson } = pendingExampleRef.current;
      pendingExampleRef.current = null;
      const serialized = JSON.stringify(configJson, null, 2);
      setDraftConfig(configJson);
      setRawJsonText(serialized);
      setRawJsonMode(false);
      setEditEnabled(true);
    }
  }, [selectedStage]);

  function handleApplySafeExample(guide: StagePolicyGuide) {
    const cloned = JSON.parse(JSON.stringify(guide.safeExample.configJson)) as Record<
      string,
      unknown
    >;
    if (selectedStage === guide.stage) {
      setDraftConfig(cloned);
      setRawJsonText(JSON.stringify(cloned, null, 2));
      setRawJsonMode(false);
      setEditEnabled(true);
    } else {
      pendingExampleRef.current = { stage: guide.stage, configJson: cloned };
      setPendingSwitchTarget(null);
      setSelectedStage(guide.stage);
    }
    setAppliedGuideNotice(
      `Applied Stage ${guide.stage} safe example to draft — review and click Save Changes.`
    );
    setTimeout(() => setAppliedGuideNotice(null), 4000);
  }

  function updateDraft(patch: Record<string, unknown>) {
    setDraftConfig((prev) => {
      const next: Record<string, unknown> = { ...prev };
      for (const [k, v] of Object.entries(patch)) {
        if (v === undefined) {
          delete next[k];
        } else {
          next[k] = v;
        }
      }
      setRawJsonText(JSON.stringify(next, null, 2));
      return next;
    });
  }

  function replaceDraft(nextConfig: Record<string, unknown>) {
    setDraftConfig(nextConfig);
    setRawJsonText(JSON.stringify(nextConfig, null, 2));
  }

  function handleToggleRawJson() {
    if (rawJsonMode) {
      try {
        const parsed = JSON.parse(rawJsonText) as unknown;
        if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
          setRawJsonError("Policy config must be a JSON object");
          return;
        }
        setDraftConfig(parsed as Record<string, unknown>);
        setRawJsonError(null);
        setRawJsonMode(false);
      } catch (err) {
        setRawJsonError(err instanceof Error ? err.message : "Invalid JSON");
      }
    } else {
      setRawJsonText(JSON.stringify(draftConfig, null, 2));
      setRawJsonError(null);
      setRawJsonMode(true);
    }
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
      const merged = hydrateStageDraftConfig(
        selectedStage,
        activeStageDef.defaultConfig,
        existingForScope.configJson
      );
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
      const merged = hydrateStageDraftConfig(
        selectedStage,
        activeStageDef.defaultConfig,
        record.configJson
      );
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
      const hydratedDefault = hydrateStageDraftConfig(selectedStage, activeStageDef.defaultConfig);
      const serialized = JSON.stringify(hydratedDefault, null, 2);
      setEditPolicyId(undefined);
      setEditScopeType(resolvedScope);
      setEditEnabled(true);
      setEditPriority(0);
      setDraftConfig(hydratedDefault);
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
    let finalConfig = draftConfig;
    if (rawJsonMode) {
      try {
        finalConfig = JSON.parse(rawJsonText) as Record<string, unknown>;
        setRawJsonError(null);
      } catch (err) {
        setRawJsonError(err instanceof Error ? err.message : "Invalid JSON");
        return;
      }
    } else if (selectedStage === 3) {
      finalConfig = cleanStage3ConfigForSave(draftConfig);
      setDraftConfig(finalConfig);
      setRawJsonText(JSON.stringify(finalConfig, null, 2));
    }
    const scopeId = resolveScopeId(editScopeType, target, routes, apis);
    await onSavePolicy({
      existingId: editPolicyId,
      scopeType: editScopeType,
      scopeId,
      stage: selectedStage,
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
        setSelectedStage(3);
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
        setSelectedStage(5);
      } else if (fix.kind === "RESOLVE_ROUTING_CONFLICT" && route) {
        const toDisable = findDuplicateRoutingPolicies(route, policies);
        for (const pol of toDisable) {
          await onTogglePolicy(pol);
        }
        setSelectedStage(5);
      }
      setPendingSwitchTarget(null);
      await onRefreshPreview();
    } finally {
      setApplyingFixId(null);
    }
  }

  const pipelineNodes = useMemo(
    () =>
      STAGE_DEFINITIONS.map((def) => {
        const info = stageSummaryMap.get(def.stage);
        return {
          def,
          activeRec: info?.enabledWinning ?? null,
          anyRec: info?.primaryRecord ?? null,
          liveConfig: liveStageConfigs[def.stage] ?? null,
          overrideStatus: stageOverrideMap.get(def.stage),
          hasConflict: conflictStageSet.has(def.stage),
        };
      }),
    [conflictStageSet, liveStageConfigs, stageOverrideMap, stageSummaryMap]
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-6">
      {/* Top Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex flex-col gap-1">
          <h1 className="text-xl font-semibold tracking-tight text-foreground">
            API Gateway Policy Designer
          </h1>
          <p className="text-xs text-muted-foreground">
            Trace incoming traffic from Input to Output across 8 stages and configure each step
            below.
          </p>
        </div>
        <div className="flex items-center gap-2">
          {onOpenPlayground && (
            <Button
              type="button"
              variant="outline"
              size="sm"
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
              <Play className="size-3.5" aria-hidden="true" />
              <span>Try It</span>
            </Button>
          )}
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => void onRefreshPreview()}
                className={cn(
                  conflictCount === 0
                    ? "border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100 hover:text-emerald-800"
                    : "border-red-200 bg-red-50 text-red-700 hover:bg-red-100 hover:text-red-800"
                )}
              >
                {conflictCount === 0 ? <CheckCircleIcon /> : <AlertIcon />}
                <span>
                  {conflictCount === 0
                    ? "Valid - 0 Conflicts"
                    : `${conflictCount} Conflict${conflictCount > 1 ? "s" : ""}`}
                </span>
              </Button>
            </TooltipTrigger>
            <TooltipContent>Click to re-validate policy compilation</TooltipContent>
          </Tooltip>
        </div>
      </div>

      {/* Active Target Context & Scope Switcher */}
      <TargetContextCard
        env={env}
        apis={apis}
        routes={routes}
        policies={policies}
        target={target}
        onChangeTarget={onChangeTarget}
        onOpenConsumers={onOpenConsumers}
      />

      {/* 1-Click Presets */}
      <div
        className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-muted/40 px-3 py-2"
        aria-label="1-Click Policy Presets"
      >
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
          <Sparkles className="size-3.5 text-foreground" aria-hidden="true" />
          <span>1-Click Presets:</span>
        </span>
        <div className="flex flex-wrap items-center gap-1.5">
          {POLICY_PRESETS.map((preset) => (
            <Tooltip key={preset.id}>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  className="bg-background"
                  disabled={
                    busy ||
                    Boolean(applyingPresetId) ||
                    (apis.length === 0 && routes.length === 0)
                  }
                  onClick={() => void handleApplyPreset(preset)}
                >
                  {applyingPresetId === preset.id ? "Applying..." : preset.name}
                </Button>
              </TooltipTrigger>
              <TooltipContent>{preset.summary}</TooltipContent>
            </Tooltip>
          ))}
        </div>
      </div>

      {/* Conflicts & Quick Fixes */}
      {conflictCount > 0 && preview && (
        <Alert variant="destructive">
          <AlertIcon />
          <AlertTitle>Policy Compiler Validation ({env}):</AlertTitle>
          <AlertDescription className="mt-1 flex flex-col gap-2">
            <ul className="list-disc space-y-1 pl-4">
              {preview.errors.map((err, i) => (
                <li key={i}>{err}</li>
              ))}
            </ul>
            {quickFixes.length > 0 && (
              <div className="flex flex-wrap gap-2 pt-1">
                {quickFixes.map((fix) => (
                  <Button
                    key={fix.id}
                    type="button"
                    size="xs"
                    variant="outline"
                    className="border-red-300 bg-background text-red-800 hover:bg-red-50"
                    disabled={busy || Boolean(applyingFixId)}
                    onClick={() => void handleRunQuickFix(fix)}
                  >
                    <Wrench className="size-3" aria-hidden="true" />
                    <span>
                      {applyingFixId === fix.id ? "Fixing..." : `Quick Fix: ${fix.label}`}
                    </span>
                  </Button>
                ))}
              </div>
            )}
          </AlertDescription>
        </Alert>
      )}

      {/* Horizontal 8-Stage Node-Graph Flow Board (Input Left -> Output Right) */}
      <PipelineFlowBoard
        stages={pipelineNodes}
        selectedStage={selectedStage}
        isDirty={isDirty}
        onSelectStage={requestStageSelect}
      />

      {/* Below Flow Board: Always-Visible Split Workbench (Form Left + Height-Matched Guide/Inspector Right) */}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-12 xl:items-stretch">
        <div className="min-w-0 xl:col-span-7 2xl:col-span-8">
          <StageSettingsPanel
            def={activeStageDef}
            target={target}
            activeRec={activeStageInfo?.enabledWinning ?? null}
            anyRec={activeStageInfo?.primaryRecord ?? null}
            overrideStatus={stageOverrideMap.get(activeStageDef.stage)}
            onJumpToTarget={onChangeTarget}
            isDirty={isDirty}
            pendingSwitchTarget={pendingSwitchTarget}
            editPolicyId={editPolicyId}
            editScopeType={editScopeType}
            editEnabled={editEnabled}
            editPriority={editPriority}
            rawJsonMode={rawJsonMode}
            rawJsonText={rawJsonText}
            rawJsonError={rawJsonError}
            draftConfig={draftConfig}
            apis={apis}
            routes={routes}
            apps={apps}
            guidedMode={guidedMode}
            busy={busy}
            onSelectStage={requestStageSelect}
            onCancelPendingSwitch={() => setPendingSwitchTarget(null)}
            onConfirmDiscardAndSwitch={confirmDiscardAndSwitch}
            onScopeSwitch={handleScopeSwitchInInspector}
            onToggleRawJson={handleToggleRawJson}
            onRawJsonChange={(text) => {
              setRawJsonText(text);
              setRawJsonError(null);
            }}
            onPriorityChange={setEditPriority}
            onUpdateDraft={updateDraft}
            onReplaceDraft={replaceDraft}
            onEditEnabledChange={setEditEnabled}
            onDeletePolicy={onDeletePolicy}
            onCancelInspector={handleCancelInspector}
            onSaveInspector={handleSaveInspector}
          />
        </div>

        <div className="min-w-0 xl:relative xl:col-span-5 2xl:col-span-4">
          <div className="h-full xl:absolute xl:inset-0">
            <InspectorPanel
              env={env}
              targetSummary={targetSummaryLabel}
              inspectorTab={inspectorTab}
              onTabChange={setInspectorTab}
              selectedStage={selectedStage}
              onSelectGuideStage={requestStageSelect}
              activeStageGuide={activeStageGuide}
              configuredStagesList={configuredStagesList}
              matchingPoliciesForStage={activeStageInfo?.allMatching ?? []}
              liveStageConfigs={liveStageConfigs}
              activeRouteObj={activeRouteObj}
              effectivePreviewData={effectivePreviewData}
              preview={preview}
              latestSnapshot={latestSnapshot}
              diffSummary={diffSummary}
              guidedMode={guidedMode}
              busy={busy}
              appliedGuideNotice={appliedGuideNotice}
              onApplySafeExample={handleApplySafeExample}
            />
          </div>
        </div>
      </div>
    </div>
  );
}
