"use client";

import { useMemo, useState } from "react";
import { CheckCircle2, Play, ShieldAlert, SkipForward, Sliders, XCircle } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import {
  DRY_RUN_SCENARIOS,
  computeScopePrecedenceWaterfall,
  computeTrafficSplitVisualization,
  simulateDryRunPipeline,
  type DryRunScenarioId,
  type StageSimulationOutcome,
} from "@/lib/pipeline-simulator";
import type { PolicyRecord, RouteRecord } from "./types";

export function PipelinePositionSvg({
  activeStage,
  configuredStages,
  onSelectStage,
}: {
  activeStage: number;
  configuredStages: number[];
  onSelectStage?: (stage: number) => void;
}) {
  return (
    <div className="rounded-lg border bg-muted/30 p-3">
      <div className="mb-2 text-[11px] font-semibold text-foreground">
        8-Stage Pipeline Position
      </div>
      <svg
        viewBox="0 0 360 56"
        className="h-auto w-full"
        role="img"
        aria-label={`8-Stage Pipeline Position Diagram highlighting Stage ${activeStage}`}
      >
        {[1, 2, 3, 4, 5, 6, 7, 8].map((stageNum, idx) => {
          const x = 8 + idx * 44;
          const isActive = stageNum === activeStage;
          const isConfigured = configuredStages.includes(stageNum);
          const fill = isActive ? "#18181b" : isConfigured ? "#ecfdf5" : "#fafafa";
          const stroke = isActive ? "#18181b" : isConfigured ? "#6ee7b7" : "#d4d4d8";
          const textColor = isActive ? "#ffffff" : isConfigured ? "#065f46" : "#71717a";

          return (
            <g
              key={stageNum}
              style={{ cursor: onSelectStage ? "pointer" : "default" }}
              onClick={() => onSelectStage?.(stageNum)}
            >
              {idx < 7 && (
                <line
                  x1={x + 28}
                  y1={24}
                  x2={x + 44}
                  y2={24}
                  stroke="#d4d4d8"
                  strokeWidth="1.5"
                />
              )}
              <rect
                x={x}
                y={8}
                width={28}
                height={32}
                rx={7}
                fill={fill}
                stroke={stroke}
                strokeWidth={isActive ? 2 : 1.2}
              />
              <text
                x={x + 14}
                y={28}
                textAnchor="middle"
                fontSize="12"
                fontWeight="700"
                fill={textColor}
              >
                {stageNum}
              </text>
              <text
                x={x + 14}
                y={52}
                textAnchor="middle"
                fontSize="8.5"
                fontWeight={isActive ? "700" : "500"}
                fill={isActive ? "#18181b" : "#71717a"}
              >
                {isActive ? "ACTIVE" : `S${stageNum}`}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}

export function ScopePrecedenceWaterfallSvg({
  stage,
  matchingPolicies,
}: {
  stage: number;
  matchingPolicies: PolicyRecord[];
}) {
  const tiers = useMemo(
    () => computeScopePrecedenceWaterfall(stage, matchingPolicies),
    [matchingPolicies, stage]
  );

  return (
    <div className="rounded-lg border bg-muted/30 p-3">
      <div className="mb-2 text-[11px] font-semibold text-foreground">
        Scope Precedence Waterfall (Stage {stage}: Global &gt; Method &gt; Resource &gt; API)
      </div>
      <svg
        viewBox="0 0 360 116"
        className="h-auto w-full"
        role="img"
        aria-label={`Scope Precedence Waterfall Diagram for Stage ${stage}`}
      >
        {tiers.map((tier, idx) => {
          const y = 6 + idx * 27;
          const xOffset = idx * 14;
          const width = 344 - xOffset;
          const fill = tier.isWinner
            ? "#f4f4f5"
            : tier.enabled
              ? "#fafafa"
              : "#ffffff";
          const stroke = tier.isWinner
            ? "#18181b"
            : tier.configured
              ? "#d4d4d8"
              : "#e4e4e7";
          return (
            <g key={tier.scopeType}>
              <rect
                x={8 + xOffset}
                y={y}
                width={width}
                height={22}
                rx={6}
                fill={fill}
                stroke={stroke}
                strokeWidth={tier.isWinner ? 1.8 : 1}
              />
              <text
                x={18 + xOffset}
                y={y + 14.5}
                fontSize="10.5"
                fontWeight="700"
                fill={tier.isWinner ? "#18181b" : "#3f3f46"}
              >
                {tier.scopeType}
              </text>
              <text
                x={108 + xOffset}
                y={y + 14.5}
                fontSize="10"
                fill={tier.isWinner ? "#27272a" : "#71717a"}
              >
                {tier.summary}
              </text>
              {tier.isWinner && (
                <text
                  x={344}
                  y={y + 14.5}
                  textAnchor="end"
                  fontSize="9.5"
                  fontWeight="700"
                  fill="#059669"
                >
                  WINS
                </text>
              )}
            </g>
          );
        })}
      </svg>
    </div>
  );
}

export function DynamicRateCanarySvg({
  stage5Config,
  stage6Config,
}: {
  stage5Config?: Record<string, unknown> | null;
  stage6Config?: Record<string, unknown> | null;
}) {
  const metrics = useMemo(
    () => computeTrafficSplitVisualization({ stage5Config, stage6Config }),
    [stage5Config, stage6Config]
  );

  const barPct = Math.min(100, Math.max(8, Math.round((metrics.effectiveRpm / 600) * 100)));

  let cursor = 8;
  const totalWidth = 344;

  return (
    <div className="rounded-lg border bg-muted/30 p-3">
      <div className="mb-2 text-[11px] font-semibold text-foreground">
        Dynamic Rate Limit &amp; Canary Split Visualizer
      </div>
      <svg
        viewBox="0 0 360 92"
        className="h-auto w-full"
        role="img"
        aria-label="Dynamic Rate Limit and Canary Split Visualizer"
      >
        <text x="8" y="15" fontSize="10" fontWeight="700" fill="#27272a">
          Rate Limit ({metrics.rateLimitKeyBy}): {metrics.rateLimitLimit} req /{" "}
          {metrics.rateLimitWindowSecs}s (~{metrics.effectiveRpm} RPM)
        </text>
        <rect x="8" y="21" width="344" height="12" rx="6" fill="#e4e4e7" />
        <rect
          x="8"
          y="21"
          width={Math.round((totalWidth * barPct) / 100)}
          height="12"
          rx="6"
          fill="#18181b"
        />

        <text x="8" y="51" fontSize="10" fontWeight="700" fill="#27272a">
          Upstream / Canary Traffic Split
        </text>
        <rect x="8" y="57" width="344" height="14" rx="6" fill="#e4e4e7" />
        {metrics.canarySplits.map((split, idx) => {
          const w =
            idx === metrics.canarySplits.length - 1
              ? Math.max(8, 352 - cursor)
              : Math.max(12, Math.round((totalWidth * split.percent) / 100));
          const rectX = cursor;
          cursor += w;
          return (
            <rect
              key={`${split.label}-${idx}`}
              x={rectX}
              y={57}
              width={w}
              height={14}
              rx={idx === 0 || idx === metrics.canarySplits.length - 1 ? 4 : 0}
              fill={split.color}
            />
          );
        })}
        <text x="8" y="84" fontSize="9.5" fill="#52525b">
          {metrics.canarySplits.map((s) => s.label).join("  ·  ")}
        </text>
      </svg>
    </div>
  );
}

function outcomeIcon(outcome: StageSimulationOutcome) {
  switch (outcome) {
    case "pass":
      return <CheckCircle2 className="size-3.5 text-emerald-600" aria-hidden="true" />;
    case "modified":
      return <Sliders className="size-3.5 text-sky-600" aria-hidden="true" />;
    case "blocked":
      return <XCircle className="size-3.5 text-red-600" aria-hidden="true" />;
    case "skipped":
      return <SkipForward className="size-3.5 text-muted-foreground" aria-hidden="true" />;
  }
}

export function DryRunSimulator({
  route,
  stageConfigs,
}: {
  route?: RouteRecord | null;
  stageConfigs: Record<number, Record<string, unknown> | null>;
}) {
  const [scenarioId, setScenarioId] = useState<DryRunScenarioId>("valid");

  const simulation = useMemo(
    () =>
      simulateDryRunPipeline({
        scenarioId,
        route,
        stageConfigs,
      }),
    [route, scenarioId, stageConfigs]
  );

  return (
    <div className="flex flex-col gap-3 rounded-lg border bg-background p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-foreground">
          <Play className="size-3.5" aria-hidden="true" />
          <span>What Happens to My Request? (Dry-Run Simulator)</span>
        </div>
        <Badge
          variant={
            simulation.finalStatus < 400
              ? "success"
              : simulation.finalStatus === 429
                ? "warning"
                : "destructive"
          }
        >
          {simulation.finalLabel}
        </Badge>
      </div>

      <div className="flex flex-wrap gap-1.5" role="group" aria-label="Simulation Scenarios">
        {DRY_RUN_SCENARIOS.map((sc) => (
          <Button
            key={sc.id}
            type="button"
            size="xs"
            variant={scenarioId === sc.id ? "default" : "outline"}
            onClick={() => setScenarioId(sc.id)}
          >
            {sc.label}
          </Button>
        ))}
      </div>

      <p className="text-xs leading-relaxed text-muted-foreground">
        {simulation.scenario.description}
      </p>

      <div className="flex flex-col gap-1.5">
        {simulation.steps.map((step) => (
          <div
            key={step.stage}
            className={cn(
              "flex flex-col gap-0.5 rounded-md border px-2.5 py-2 text-xs",
              step.outcome === "blocked" && "border-red-200 bg-red-50/70",
              step.outcome === "modified" && "border-sky-200 bg-sky-50/60",
              step.outcome === "pass" && "border-emerald-200/80 bg-emerald-50/40",
              step.outcome === "skipped" && "border-border bg-muted/40 opacity-75"
            )}
          >
            <div className="flex items-center gap-1.5 font-semibold text-foreground">
              {step.outcome === "blocked" ? (
                <ShieldAlert className="size-3.5 text-red-600" aria-hidden="true" />
              ) : (
                outcomeIcon(step.outcome)
              )}
              <span>
                {step.stage}. {step.name}
              </span>
            </div>
            <div className="text-[11px] leading-relaxed text-muted-foreground">
              {step.explanation}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
