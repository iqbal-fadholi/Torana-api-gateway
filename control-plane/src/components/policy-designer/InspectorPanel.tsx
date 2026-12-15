"use client";

import { useState } from "react";
import {
  AlertTriangle,
  BookOpen,
  Code2,
  Copy,
  GitCompare,
  Lightbulb,
  Sparkles,
} from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";
import type { JsonDiffSummary } from "@/lib/policy-designer-helpers";
import type { StagePolicyGuide } from "@/lib/policy-guides";
import HelpTooltip from "../HelpTooltip";
import type { EnvName, PreviewResult, SnapshotRecord } from "../types";

interface InspectorPanelProps {
  env: EnvName;
  targetSummary?: string;
  inspectorTab: "guide" | "effective" | "diff";
  onTabChange: (tab: "guide" | "effective" | "diff") => void;
  activeStageGuide: StagePolicyGuide;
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
  activeStageGuide,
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
    <aside className="flex h-full w-full min-w-0 flex-col overflow-hidden rounded-xl border border-border bg-zinc-50/50 shadow-xs">
      <Tabs
        value={inspectorTab}
        onValueChange={(v) => onTabChange(v as "guide" | "effective" | "diff")}
        className="flex h-full min-h-0 min-w-0 flex-col gap-0"
      >
        <div className="shrink-0 border-b bg-card px-3 py-2.5">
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

        <div className="min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto p-4">
          <TabsContent value="guide" className="mt-0 flex flex-col gap-4">
            <div className="flex flex-col gap-1.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-mono text-[11px] font-medium text-muted-foreground">
                  Stage {activeStageGuide.stage} of 8
                </span>
                <div className="inline-flex items-center gap-1">
                  <Badge
                    variant="outline"
                    className="h-5 bg-background px-2 font-mono text-[10px] font-medium text-muted-foreground"
                  >
                    Best at: {activeStageGuide.safeExample.recommendedScope}
                  </Badge>
                  <HelpTooltip
                    fieldKey="scope_precedence"
                    guidedMode={guidedMode}
                    align="right"
                  />
                </div>
              </div>
              <h2 className="text-sm font-semibold text-foreground">{activeStageGuide.title}</h2>
            </div>

            <div className="flex flex-col gap-2.5 rounded-lg border bg-background p-3.5">
              <p className="text-xs leading-relaxed text-foreground">
                {activeStageGuide.whatDoesItDo}
              </p>
              <p className="border-t pt-2.5 text-xs leading-relaxed text-muted-foreground">
                <strong className="font-medium text-foreground">When to use:</strong>{" "}
                {activeStageGuide.whenToUse}
              </p>
            </div>

            <div className="flex flex-col gap-2">
              <h3 className="text-xs font-semibold text-foreground">Usage Tips</h3>
              <div className="flex items-start gap-2 rounded-lg border border-amber-200/80 bg-amber-50/70 p-3 text-xs leading-relaxed text-amber-950">
                <Lightbulb className="mt-0.5 size-3.5 shrink-0 text-amber-600" aria-hidden="true" />
                <span>{activeStageGuide.quickTip}</span>
              </div>
              {activeStageGuide.commonPitfalls.length > 0 && (
                <div className="flex flex-col gap-1.5 rounded-lg border bg-background p-3">
                  <span className="text-[11px] font-medium text-muted-foreground">Watch out</span>
                  <ul className="flex flex-col gap-1.5">
                    {activeStageGuide.commonPitfalls.map((pitfall, idx) => (
                      <li
                        key={idx}
                        className="flex items-start gap-2 text-xs leading-relaxed text-muted-foreground"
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
              )}
            </div>

            <div className="flex flex-col gap-2 border-t pt-3">
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="w-full bg-background"
                disabled={busy}
                onClick={() => onApplySafeExample(activeStageGuide)}
              >
                <Sparkles className="size-3.5" aria-hidden="true" />
                <span>{activeStageGuide.safeExample.label}</span>
              </Button>
              <p className="text-center text-[11px] text-muted-foreground">
                Populates the Stage {activeStageGuide.stage} form with a recommended starter config.
              </p>
              {appliedGuideNotice && (
                <Alert variant="success" role="status">
                  <AlertDescription>{appliedGuideNotice}</AlertDescription>
                </Alert>
              )}
            </div>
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
            <div className="w-full overflow-x-auto rounded-lg border bg-zinc-950">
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
                className="w-full overflow-x-auto rounded-lg border bg-zinc-950"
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
