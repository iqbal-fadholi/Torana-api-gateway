"use client";

import { CheckCircle2, Circle, Rocket, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import { cn } from "@/lib/utils";
import type { OnboardingChecklistSummary, OnboardingStepStatus } from "@/lib/onboarding-and-recipes";

interface OnboardingChecklistProps {
  summary: OnboardingChecklistSummary;
  busy?: boolean;
  onAction: (stepId: OnboardingStepStatus["id"]) => void;
  onDismiss: () => void;
}

export default function OnboardingChecklist({
  summary,
  busy = false,
  onAction,
  onDismiss,
}: OnboardingChecklistProps) {
  const pct =
    summary.totalCount > 0
      ? Math.round((summary.completedCount / summary.totalCount) * 100)
      : 0;

  return (
    <Card
      className="gap-4 border-border bg-zinc-50/70 py-4"
      aria-label="First-Run Onboarding Checklist"
    >
      <CardHeader className="flex flex-row items-center justify-between gap-4 px-5 pb-0">
        <div className="flex items-center gap-3">
          <span className="inline-flex size-8 items-center justify-center rounded-lg bg-primary text-primary-foreground">
            <Rocket className="size-4" aria-hidden="true" />
          </span>
          <div className="flex flex-col gap-1">
            <div className="flex items-center gap-2">
              <CardTitle className="text-sm">Getting Started Checklist</CardTitle>
              <Badge variant="secondary" className="text-[11px] font-medium">
                {summary.completedCount}/{summary.totalCount} completed
              </Badge>
            </div>
            <Progress value={pct} className="h-1.5 w-40" />
          </div>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={onDismiss}
          aria-label="Dismiss Onboarding Checklist"
        >
          <X className="size-3.5" aria-hidden="true" />
          <span>Dismiss</span>
        </Button>
      </CardHeader>

      <CardContent className="grid grid-cols-1 gap-3 px-5 sm:grid-cols-2 xl:grid-cols-4">
        {summary.steps.map((step) => (
          <div
            key={step.id}
            className={cn(
              "flex flex-col justify-between gap-3 rounded-lg border bg-background p-3.5 transition-colors",
              step.completed && "border-emerald-200/80 bg-emerald-50/30"
            )}
          >
            <div className="flex flex-col gap-1.5">
              <div className="flex items-center gap-2">
                {step.completed ? (
                  <CheckCircle2
                    className="size-4 shrink-0 text-emerald-600"
                    aria-hidden="true"
                  />
                ) : (
                  <Circle
                    className="size-4 shrink-0 text-muted-foreground"
                    aria-hidden="true"
                  />
                )}
                <span className="text-xs font-semibold text-foreground">
                  {step.title}
                </span>
              </div>
              <p className="text-xs leading-relaxed text-muted-foreground">
                {step.description}
              </p>
            </div>
            <Button
              type="button"
              size="xs"
              variant={step.completed ? "outline" : "default"}
              className="w-fit"
              disabled={busy}
              onClick={() => onAction(step.id)}
            >
              {step.completed ? "Review" : step.actionLabel}
            </Button>
          </div>
        ))}
      </CardContent>
    </Card>
  );
}
