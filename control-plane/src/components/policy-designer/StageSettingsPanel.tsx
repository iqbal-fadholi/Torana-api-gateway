"use client";

import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  GitBranch,
  RotateCcw,
  Trash2,
} from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import HelpTooltip from "../HelpTooltip";
import { StageIcon } from "../icons";
import type {
  ApiRecord,
  ApplicationRecord,
  DesignerTarget,
  PolicyRecord,
  PolicyScopeType,
  RouteRecord,
  StageDefinition,
} from "../types";
import { StageStructuredForm } from "./StageStructuredForm";
import {
  STAGE_ICON_TONES,
  describePolicyOrigin,
  describeSaveScopePreview,
  scopeBadgeVariant,
  scopeLabel,
  type StageOverrideStatus,
} from "./utils";

interface StageSettingsPanelProps {
  def: StageDefinition;
  target: DesignerTarget;
  activeRec: PolicyRecord | null;
  anyRec: PolicyRecord | null;
  hasOwnPolicy: boolean;
  overrideStatus?: StageOverrideStatus;
  onJumpToTarget?: (target: DesignerTarget) => void;
  isModified: boolean;
  isPendingDelete: boolean;
  targetScopeType: PolicyScopeType;
  editEnabled: boolean;
  editPriority: number;
  rawJsonMode: boolean;
  rawJsonText: string;
  rawJsonError: string | null;
  draftConfig: Record<string, unknown>;
  apis: ApiRecord[];
  routes: RouteRecord[];
  apps: ApplicationRecord[];
  guidedMode: boolean;
  busy: boolean;
  onSelectStage: (stage: number) => void;
  onToggleRawJson: () => void;
  onRawJsonChange: (text: string) => void;
  onPriorityChange: (priority: number) => void;
  onUpdateDraft: (patch: Record<string, unknown>) => void;
  onReplaceDraft: (nextConfig: Record<string, unknown>) => void;
  onEditEnabledChange: (enabled: boolean) => void;
  onResetStage: () => void;
  onToggleMarkDelete: () => void;
}

export function StageSettingsPanel({
  def,
  target,
  activeRec,
  anyRec,
  hasOwnPolicy,
  overrideStatus,
  onJumpToTarget,
  isModified,
  isPendingDelete,
  targetScopeType,
  editEnabled,
  editPriority,
  rawJsonMode,
  rawJsonText,
  rawJsonError,
  draftConfig,
  apis,
  routes,
  apps,
  guidedMode,
  busy,
  onSelectStage,
  onToggleRawJson,
  onRawJsonChange,
  onPriorityChange,
  onUpdateDraft,
  onReplaceDraft,
  onEditEnabledChange,
  onResetStage,
  onToggleMarkDelete,
}: StageSettingsPanelProps) {
  const hasBuiltInDefault = def.stage === 1 || def.stage === 7 || def.stage === 8;
  const isDefaultOnly = !editEnabled && !activeRec && hasBuiltInDefault;
  const isOn = (!isPendingDelete && editEnabled) || isDefaultOnly;
  const displayedScope = activeRec?.scopeType ?? anyRec?.scopeType ?? null;
  const originSummary = describePolicyOrigin(target, activeRec, anyRec, def.stage, apis, routes);
  const saveTargetPreview = describeSaveScopePreview(targetScopeType, target, apis, routes);

  return (
    <section
      id={`stage-panel-${def.stage}`}
      role="region"
      aria-label={`${def.name} Settings`}
      className="flex min-w-0 flex-col overflow-hidden rounded-xl border border-border bg-card shadow-xs"
    >
      {/* Stage Settings Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b bg-zinc-50/85 px-5 py-3.5">
        <div className="flex min-w-0 items-center gap-3">
          <span
            className={cn(
              "inline-flex size-9 shrink-0 items-center justify-center rounded-lg border",
              STAGE_ICON_TONES[def.stage] ?? "border-border bg-secondary text-foreground"
            )}
          >
            <StageIcon stage={def.stage} />
          </span>
          <div className="flex min-w-0 flex-col">
            <div className="flex flex-wrap items-center gap-1.5">
              <h2 className="text-sm font-semibold text-foreground">{def.name} Settings</h2>
              <Badge variant="outline" className="font-mono text-[10px]">
                Stage {def.stage} of 8
              </Badge>
              <Badge
                variant="outline"
                className={cn(
                  "text-[10px] font-medium",
                  isPendingDelete
                    ? "border-red-200 bg-red-50 text-red-700"
                    : isOn
                      ? "border-emerald-200 bg-emerald-50 text-emerald-700"
                      : "border-zinc-200 bg-zinc-100 text-zinc-600"
                )}
              >
                {isPendingDelete
                  ? "Pending Removal"
                  : isDefaultOnly
                    ? "Best-Practice Default"
                    : isOn
                      ? "Active"
                      : "Bypassed"}
              </Badge>
              <Badge variant={scopeBadgeVariant(displayedScope)} className="text-[10px]">
                {displayedScope
                  ? scopeLabel(displayedScope)
                  : hasBuiltInDefault
                    ? "Default"
                    : "Unconfigured"}
              </Badge>
              {isModified && !isPendingDelete && (
                <Badge variant="warning" className="text-[10px]">
                  Modified
                </Badge>
              )}
            </div>
            <p className="mt-0.5 text-xs text-muted-foreground">{originSummary}</p>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-2.5">
          <span className="text-xs font-medium text-foreground">Stage Enabled</span>
          <Switch
            aria-label="Stage Enabled"
            checked={!isPendingDelete && editEnabled}
            disabled={busy || isPendingDelete}
            onCheckedChange={onEditEnabledChange}
          />
        </div>
      </div>

      {/* Form Body */}
      <div className="flex flex-col gap-4 p-5">
        {isPendingDelete && (
          <Alert variant="warning">
            <AlertTriangle className="size-4" aria-hidden="true" />
            <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
              <span>
                This {target.kind === "ROUTE" ? "route override" : "API stage policy"} will be
                removed when you click <strong>Save Policy Flow</strong>.
              </span>
              <Button
                type="button"
                size="xs"
                variant="outline"
                className="bg-background"
                onClick={onToggleMarkDelete}
              >
                Undo Remove
              </Button>
            </AlertDescription>
          </Alert>
        )}

        <p className="text-xs leading-relaxed text-muted-foreground">{def.description}</p>

        {/* Read-Only Scope Indicator & Raw JSON Switcher */}
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-muted/30 px-3.5 py-2">
          <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
            <span className="font-medium">Saving to:</span>
            <span className="font-medium text-foreground">{saveTargetPreview}</span>
            <HelpTooltip fieldKey="scope_precedence" guidedMode={guidedMode} />
          </div>
          <Button type="button" size="xs" variant="outline" onClick={onToggleRawJson}>
            {rawJsonMode ? "Form View" : "Raw JSON"}
          </Button>
        </div>

        {/* Override Relationship Banner */}
        {overrideStatus &&
          (overrideStatus.overridesHigher || overrideStatus.childOverrides.length > 0) && (
            <div className="flex flex-col gap-2 rounded-lg border border-amber-200/80 bg-amber-50/50 px-3.5 py-2.5 text-xs">
              {overrideStatus.overridesHigher && (
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="inline-flex items-center gap-1 font-medium text-amber-900">
                    <ArrowUpRight className="size-3.5 shrink-0" aria-hidden="true" />
                    <span>{overrideStatus.overridesHigherLabel}:</span>
                  </span>
                  <span className="text-amber-800">
                    This setting replaces the parent API default for this route.
                  </span>
                  {onJumpToTarget &&
                    overrideStatus.higherLevelPolicies.map((parent) => (
                      <button
                        key={parent.policyId}
                        type="button"
                        onClick={() => onJumpToTarget(parent.target)}
                        className="inline-flex items-center rounded-md border border-amber-300/80 bg-background px-2 py-0.5 font-mono text-[11px] font-medium text-foreground transition-colors hover:bg-amber-100/70"
                      >
                        View {parent.label}
                      </button>
                    ))}
                </div>
              )}

              {overrideStatus.childOverrides.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="inline-flex items-center gap-1 font-medium text-amber-900">
                    <GitBranch className="size-3.5 shrink-0" aria-hidden="true" />
                    <span>
                      {overrideStatus.hasActiveSettingOverriddenByChildren
                        ? "Overridden on route(s):"
                        : "Custom route override(s):"}
                    </span>
                  </span>
                  {overrideStatus.childOverrides.map((child) =>
                    onJumpToTarget ? (
                      <button
                        key={child.policyId}
                        type="button"
                        onClick={() => onJumpToTarget(child.target)}
                        className="inline-flex items-center rounded-md border border-amber-300/80 bg-background px-2 py-0.5 font-mono text-[11px] font-medium text-foreground transition-colors hover:bg-amber-100/70"
                      >
                        {child.label}
                      </button>
                    ) : (
                      <Badge
                        key={child.policyId}
                        variant="outline"
                        className="bg-background font-mono text-[11px]"
                      >
                        {child.label}
                      </Badge>
                    )
                  )}
                </div>
              )}
            </div>
          )}

        {/* Structured Form or Raw JSON */}
        <div className={cn(isPendingDelete && "pointer-events-none opacity-50")}>
          {rawJsonMode ? (
            <div className="flex flex-col gap-3">
              <div className="grid gap-1.5">
                <Label>Policy Config JSON (supports {"${alias.NAME}"})</Label>
                <Textarea
                  className="min-h-[220px] font-mono text-xs"
                  value={rawJsonText}
                  onChange={(e) => onRawJsonChange(e.target.value)}
                />
                {rawJsonError && <div className="text-xs text-destructive">{rawJsonError}</div>}
              </div>
              <div className="grid gap-1.5">
                <Label>Priority</Label>
                <Input
                  type="number"
                  className="w-32 font-mono"
                  value={editPriority}
                  onChange={(e) => onPriorityChange(Number(e.target.value))}
                />
              </div>
            </div>
          ) : (
            <StageStructuredForm
              stage={def.stage}
              config={draftConfig}
              apps={apps}
              guidedMode={guidedMode}
              onUpdate={onUpdateDraft}
              onReplace={onReplaceDraft}
            />
          )}
        </div>

        <Separator />

        {/* Footer: Prev/Next Stepper + Reset Stage / Remove Policy */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="inline-flex items-center gap-1">
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={def.stage <= 1}
              onClick={() => onSelectStage(Math.max(1, def.stage - 1))}
            >
              <ArrowLeft className="size-3" aria-hidden="true" />
              <span>Prev Stage</span>
            </Button>
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={def.stage >= 8}
              onClick={() => onSelectStage(Math.min(8, def.stage + 1))}
            >
              <span>Next Stage</span>
              <ArrowRight className="size-3" aria-hidden="true" />
            </Button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {isModified && (
              <Button
                type="button"
                size="xs"
                variant="ghost"
                disabled={busy}
                onClick={onResetStage}
              >
                <RotateCcw className="size-3" aria-hidden="true" />
                <span>Reset Stage</span>
              </Button>
            )}

            {hasOwnPolicy && (
              <Button
                type="button"
                size="xs"
                variant="outline"
                className={cn(
                  isPendingDelete
                    ? "border-amber-300 text-amber-800 hover:bg-amber-50"
                    : "border-red-200 text-red-700 hover:bg-red-50 hover:text-red-800"
                )}
                disabled={busy}
                onClick={onToggleMarkDelete}
              >
                <Trash2 className="size-3" aria-hidden="true" />
                <span>
                  {isPendingDelete
                    ? "Undo Remove"
                    : target.kind === "ROUTE"
                      ? "Remove Override"
                      : "Remove Policy"}
                </span>
              </Button>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
