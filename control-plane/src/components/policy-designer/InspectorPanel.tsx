"use client";

import { useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  BookOpen,
  Code2,
  Copy,
  ExternalLink,
  GitCompare,
  Lightbulb,
} from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import type { JsonDiffSummary } from "@/lib/policy-designer-helpers";
import type { StagePolicyGuide } from "@/lib/policy-guides";
import {
  DryRunSimulator,
  DynamicRateCanarySvg,
  PipelinePositionSvg,
  ScopePrecedenceWaterfallSvg,
} from "../GuideDiagrams";
import HelpTooltip from "../HelpTooltip";
import {
  STAGE_DEFINITIONS,
  type EnvName,
  type PolicyRecord,
  type PreviewResult,
  type RouteRecord,
  type SnapshotRecord,
} from "../types";

interface InspectorPanelProps {
  env: EnvName;
  targetSummary?: string;
  inspectorTab: "guide" | "effective" | "diff";
  onTabChange: (tab: "guide" | "effective" | "diff") => void;
  selectedStage: number;
  onSelectGuideStage: (stage: number) => void;
  activeStageGuide: StagePolicyGuide;
  configuredStagesList: number[];
  matchingPoliciesForStage: PolicyRecord[];
  liveStageConfigs: Record<number, Record<string, unknown> | null>;
  activeRouteObj: RouteRecord | null;
  effectivePreviewData: unknown;
  preview: PreviewResult | null;
  latestSnapshot?: SnapshotRecord | null;
  diffSummary: JsonDiffSummary;
  guidedMode: boolean;
  busy: boolean;
  appliedGuideNotice: string | null;
  onApplySafeExample: (guide: StagePolicyGuide) => void;
}

export function InspectorPanel({
  env,
  targetSummary,
  inspectorTab,
  onTabChange,
  selectedStage,
  onSelectGuideStage,
  activeStageGuide,
  configuredStagesList,
  matchingPoliciesForStage,
  liveStageConfigs,
  activeRouteObj,
  effectivePreviewData,
  preview,
  latestSnapshot,
  diffSummary,
  guidedMode,
  busy,
  appliedGuideNotice,
  onApplySafeExample,
}: InspectorPanelProps) {
  const [copiedJson, setCopiedJson] = useState(false);

  return (
    <aside className="flex w-full min-w-0 shrink-0 flex-col border-t bg-zinc-50/50 xl:w-[420px] xl:border-t-0 xl:border-l">
      <Tabs
        value={inspectorTab}
        onValueChange={(v) => onTabChange(v as "guide" | "effective" | "diff")}
        className="flex h-full min-w-0 flex-col gap-0"
      >
        <div className="border-b bg-background px-3 py-2.5">
          <TabsList
            aria-label="Effective Policy Inspector"
            className="grid w-full grid-cols-3"
          >
            <TabsTrigger value="guide" className="min-w-0">
              <BookOpen className="size-3.5 shrink-0" aria-hidden="true" />
              <span className="truncate">Guide</span>
            </TabsTrigger>
            <TabsTrigger value="effective" className="min-w-0">
              <Code2 className="size-3.5 shrink-0" aria-hidden="true" />
              <span className="truncate">Effective JSON</span>
            </TabsTrigger>
            <TabsTrigger value="diff" className="min-w-0">
              <GitCompare className="size-3.5 shrink-0" aria-hidden="true" />
              <span className="truncate">Diff</span>
              {diffSummary.hasChanges && (
                <Badge variant="secondary" className="ml-0.5 shrink-0 px-1 py-0 text-[10px] font-mono">
                  +{diffSummary.added}/-{diffSummary.removed}
                </Badge>
              )}
            </TabsTrigger>
          </TabsList>
        </div>

        <div className="min-w-0 flex-1 overflow-x-hidden overflow-y-auto p-4">
          <TabsContent value="guide" className="mt-0 flex flex-col gap-4">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-foreground">{activeStageGuide.title}</h2>
              <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                <span>Stage {activeStageGuide.stage} of 8</span>
                <HelpTooltip fieldKey="scope_precedence" guidedMode={guidedMode} align="right" />
              </span>
            </div>

            <div className="grid grid-cols-8 gap-1" aria-label="Select stage guide">
              {STAGE_DEFINITIONS.map((s) => (
                <Tooltip key={s.stage}>
                  <TooltipTrigger asChild>
                    <Button
                      type="button"
                      size="xs"
                      variant={selectedStage === s.stage ? "default" : "outline"}
                      className="h-7 px-0 font-mono"
                      onClick={() => onSelectGuideStage(s.stage)}
                    >
                      {s.stage}
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent>
                    {s.stage}. {s.name}
                  </TooltipContent>
                </Tooltip>
              ))}
            </div>

            <PipelinePositionSvg
              activeStage={selectedStage}
              configuredStages={configuredStagesList}
              onSelectStage={onSelectGuideStage}
            />

            <ScopePrecedenceWaterfallSvg
              stage={selectedStage}
              matchingPolicies={matchingPoliciesForStage}
            />

            <DynamicRateCanarySvg
              stage5Config={liveStageConfigs[5]}
              stage6Config={liveStageConfigs[6]}
            />

            <div className="flex flex-col gap-1.5">
              <div className="text-xs font-semibold text-foreground">What does this stage do?</div>
              <div className="rounded-lg border bg-background p-3 text-xs leading-relaxed text-foreground">
                {activeStageGuide.whatDoesItDo}
              </div>
              {guidedMode && (
                <p className="text-xs leading-relaxed text-muted-foreground">
                  <strong className="font-semibold text-foreground">When to enable:</strong>{" "}
                  {activeStageGuide.whenToUse}
                </p>
              )}
            </div>

            <div className="flex flex-col gap-1.5">
              <div className="text-xs font-semibold text-foreground">How Data Flows</div>
              <div className="flex flex-wrap items-center gap-1.5">
                {activeStageGuide.dataFlowSteps.map((step, idx) => (
                  <div key={step.label} className="flex items-center gap-1.5">
                    <div className="flex flex-col rounded-md border bg-background px-2.5 py-1.5">
                      <span className="text-[11px] font-semibold text-foreground">
                        {step.label}
                      </span>
                      <span className="text-[10px] text-muted-foreground">{step.detail}</span>
                    </div>
                    {idx < activeStageGuide.dataFlowSteps.length - 1 && (
                      <ArrowRight
                        className="size-3.5 shrink-0 text-muted-foreground"
                        aria-hidden="true"
                      />
                    )}
                  </div>
                ))}
              </div>
            </div>

            <div className="flex flex-col gap-1.5">
              <div className="text-xs font-semibold text-foreground">Quick Tip</div>
              <div className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50/70 p-3 text-xs leading-relaxed text-amber-950">
                <Lightbulb className="mt-0.5 size-4 shrink-0 text-amber-600" aria-hidden="true" />
                <span>{activeStageGuide.quickTip}</span>
              </div>
            </div>

            <div className="flex flex-col gap-1.5">
              <div className="text-xs font-semibold text-foreground">Common Pitfalls</div>
              <ul className="flex flex-col gap-1.5">
                {activeStageGuide.commonPitfalls.map((pitfall, idx) => (
                  <li
                    key={idx}
                    className="flex items-start gap-2 rounded-md border bg-background px-2.5 py-2 text-xs text-muted-foreground"
                  >
                    <AlertTriangle
                      className="mt-0.5 size-3.5 shrink-0 text-amber-600"
                      aria-hidden="true"
                    />
                    <span>{pitfall}</span>
                  </li>
                ))}
              </ul>
            </div>

            <div className="flex flex-col gap-2">
              <div className="text-xs font-semibold text-foreground">Before / After Example</div>
              <div className="grid grid-cols-1 gap-2">
                <div className="overflow-hidden rounded-lg border bg-background">
                  <div className="border-b bg-red-50/70 px-2.5 py-1 text-[11px] font-semibold text-red-800">
                    {activeStageGuide.beforeAfter.beforeLabel}
                  </div>
                  <pre className="overflow-x-auto p-2.5 font-mono text-[11px] text-foreground">
                    {activeStageGuide.beforeAfter.beforeCode}
                  </pre>
                </div>
                <div className="overflow-hidden rounded-lg border bg-background">
                  <div className="border-b bg-emerald-50/70 px-2.5 py-1 text-[11px] font-semibold text-emerald-800">
                    {activeStageGuide.beforeAfter.afterLabel}
                  </div>
                  <pre className="overflow-x-auto p-2.5 font-mono text-[11px] text-foreground">
                    {activeStageGuide.beforeAfter.afterCode}
                  </pre>
                </div>
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="w-full"
                disabled={busy}
                onClick={() => onApplySafeExample(activeStageGuide)}
              >
                <ExternalLink className="size-3.5" aria-hidden="true" />
                <span>{activeStageGuide.safeExample.label}</span>
              </Button>
              {appliedGuideNotice && (
                <Alert variant="success" role="status">
                  <AlertDescription>{appliedGuideNotice}</AlertDescription>
                </Alert>
              )}
            </div>

            <DryRunSimulator route={activeRouteObj} stageConfigs={liveStageConfigs} />
          </TabsContent>

          <TabsContent value="effective" className="mt-0 flex min-w-0 flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-foreground">Compiled Effective Policy</h2>
              <Button
                type="button"
                size="xs"
                variant="outline"
                className="shrink-0"
                onClick={() => {
                  const text = JSON.stringify(effectivePreviewData ?? preview ?? {}, null, 2);
                  void navigator.clipboard?.writeText(text);
                  setCopiedJson(true);
                  setTimeout(() => setCopiedJson(false), 1500);
                }}
              >
                <Copy className="size-3" aria-hidden="true" />
                <span>{copiedJson ? "Copied" : "Copy JSON"}</span>
              </Button>
            </div>
            {targetSummary && (
              <div className="truncate rounded-md border bg-background px-2.5 py-1.5 text-[11px] text-muted-foreground">
                Inspecting:{" "}
                <strong className="font-mono font-semibold text-foreground">{targetSummary}</strong>
              </div>
            )}
            <p className="text-xs leading-relaxed text-muted-foreground">
              Env: <strong className="text-foreground">{env}</strong> · Precedence:{" "}
              <code className="font-mono text-[11px] text-foreground">
                Global &gt; Method &gt; Resource &gt; API
              </code>
            </p>
            <div className="max-h-[calc(100vh-240px)] w-full overflow-auto rounded-lg border bg-zinc-950">
              <pre className="p-3.5 font-mono text-[11px] leading-relaxed text-zinc-100">
                {JSON.stringify(effectivePreviewData ?? { status: "No preview loaded" }, null, 2)}
              </pre>
            </div>
          </TabsContent>

          <TabsContent value="diff" className="mt-0 flex min-w-0 flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-foreground">Draft vs Published Diff</h2>
              <Badge variant="outline" className="shrink-0 text-[11px]">
                {latestSnapshot ? `Published v${latestSnapshot.version}` : "No snapshot yet"}
              </Badge>
            </div>
            <p className="text-xs leading-relaxed text-muted-foreground">
              Comparing{" "}
              {latestSnapshot ? `published v${latestSnapshot.version}` : "empty baseline"} against{" "}
              <strong className="text-foreground">{env}</strong> draft preview ({diffSummary.added}{" "}
              added, {diffSummary.removed} removed)
            </p>
            {!diffSummary.hasChanges ? (
              <div className="rounded-lg border border-dashed py-10 text-center text-xs text-muted-foreground">
                No differences between published snapshot and draft preview.
              </div>
            ) : (
              <div
                role="region"
                aria-label="Effective policy line diff"
                className="max-h-[calc(100vh-240px)] w-full overflow-auto rounded-lg border bg-zinc-950"
              >
                <div className="min-w-max p-3 font-mono text-[11px] leading-5 text-zinc-100">
                  {diffSummary.lines.map((entry, idx) => (
                    <div
                      key={idx}
                      className={cn(
                        "flex gap-2 px-1",
                        entry.kind === "add" && "bg-emerald-950/80 text-emerald-300",
                        entry.kind === "remove" && "bg-red-950/80 text-red-300"
                      )}
                    >
                      <span className="select-none opacity-70">
                        {entry.kind === "add" ? "+" : entry.kind === "remove" ? "-" : " "}
                      </span>
                      <span className="whitespace-pre">{entry.text}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </TabsContent>
        </div>
      </Tabs>
    </aside>
  );
}
