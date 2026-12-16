"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, Wrench } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import {
  computeJsonLineDiff,
  detectQuickFixes,
  extractEffectiveSliceForTarget,
  findDuplicateRoutingPolicies,
  type PolicyPreset,
  type QuickFixSuggestion,
} from "@/lib/policy-designer-helpers";
import { getStageGuide, type StagePolicyGuide } from "@/lib/policy-guides";
import { AlertIcon } from "../icons";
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
  hydrateStageDraftConfig,
  matchesTarget,
  type StageOverrideStatus,
} from "./utils";

export interface PolicyFlowUpsertItem {
  existingId?: string;
  scopeType: PolicyScopeType;
  scopeId: string | null;
  stage: number;
  policyType: string;
  configJson: Record<string, unknown>;
  enabled: boolean;
  priority: number;
}

export interface PolicyFlowSaveBatch {
  upserts: PolicyFlowUpsertItem[];
  deletes: string[];
}

interface StageDraftEntry {
  existingId?: string;
  hasOwnPolicy: boolean;
  enabled: boolean;
  priority: number;
  config: Record<string, unknown>;
  rawJsonText: string;
  rawJsonError: string | null;
  dirty: boolean;
  markedForDelete: boolean;
}

export interface PolicyDesignerProps {
  env: EnvName;
  apis: ApiRecord[];
  routes: RouteRecord[];
  policies: PolicyRecord[];
  apps: ApplicationRecord[];
  target: DesignerTarget;
  embedded?: boolean;
  focusStage?: { stage: number; token: number } | null;
  preview: PreviewResult | null;
  latestSnapshot?: SnapshotRecord | null;
  guidedMode?: boolean;
  busy: boolean;
  onSavePolicy: (params: PolicyFlowUpsertItem) => Promise<void>;
  onSaveFlow?: (batch: PolicyFlowSaveBatch) => Promise<void>;
  onTogglePolicy: (policy: PolicyRecord) => Promise<void>;
  onDeletePolicy: (policyId: string) => Promise<void>;
  onRefreshPreview: () => Promise<void>;
  onChangeTarget?: (target: DesignerTarget) => void;
  onOpenConsumers?: () => void;
  onOpenPlayground?: (route: RouteRecord | null) => void;
  onDirtyChange?: (dirty: boolean) => void;
}

function findExactPolicyForTarget(
  stage: number,
  target: DesignerTarget,
  policies: PolicyRecord[],
  routes: RouteRecord[]
): PolicyRecord | null {
  if (target.kind === "API") {
    return (
      policies.find(
        (p) => p.stage === stage && p.scopeType === "API" && p.scopeId === target.apiId
      ) ?? null
    );
  }
  const route = routes.find((r) => r.id === target.routeId);
  if (!route) return null;
  return (
    policies.find(
      (p) =>
        p.stage === stage &&
        p.scopeType === "METHOD" &&
        (p.scopeId === route.id ||
          p.scopeId === `${route.method.toUpperCase()}:${route.pathPattern}`)
    ) ?? null
  );
}

function buildBaselineDrafts(
  target: DesignerTarget,
  policies: PolicyRecord[],
  routes: RouteRecord[],
  stageSummaryMap: Map<
    number,
    {
      allMatching: PolicyRecord[];
      enabledWinning: PolicyRecord | null;
      primaryRecord: PolicyRecord | null;
    }
  >
): Record<number, StageDraftEntry> {
  const drafts: Record<number, StageDraftEntry> = {};
  for (const def of STAGE_DEFINITIONS) {
    const exactRecord = findExactPolicyForTarget(def.stage, target, policies, routes);
    const inheritedRecord = !exactRecord
      ? stageSummaryMap.get(def.stage)?.primaryRecord ?? null
      : null;
    const seedRecord = exactRecord ?? inheritedRecord;
    const hydrated = hydrateStageDraftConfig(
      def.stage,
      def.defaultConfig,
      seedRecord?.configJson
    );
    const serialized = JSON.stringify(hydrated, null, 2);
    drafts[def.stage] = {
      existingId: exactRecord?.id,
      hasOwnPolicy: Boolean(exactRecord),
      enabled: exactRecord ? exactRecord.enabled : inheritedRecord ? inheritedRecord.enabled : false,
      priority: exactRecord?.priority ?? 0,
      config: hydrated,
      rawJsonText: serialized,
      rawJsonError: null,
      dirty: false,
      markedForDelete: false,
    };
  }
  return drafts;
}

export default function PolicyDesigner({
  env,
  apis,
  routes,
  policies,
  apps,
  target,
  embedded = false,
  focusStage,
  preview,
  latestSnapshot,
  guidedMode = true,
  busy,
  onSavePolicy,
  onSaveFlow,
  onTogglePolicy,
  onDeletePolicy,
  onRefreshPreview,
  onChangeTarget,
  onOpenConsumers,
  onOpenPlayground,
  onDirtyChange,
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
  const [inspectorTab, setInspectorTab] = useState<"guide" | "effective" | "diff">(() =>
    guidedMode ? "guide" : "effective"
  );
  const [rawJsonMode, setRawJsonMode] = useState(false);
  const [savingFlow, setSavingFlow] = useState(false);
  const [applyingFixId, setApplyingFixId] = useState<string | null>(null);
  const [appliedGuideNotice, setAppliedGuideNotice] = useState<string | null>(null);
  const [presetNotice, setPresetNotice] = useState<string | null>(null);
  const [pendingTargetChange, setPendingTargetChange] = useState<DesignerTarget | null>(null);

  useEffect(() => {
    if (!focusStage) return;
    setSelectedStage(focusStage.stage);
  }, [focusStage]);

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

  const baselineDrafts = useMemo(
    () => buildBaselineDrafts(target, policies, routes, stageSummaryMap),
    [policies, routes, stageSummaryMap, target]
  );

  const [stageDrafts, setStageDrafts] = useState<Record<number, StageDraftEntry>>(baselineDrafts);

  const targetIdentityKey =
    target.kind === "API" ? `API:${target.apiId}` : `ROUTE:${target.routeId}`;
  const lastTargetRef = useRef<string>(targetIdentityKey);
  const autoSelectedConflictKeyRef = useRef<string | null>(
    firstConflictStage !== null ? `${targetIdentityKey}:${firstConflictStage}` : null
  );

  // Reset unified flow drafts whenever saved policies or target changes
  useEffect(() => {
    setStageDrafts(baselineDrafts);
    setRawJsonMode(false);
    setPendingTargetChange(null);
  }, [baselineDrafts]);

  useEffect(() => {
    if (lastTargetRef.current !== targetIdentityKey) {
      lastTargetRef.current = targetIdentityKey;
      if (firstConflictStage !== null) {
        setSelectedStage(firstConflictStage);
      }
      setPresetNotice(null);
      setAppliedGuideNotice(null);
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

  const dirtyStageNumbers = useMemo(
    () =>
      STAGE_DEFINITIONS.filter((def) => stageDrafts[def.stage]?.dirty).map((def) => def.stage),
    [stageDrafts]
  );
  const hasUnsavedChanges = dirtyStageNumbers.length > 0;

  useEffect(() => {
    onDirtyChange?.(hasUnsavedChanges);
  }, [hasUnsavedChanges, onDirtyChange]);

  const activeStageDef =
    STAGE_DEFINITIONS.find((s) => s.stage === selectedStage) ?? STAGE_DEFINITIONS[2];
  const activeStageGuide = useMemo(() => getStageGuide(selectedStage), [selectedStage]);
  const activeStageInfo = stageSummaryMap.get(selectedStage);
  const activeDraft = stageDrafts[selectedStage] ?? baselineDrafts[selectedStage];

  const targetScopeType: PolicyScopeType = target.kind === "API" ? "API" : "METHOD";
  const targetScopeId: string = target.kind === "API" ? target.apiId : target.routeId;

  const activeRouteObj = useMemo(
    () => (target.kind === "ROUTE" ? routes.find((r) => r.id === target.routeId) ?? null : null),
    [routes, target]
  );

  const targetSummaryLabel = useMemo(() => {
    if (target.kind === "API") {
      const api = apis.find((a) => a.id === target.apiId);
      return api ? `API · ${api.name} (${api.basePath})` : "API Default";
    }
    if (activeRouteObj) {
      return `${activeRouteObj.method} ${activeRouteObj.pathPattern}`;
    }
    return "Route Override";
  }, [activeRouteObj, apis, target]);

  const handleSelectStage = useCallback(
    (stageNum: number) => {
      if (stageNum === selectedStage) return;
      // If currently in raw JSON mode, try syncing JSON before switching stages
      if (rawJsonMode && activeDraft) {
        try {
          const parsed = JSON.parse(activeDraft.rawJsonText) as unknown;
          if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
            setStageDrafts((prev) => ({
              ...prev,
              [selectedStage]: {
                ...prev[selectedStage],
                config: parsed as Record<string, unknown>,
                rawJsonError: null,
              },
            }));
          }
        } catch {
          // Preserve rawJsonText so the user can fix it when returning or saving
        }
      }
      setRawJsonMode(false);
      setSelectedStage(stageNum);
    },
    [activeDraft, rawJsonMode, selectedStage]
  );

  function requestTargetChange(nextTarget: DesignerTarget) {
    if (!onChangeTarget) return;
    const sameTarget =
      nextTarget.kind === target.kind &&
      ((nextTarget.kind === "API" && target.kind === "API" && nextTarget.apiId === target.apiId) ||
        (nextTarget.kind === "ROUTE" &&
          target.kind === "ROUTE" &&
          nextTarget.routeId === target.routeId));
    if (sameTarget) return;
    if (hasUnsavedChanges) {
      setPendingTargetChange(nextTarget);
      return;
    }
    onChangeTarget(nextTarget);
  }

  function updateDraft(patch: Record<string, unknown>) {
    setStageDrafts((prev) => {
      const curr = prev[selectedStage];
      if (!curr) return prev;
      const nextConfig: Record<string, unknown> = { ...curr.config };
      for (const [k, v] of Object.entries(patch)) {
        if (v === undefined) {
          delete nextConfig[k];
        } else {
          nextConfig[k] = v;
        }
      }
      return {
        ...prev,
        [selectedStage]: {
          ...curr,
          config: nextConfig,
          rawJsonText: JSON.stringify(nextConfig, null, 2),
          rawJsonError: null,
          enabled: !curr.hasOwnPolicy && !curr.dirty ? true : curr.enabled,
          dirty: true,
          markedForDelete: false,
        },
      };
    });
  }

  function replaceDraft(nextConfig: Record<string, unknown>) {
    setStageDrafts((prev) => {
      const curr = prev[selectedStage];
      if (!curr) return prev;
      return {
        ...prev,
        [selectedStage]: {
          ...curr,
          config: nextConfig,
          rawJsonText: JSON.stringify(nextConfig, null, 2),
          rawJsonError: null,
          enabled: !curr.hasOwnPolicy && !curr.dirty ? true : curr.enabled,
          dirty: true,
          markedForDelete: false,
        },
      };
    });
  }

  function handleEditEnabledChange(nextEnabled: boolean) {
    setStageDrafts((prev) => {
      const curr = prev[selectedStage];
      if (!curr) return prev;
      return {
        ...prev,
        [selectedStage]: {
          ...curr,
          enabled: nextEnabled,
          dirty: true,
          markedForDelete: false,
        },
      };
    });
  }

  function handlePriorityChange(nextPriority: number) {
    setStageDrafts((prev) => {
      const curr = prev[selectedStage];
      if (!curr) return prev;
      return {
        ...prev,
        [selectedStage]: {
          ...curr,
          priority: nextPriority,
          dirty: true,
          markedForDelete: false,
        },
      };
    });
  }

  function handleRawJsonChange(text: string) {
    setStageDrafts((prev) => {
      const curr = prev[selectedStage];
      if (!curr) return prev;
      return {
        ...prev,
        [selectedStage]: {
          ...curr,
          rawJsonText: text,
          rawJsonError: null,
          enabled: !curr.hasOwnPolicy && !curr.dirty ? true : curr.enabled,
          dirty: true,
          markedForDelete: false,
        },
      };
    });
  }

  function handleToggleRawJson() {
    if (!activeDraft) return;
    if (rawJsonMode) {
      try {
        const parsed = JSON.parse(activeDraft.rawJsonText) as unknown;
        if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
          setStageDrafts((prev) => ({
            ...prev,
            [selectedStage]: {
              ...prev[selectedStage],
              rawJsonError: "Policy config must be a JSON object",
            },
          }));
          return;
        }
        setStageDrafts((prev) => ({
          ...prev,
          [selectedStage]: {
            ...prev[selectedStage],
            config: parsed as Record<string, unknown>,
            rawJsonError: null,
          },
        }));
        setRawJsonMode(false);
      } catch (err) {
        setStageDrafts((prev) => ({
          ...prev,
          [selectedStage]: {
            ...prev[selectedStage],
            rawJsonError: err instanceof Error ? err.message : "Invalid JSON",
          },
        }));
      }
    } else {
      setStageDrafts((prev) => ({
        ...prev,
        [selectedStage]: {
          ...prev[selectedStage],
          rawJsonText: JSON.stringify(prev[selectedStage].config, null, 2),
          rawJsonError: null,
        },
      }));
      setRawJsonMode(true);
    }
  }

  function handleResetStage() {
    setStageDrafts((prev) => ({
      ...prev,
      [selectedStage]: baselineDrafts[selectedStage],
    }));
    setRawJsonMode(false);
  }

  function handleToggleMarkDelete() {
    setStageDrafts((prev) => {
      const curr = prev[selectedStage];
      if (!curr || !curr.hasOwnPolicy) return prev;
      const nextMarked = !curr.markedForDelete;
      return {
        ...prev,
        [selectedStage]: nextMarked
          ? {
              ...curr,
              markedForDelete: true,
              dirty: true,
            }
          : baselineDrafts[selectedStage],
      };
    });
  }

  function handleDiscardFlow() {
    setStageDrafts(baselineDrafts);
    setRawJsonMode(false);
    setPresetNotice(null);
    setAppliedGuideNotice(null);
    setPendingTargetChange(null);
  }

  function handleApplySafeExample(guide: StagePolicyGuide) {
    const cloned = JSON.parse(JSON.stringify(guide.safeExample.configJson)) as Record<
      string,
      unknown
    >;
    const stageDef =
      STAGE_DEFINITIONS.find((s) => s.stage === guide.stage) ?? activeStageDef;
    const hydrated = hydrateStageDraftConfig(guide.stage, stageDef.defaultConfig, cloned);
    setStageDrafts((prev) => ({
      ...prev,
      [guide.stage]: {
        ...prev[guide.stage],
        config: hydrated,
        rawJsonText: JSON.stringify(hydrated, null, 2),
        rawJsonError: null,
        enabled: true,
        dirty: true,
        markedForDelete: false,
      },
    }));
    setRawJsonMode(false);
    setSelectedStage(guide.stage);
    setAppliedGuideNotice(
      `Applied Stage ${guide.stage} safe example to flow draft — click Save Policy Flow when ready.`
    );
    setTimeout(() => setAppliedGuideNotice(null), 4000);
  }

  function handleApplyPreset(preset: PolicyPreset) {
    setStageDrafts((prev) => {
      const next = { ...prev };
      for (const entry of preset.policies) {
        const def = STAGE_DEFINITIONS.find((s) => s.stage === entry.stage);
        if (!def) continue;
        const cloned = JSON.parse(JSON.stringify(entry.configJson)) as Record<string, unknown>;
        const hydrated = hydrateStageDraftConfig(entry.stage, def.defaultConfig, cloned);
        next[entry.stage] = {
          ...prev[entry.stage],
          config: hydrated,
          rawJsonText: JSON.stringify(hydrated, null, 2),
          rawJsonError: null,
          enabled: true,
          dirty: true,
          markedForDelete: false,
        };
      }
      return next;
    });
    setRawJsonMode(false);
    setPresetNotice(
      `Loaded "${preset.name}" (${preset.policies.length} stages) into flow draft — review and click Save Policy Flow.`
    );
  }

  async function handleSavePolicyFlow(): Promise<boolean> {
    if (!hasUnsavedChanges) return true;

    const upserts: PolicyFlowUpsertItem[] = [];
    const deletes: string[] = [];

    for (const def of STAGE_DEFINITIONS) {
      const draft = stageDrafts[def.stage];
      if (!draft?.dirty) continue;

      if (draft.markedForDelete) {
        if (draft.existingId) {
          deletes.push(draft.existingId);
        }
        continue;
      }

      let finalConfig = draft.config;
      if (rawJsonMode && selectedStage === def.stage) {
        try {
          const parsed = JSON.parse(draft.rawJsonText) as unknown;
          if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
            setStageDrafts((prev) => ({
              ...prev,
              [def.stage]: {
                ...prev[def.stage],
                rawJsonError: "Policy config must be a JSON object",
              },
            }));
            return false;
          }
          finalConfig = parsed as Record<string, unknown>;
        } catch (err) {
          setStageDrafts((prev) => ({
            ...prev,
            [def.stage]: {
              ...prev[def.stage],
              rawJsonError: err instanceof Error ? err.message : "Invalid JSON",
            },
          }));
          return false;
        }
      } else if (def.stage === 3) {
        finalConfig = cleanStage3ConfigForSave(draft.config);
      }

      upserts.push({
        existingId: draft.existingId,
        scopeType: targetScopeType,
        scopeId: targetScopeId,
        stage: def.stage,
        policyType: def.policyType,
        configJson: finalConfig,
        enabled: draft.enabled,
        priority: draft.priority,
      });
    }

    if (upserts.length === 0 && deletes.length === 0) return true;

    setSavingFlow(true);
    try {
      if (onSaveFlow) {
        await onSaveFlow({ upserts, deletes });
      } else {
        for (const policyId of deletes) {
          await onDeletePolicy(policyId);
        }
        for (const item of upserts) {
          await onSavePolicy(item);
        }
        await onRefreshPreview();
      }
      setPresetNotice(null);
      setAppliedGuideNotice(null);
      return true;
    } finally {
      setSavingFlow(false);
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
      await onRefreshPreview();
    } finally {
      setApplyingFixId(null);
    }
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

  const pipelineNodes = useMemo(
    () =>
      STAGE_DEFINITIONS.map((def) => {
        const info = stageSummaryMap.get(def.stage);
        const draft = stageDrafts[def.stage] ?? baselineDrafts[def.stage];
        return {
          def,
          activeRec: info?.enabledWinning ?? null,
          anyRec: info?.primaryRecord ?? null,
          liveConfig: draft?.config ?? null,
          isEnabledInDraft: Boolean(draft?.enabled),
          isModified: Boolean(draft?.dirty),
          isPendingDelete: Boolean(draft?.markedForDelete),
          overrideStatus: stageOverrideMap.get(def.stage),
          hasConflict: conflictStageSet.has(def.stage),
        };
      }),
    [baselineDrafts, conflictStageSet, stageDrafts, stageOverrideMap, stageSummaryMap]
  );

  const isBusy = busy || savingFlow;

  return (
    <div
      className={cn(
        "flex min-h-0 flex-1 flex-col gap-4",
        embedded ? "p-0" : "overflow-y-auto p-6"
      )}
    >
      {/* Unified Policy Flow Control Card: Status/Actions + Target Scope + 1-Click Presets */}
      <TargetContextCard
        env={env}
        embedded={embedded}
        apis={apis}
        routes={routes}
        policies={policies}
        target={target}
        conflictCount={conflictCount}
        dirtyCount={dirtyStageNumbers.length}
        busy={isBusy}
        savingFlow={savingFlow}
        onChangeTarget={onChangeTarget ? requestTargetChange : undefined}
        onRefreshPreview={() => void onRefreshPreview()}
        onDiscardFlow={handleDiscardFlow}
        onSaveFlow={() => void handleSavePolicyFlow()}
        onApplyPreset={handleApplyPreset}
        onOpenConsumers={onOpenConsumers}
        onOpenPlayground={onOpenPlayground}
      />

      {/* Pending Target Switch Warning */}
      {pendingTargetChange && (
        <Alert variant="warning">
          <AlertTriangle className="size-4" aria-hidden="true" />
          <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
            <span>
              You have{" "}
              <strong>
                {dirtyStageNumbers.length}{" "}
                {dirtyStageNumbers.length === 1 ? "unsaved stage change" : "unsaved stage changes"}
              </strong>{" "}
              on this target. Save or discard before switching scope.
            </span>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                size="xs"
                variant="outline"
                className="bg-background"
                onClick={() => setPendingTargetChange(null)}
              >
                Stay
              </Button>
              <Button
                type="button"
                size="xs"
                variant="destructive"
                onClick={() => {
                  const next = pendingTargetChange;
                  handleDiscardFlow();
                  onChangeTarget?.(next);
                }}
              >
                Discard &amp; Switch
              </Button>
              <Button
                type="button"
                size="xs"
                disabled={isBusy}
                onClick={async () => {
                  const next = pendingTargetChange;
                  const ok = await handleSavePolicyFlow();
                  if (ok) {
                    setPendingTargetChange(null);
                    onChangeTarget?.(next);
                  }
                }}
              >
                Save Flow &amp; Switch
              </Button>
            </div>
          </AlertDescription>
        </Alert>
      )}

      {presetNotice && (
        <Alert variant="success" role="status">
          <AlertDescription>{presetNotice}</AlertDescription>
        </Alert>
      )}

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
                    disabled={isBusy || Boolean(applyingFixId)}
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
        onSelectStage={handleSelectStage}
      />

      {/* Below Flow Board: Always-Visible Split Workbench (Form Left + Height-Matched Guide/Inspector Right) */}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-12 xl:items-stretch">
        <div className="min-w-0 xl:col-span-7 2xl:col-span-8">
          <StageSettingsPanel
            def={activeStageDef}
            target={target}
            activeRec={activeStageInfo?.enabledWinning ?? null}
            anyRec={activeStageInfo?.primaryRecord ?? null}
            hasOwnPolicy={Boolean(activeDraft?.hasOwnPolicy)}
            overrideStatus={stageOverrideMap.get(activeStageDef.stage)}
            onJumpToTarget={onChangeTarget ? requestTargetChange : undefined}
            isModified={Boolean(activeDraft?.dirty)}
            isPendingDelete={Boolean(activeDraft?.markedForDelete)}
            targetScopeType={targetScopeType}
            editEnabled={Boolean(activeDraft?.enabled)}
            editPriority={activeDraft?.priority ?? 0}
            rawJsonMode={rawJsonMode}
            rawJsonText={activeDraft?.rawJsonText ?? "{}"}
            rawJsonError={activeDraft?.rawJsonError ?? null}
            draftConfig={activeDraft?.config ?? activeStageDef.defaultConfig}
            apis={apis}
            routes={routes}
            apps={apps}
            guidedMode={guidedMode}
            busy={isBusy}
            onSelectStage={handleSelectStage}
            onToggleRawJson={handleToggleRawJson}
            onRawJsonChange={handleRawJsonChange}
            onPriorityChange={handlePriorityChange}
            onUpdateDraft={updateDraft}
            onReplaceDraft={replaceDraft}
            onEditEnabledChange={handleEditEnabledChange}
            onResetStage={handleResetStage}
            onToggleMarkDelete={handleToggleMarkDelete}
          />
        </div>

        <div className="min-w-0 xl:relative xl:col-span-5 2xl:col-span-4">
          <div className="h-full xl:absolute xl:inset-0">
            <InspectorPanel
              env={env}
              targetSummary={targetSummaryLabel}
              inspectorTab={inspectorTab}
              onTabChange={setInspectorTab}
              activeStageGuide={activeStageGuide}
              effectivePreviewData={effectivePreviewData}
              preview={preview}
              latestSnapshot={latestSnapshot}
              diffSummary={diffSummary}
              guidedMode={guidedMode}
              busy={isBusy}
              appliedGuideNotice={appliedGuideNotice}
              onApplySafeExample={handleApplySafeExample}
            />
          </div>
        </div>
      </div>
    </div>
  );
}
