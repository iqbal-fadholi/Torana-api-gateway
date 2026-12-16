"use client";

import { ArrowUpRight, GitBranch } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { StageIcon } from "../icons";
import type { PolicyRecord, StageDefinition } from "../types";
import {
  STAGE_ICON_TONES,
  formatStageMetricSummary,
  scopeBadgeVariant,
  scopeLabel,
  type StageOverrideStatus,
} from "./utils";

export interface PipelineStageNodeItem {
  def: StageDefinition;
  activeRec: PolicyRecord | null;
  anyRec: PolicyRecord | null;
  liveConfig: Record<string, unknown> | null;
  isEnabledInDraft: boolean;
  isModified: boolean;
  isPendingDelete: boolean;
  overrideStatus?: StageOverrideStatus;
  hasConflict: boolean;
}

interface PipelineFlowBoardProps {
  stages: PipelineStageNodeItem[];
  selectedStage: number;
  onSelectStage: (stage: number) => void;
}

function FlowConnector({ active }: { active: boolean }) {
  return (
    <div
      className="flex w-5 shrink-0 items-center justify-center"
      data-flow-state={active ? "active" : "bypass"}
      aria-hidden="true"
    >
      <svg className="h-4 w-5 overflow-visible" viewBox="0 0 20 16">
        <line
          x1="0"
          y1="8"
          x2="16"
          y2="8"
          stroke={active ? "#059669" : "#a1a1aa"}
          strokeWidth={active ? 2 : 1.5}
          strokeDasharray={active ? "5 3" : "2 3"}
          className={active ? "gw-flow-line-active" : undefined}
          opacity={active ? 0.9 : 0.6}
        />
        <polygon
          points="14,4.5 20,8 14,11.5"
          fill={active ? "#059669" : "#a1a1aa"}
          opacity={active ? 0.95 : 0.65}
        />
      </svg>
    </div>
  );
}

export function PipelineFlowBoard({
  stages,
  selectedStage,
  onSelectStage,
}: PipelineFlowBoardProps) {
  const activeCount = stages.filter(
    (s) =>
      (!s.isPendingDelete && s.isEnabledInDraft) ||
      ((!s.anyRec || s.isPendingDelete) &&
        (s.def.stage === 1 || s.def.stage === 7 || s.def.stage === 8))
  ).length;
  const bypassCount = stages.length - activeCount;
  const overrideCount = stages.filter(
    (s) =>
      s.overrideStatus?.overridesHigher || s.overrideStatus?.hasActiveSettingOverriddenByChildren
  ).length;
  const modifiedCount = stages.filter((s) => s.isModified).length;

  return (
    <section
      aria-label="8-Stage Policy Pipeline Flow"
      className="gw-pipeline-dot-grid flex flex-col gap-3 rounded-xl border border-border bg-zinc-50/75 p-4 shadow-xs"
    >
      {/* Topology Summary Header & Legend */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-semibold tracking-tight text-foreground">
            Pipeline Flow (Input → Output)
          </span>
          <Badge
            variant="outline"
            className="border-emerald-200 bg-emerald-50 font-mono text-[11px] font-medium text-emerald-700"
          >
            {activeCount}/8 Active
          </Badge>
          {bypassCount > 0 && (
            <Badge
              variant="outline"
              className="border-zinc-200 bg-background font-mono text-[11px] font-medium text-muted-foreground"
            >
              {bypassCount} Bypassed
            </Badge>
          )}
          {overrideCount > 0 && (
            <Badge
              variant="outline"
              className="border-amber-200 bg-amber-50 font-mono text-[11px] font-medium text-amber-800"
            >
              {overrideCount} {overrideCount === 1 ? "Override" : "Overrides"}
            </Badge>
          )}
          {modifiedCount > 0 && (
            <Badge variant="warning" className="font-mono text-[11px] font-medium">
              {modifiedCount} Unsaved
            </Badge>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-3 text-[11px] text-muted-foreground">
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block h-0.5 w-4 rounded-full bg-emerald-600" aria-hidden="true" />
            <span>Active path</span>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span
              className="inline-block h-0.5 w-4 border-t-2 border-dashed border-zinc-400"
              aria-hidden="true"
            />
            <span>Bypassed</span>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block size-2 rounded-full bg-amber-400" aria-hidden="true" />
            <span>Override</span>
          </span>
        </div>
      </div>

      {/* Horizontal 8-Box Node Rail: INPUT -> Stage 1..8 -> OUTPUT */}
      <div className="overflow-x-auto pb-2 pt-1">
        <div className="flex min-w-[1080px] items-stretch">
          {/* Input Endpoint */}
          <div className="flex w-[74px] shrink-0 flex-col items-center justify-center gap-1 rounded-xl border border-zinc-300/80 bg-card px-2 py-3 text-center shadow-2xs">
            <span className="inline-flex h-6 items-center justify-center rounded-md bg-zinc-900 px-2 font-mono text-[10px] font-bold tracking-wider text-zinc-50">
              INPUT
            </span>
            <span className="text-[11px] font-semibold text-foreground">Client</span>
            <span className="text-[10px] text-muted-foreground">Request</span>
          </div>

          {stages.map((item) => {
            const {
              def,
              activeRec,
              anyRec,
              liveConfig,
              isEnabledInDraft,
              isModified,
              isPendingDelete,
              overrideStatus,
              hasConflict,
            } = item;
            const hasBuiltInDefault = def.stage === 1 || def.stage === 7 || def.stage === 8;
            const hasEffectiveConfig = !isPendingDelete && isEnabledInDraft;
            const isDefaultOnly = !hasEffectiveConfig && hasBuiltInDefault && (!anyRec || isPendingDelete);
            const isOn = hasEffectiveConfig || isDefaultOnly;
            const isSelected = selectedStage === def.stage;
            const displayedScope =
              isPendingDelete
                ? null
                : activeRec?.scopeType ?? anyRec?.scopeType ?? null;
            const metricSummary = formatStageMetricSummary(
              def.stage,
              liveConfig ?? activeRec?.configJson ?? def.defaultConfig,
              isOn
            );

            const statusLabel = isPendingDelete
              ? "Removing"
              : isDefaultOnly
                ? "Default"
                : isOn
                  ? "Active"
                  : "Bypass";
            const topStripClass = hasConflict
              ? "bg-red-500"
              : isPendingDelete
                ? "bg-red-400"
                : isModified
                  ? "bg-amber-400"
                  : !isOn
                    ? "bg-zinc-200"
                    : overrideStatus?.overridesHigher ||
                        overrideStatus?.hasActiveSettingOverriddenByChildren
                      ? "bg-amber-400"
                      : "bg-emerald-500";

            return (
              <div key={def.stage} className="flex min-w-0 flex-1 items-stretch">
                <FlowConnector active={isOn} />

                <button
                  type="button"
                  aria-pressed={isSelected}
                  aria-expanded={isSelected}
                  aria-controls={`stage-panel-${def.stage}`}
                  data-stage-node={def.stage}
                  data-stage-status={isOn ? "active" : "bypass"}
                  onClick={() => onSelectStage(def.stage)}
                  className={cn(
                    "group relative flex min-w-[108px] flex-1 cursor-pointer flex-col overflow-hidden rounded-xl border text-left transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                    isSelected
                      ? "-translate-y-0.5 border-zinc-900 bg-card shadow-md ring-2 ring-zinc-900/12"
                      : isOn
                        ? "border-border bg-card shadow-2xs hover:border-zinc-400 hover:shadow-xs"
                        : "border-dashed border-zinc-300 bg-card/75 opacity-80 hover:border-zinc-400 hover:opacity-100"
                  )}
                >
                  {/* Top Status Accent Bar */}
                  <div className={cn("h-1.5 w-full shrink-0", topStripClass)} />

                  <div className="flex flex-1 flex-col justify-between gap-2 p-2.5">
                    {/* Row 1: Stage Icon + Active/Bypass Status Pill */}
                    <div className="flex items-center justify-between gap-1">
                      <span
                        className={cn(
                          "inline-flex size-6 shrink-0 items-center justify-center rounded-md border",
                          STAGE_ICON_TONES[def.stage] ??
                            "border-border bg-secondary text-foreground"
                        )}
                      >
                        <StageIcon stage={def.stage} size={13} />
                      </span>

                      <span
                        className={cn(
                          "inline-flex items-center gap-1 rounded-full border px-1.5 py-0.5 text-[10px] font-semibold",
                          hasConflict
                            ? "border-red-200 bg-red-50 text-red-700"
                            : isOn
                              ? "border-emerald-200 bg-emerald-50 text-emerald-700"
                              : "border-zinc-200 bg-zinc-100 text-zinc-500"
                        )}
                      >
                        <span
                          className={cn(
                            "size-1.5 rounded-full",
                            hasConflict
                              ? "bg-red-500"
                              : isOn
                                ? "bg-emerald-500"
                                : "bg-zinc-400"
                          )}
                        />
                        <span>{hasConflict ? "Conflict" : statusLabel}</span>
                      </span>
                    </div>

                    {/* Row 2: Stage Number & Title */}
                    <div className="min-w-0">
                      <div className="line-clamp-2 text-xs leading-snug font-semibold text-foreground">
                        {def.stage}. {def.name}
                      </div>
                    </div>

                    {/* Row 3: Live Metric Summary Chip */}
                    <div
                      data-stage-metric={def.stage}
                      title={metricSummary}
                      className={cn(
                        "truncate rounded-md px-1.5 py-1 font-mono text-[10px] font-medium",
                        isOn
                          ? "bg-muted/80 text-foreground/85"
                          : "bg-zinc-100/80 text-muted-foreground italic"
                      )}
                    >
                      {metricSummary}
                    </div>

                    {/* Row 4: Scope + Override Badges */}
                    <div className="flex flex-wrap items-center gap-1 border-t border-border/70 pt-1.5">
                      <Badge
                        variant={scopeBadgeVariant(displayedScope)}
                        className="h-4 px-1.5 py-0 text-[10px] font-medium"
                      >
                        {displayedScope
                          ? scopeLabel(displayedScope)
                          : hasBuiltInDefault
                            ? "Default"
                            : "Unconfigured"}
                      </Badge>

                      {overrideStatus?.overridesHigherLabel && (
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <span
                              className="inline-flex max-w-full items-center gap-0.5 truncate rounded border border-amber-200 bg-amber-50 px-1 py-0 text-[9px] font-semibold text-amber-800"
                            >
                              <ArrowUpRight className="size-2.5 shrink-0" aria-hidden="true" />
                              <span className="truncate">{overrideStatus.overridesHigherLabel}</span>
                            </span>
                          </TooltipTrigger>
                          <TooltipContent className="max-w-xs">
                            Overrides the parent API default policy for this route.
                          </TooltipContent>
                        </Tooltip>
                      )}

                      {overrideStatus?.overriddenByChildrenLabel && (
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <span
                              className={cn(
                                "inline-flex max-w-full items-center gap-0.5 truncate rounded border px-1 py-0 text-[9px] font-semibold",
                                overrideStatus.hasActiveSettingOverriddenByChildren
                                  ? "border-amber-200 bg-amber-50 text-amber-800"
                                  : "border-sky-200 bg-sky-50 text-sky-700"
                              )}
                            >
                              <GitBranch className="size-2.5 shrink-0" aria-hidden="true" />
                              <span className="truncate">
                                {overrideStatus.overriddenByChildrenLabel}
                              </span>
                            </span>
                          </TooltipTrigger>
                          <TooltipContent className="max-w-xs">
                            {overrideStatus.childOverrides.map((c) => c.label).join(", ")}
                          </TooltipContent>
                        </Tooltip>
                      )}

                      {isModified && (
                        <Badge
                          variant={isPendingDelete ? "destructive" : "warning"}
                          className="h-4 px-1.5 py-0 text-[9px]"
                        >
                          {isPendingDelete ? "Removing" : "Modified"}
                        </Badge>
                      )}
                    </div>
                  </div>
                </button>
              </div>
            );
          })}

          {/* Final Connector into Output */}
          <FlowConnector active={true} />

          {/* Output Endpoint */}
          <div className="flex w-[74px] shrink-0 flex-col items-center justify-center gap-1 rounded-xl border border-emerald-200 bg-emerald-50/70 px-2 py-3 text-center shadow-2xs">
            <span className="inline-flex h-6 items-center justify-center rounded-md bg-emerald-700 px-2 font-mono text-[10px] font-bold tracking-wider text-white">
              OUTPUT
            </span>
            <span className="text-[11px] font-semibold text-emerald-950">Client</span>
            <span className="text-[10px] text-emerald-700">Response</span>
          </div>
        </div>
      </div>
    </section>
  );
}
