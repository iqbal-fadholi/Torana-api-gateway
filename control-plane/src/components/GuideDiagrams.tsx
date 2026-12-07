"use client";

import { useMemo, useState } from "react";
import { CheckCircle2, Play, ShieldAlert, Sliders, SkipForward, XCircle } from "lucide-react";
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
    <div className="gw-diagram-card">
      <div className="gw-diagram-title">8-Stage Pipeline Position</div>
      <svg
        viewBox="0 0 360 56"
        className="gw-mini-svg"
        role="img"
        aria-label={`8-Stage Pipeline Position Diagram highlighting Stage ${activeStage}`}
      >
        {[1, 2, 3, 4, 5, 6, 7, 8].map((stageNum, idx) => {
          const x = 8 + idx * 44;
          const isActive = stageNum === activeStage;
          const isConfigured = configuredStages.includes(stageNum);
          const fill = isActive ? "#2563eb" : isConfigured ? "#ecfdf5" : "#f8fafc";
          const stroke = isActive ? "#1d4ed8" : isConfigured ? "#86efac" : "#cbd5e1";
          const textColor = isActive ? "#ffffff" : isConfigured ? "#166534" : "#64748b";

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
                  stroke="#cbd5e1"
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
                fill={isActive ? "#1d4ed8" : "#64748b"}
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
    <div className="gw-diagram-card">
      <div className="gw-diagram-title">
        Scope Precedence Waterfall (Stage {stage}: Global &gt; Method &gt; Resource &gt; API)
      </div>
      <svg
        viewBox="0 0 360 116"
        className="gw-mini-svg"
        role="img"
        aria-label={`Scope Precedence Waterfall Diagram for Stage ${stage}`}
      >
        {tiers.map((tier, idx) => {
          const y = 6 + idx * 27;
          const xOffset = idx * 14;
          const width = 344 - xOffset;
          const fill = tier.isWinner
            ? "#eff6ff"
            : tier.enabled
              ? "#f8fafc"
              : "#f9fafb";
          const stroke = tier.isWinner
            ? "#2563eb"
            : tier.configured
              ? "#cbd5e1"
              : "#e5e7eb";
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
                fill={tier.isWinner ? "#1d4ed8" : "#334155"}
              >
                {tier.scopeType}
              </text>
              <text
                x={108 + xOffset}
                y={y + 14.5}
                fontSize="10"
                fill={tier.isWinner ? "#1e40af" : "#64748b"}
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
                  fill="#15803d"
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
    <div className="gw-diagram-card">
      <div className="gw-diagram-title">Dynamic Rate Limit &amp; Canary Split Visualizer</div>
      <svg
        viewBox="0 0 360 92"
        className="gw-mini-svg"
        role="img"
        aria-label="Dynamic Rate Limit and Canary Split Visualizer"
      >
        {/* Rate Limit Gauge */}
        <text x="8" y="15" fontSize="10" fontWeight="700" fill="#334155">
          Rate Limit ({metrics.rateLimitKeyBy}): {metrics.rateLimitLimit} req /{" "}
          {metrics.rateLimitWindowSecs}s (~{metrics.effectiveRpm} RPM)
        </text>
        <rect x="8" y="21" width="344" height="12" rx="6" fill="#e2e8f0" />
        <rect
          x="8"
          y="21"
          width={Math.round((totalWidth * barPct) / 100)}
          height="12"
          rx="6"
          fill="#2563eb"
        />

        {/* Canary / Upstream Split */}
        <text x="8" y="51" fontSize="10" fontWeight="700" fill="#334155">
          Upstream / Canary Traffic Split
        </text>
        <rect x="8" y="57" width="344" height="14" rx="6" fill="#e2e8f0" />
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
        <text x="8" y="84" fontSize="9.5" fill="#475569">
          {metrics.canarySplits.map((s) => s.label).join("  ·  ")}
        </text>
      </svg>
    </div>
  );
}

function outcomeIcon(outcome: StageSimulationOutcome) {
  switch (outcome) {
    case "pass":
      return <CheckCircle2 size={13} aria-hidden="true" />;
    case "modified":
      return <Sliders size={13} aria-hidden="true" />;
    case "blocked":
      return <XCircle size={13} aria-hidden="true" />;
    case "skipped":
      return <SkipForward size={13} aria-hidden="true" />;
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
    <div className="gw-sim-card">
      <div className="gw-sim-header">
        <div className="gw-sim-title">
          <Play size={13} strokeWidth={2.2} aria-hidden="true" />
          <span>What Happens to My Request? (Dry-Run Simulator)</span>
        </div>
        <span
          className={`gw-badge ${
            simulation.finalStatus < 400 ? "ok" : simulation.finalStatus === 429 ? "warn" : "err"
          }`}
        >
          {simulation.finalLabel}
        </span>
      </div>

      <div className="gw-sim-scenarios" role="group" aria-label="Simulation Scenarios">
        {DRY_RUN_SCENARIOS.map((sc) => (
          <button
            key={sc.id}
            type="button"
            className={`gw-sim-scenario-btn ${scenarioId === sc.id ? "active" : ""}`}
            onClick={() => setScenarioId(sc.id)}
          >
            {sc.label}
          </button>
        ))}
      </div>

      <p className="gw-field-hint" style={{ margin: "6px 0 8px" }}>
        {simulation.scenario.description}
      </p>

      <div className="gw-sim-steps">
        {simulation.steps.map((step) => (
          <div key={step.stage} className={`gw-sim-step ${step.outcome}`}>
            <div className="gw-sim-step-badge">
              {step.outcome === "blocked" ? (
                <ShieldAlert size={13} aria-hidden="true" />
              ) : (
                outcomeIcon(step.outcome)
              )}
              <span>
                {step.stage}. {step.name}
              </span>
            </div>
            <div className="gw-sim-step-desc">{step.explanation}</div>
          </div>
        ))}
      </div>
    </div>
  );
}
