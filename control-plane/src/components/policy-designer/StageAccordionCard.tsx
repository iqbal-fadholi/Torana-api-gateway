"use client";

import { AlertTriangle, ArrowUpRight, GitBranch, Trash2 } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent } from "@/components/ui/collapsible";
import { ConfirmAlertDialog } from "@/components/ui/confirm-dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import HelpTooltip from "../HelpTooltip";
import { ChevronDownIcon, StageIcon } from "../icons";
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
  scopeBadgeVariant,
  scopeLabel,
  type StageOverrideStatus,
} from "./utils";

function describePolicyOrigin(
  target: DesignerTarget,
  activeRec: PolicyRecord | null,
  anyRec: PolicyRecord | null,
  stage: number,
  apis: ApiRecord[],
  routes: RouteRecord[]
): string {
  const rec = activeRec ?? anyRec;
  if (!rec) {
    if (stage === 7 || stage === 8) {
      return "Gateway default active (Global)";
    }
    return "Not configured — click to add";
  }

  const statePrefix = rec.enabled ? "" : "Disabled · ";

  if (rec.scopeType === "GLOBAL") {
    if (target.kind === "GLOBAL") return `${statePrefix}Defined globally (all APIs & routes)`;
    return `${statePrefix}Inherited from Global (highest precedence)`;
  }

  if (rec.scopeType === "API") {
    const api = apis.find((a) => a.id === rec.scopeId);
    const apiName = api?.name ?? "API";
    if (target.kind === "API") {
      const count = routes.filter((r) => r.apiId === target.apiId).length;
      return `${statePrefix}Defined on this API (${count} ${count === 1 ? "route" : "routes"})`;
    }
    return `${statePrefix}Inherited from API · ${apiName}`;
  }

  if (rec.scopeType === "RESOURCE") {
    return `${statePrefix}Defined on path resource`;
  }

  // METHOD
  return `${statePrefix}Defined on this Method`;
}

function describeSaveScopePreview(
  scopeType: PolicyScopeType,
  target: DesignerTarget,
  apis: ApiRecord[],
  routes: RouteRecord[]
): string {
  if (scopeType === "GLOBAL") {
    return `All ${apis.length} APIs & ${routes.length} routes`;
  }
  if (scopeType === "API") {
    const apiId =
      target.kind === "API"
        ? target.apiId
        : target.kind === "ROUTE"
          ? routes.find((r) => r.id === target.routeId)?.apiId
          : apis[0]?.id;
    const api = apis.find((a) => a.id === apiId);
    const count = api ? routes.filter((r) => r.apiId === api.id).length : 0;
    return api
      ? `Entire API: ${api.name} (${count} ${count === 1 ? "route" : "routes"})`
      : "Entire API";
  }
  const route =
    target.kind === "ROUTE"
      ? routes.find((r) => r.id === target.routeId)
      : target.kind === "API"
        ? routes.find((r) => r.apiId === target.apiId)
        : routes[0];
  if (scopeType === "RESOURCE") {
    return route ? `All HTTP methods on ${route.pathPattern}` : "All methods on path";
  }
  return route ? `Only ${route.method} ${route.pathPattern}` : "Single route method";
}

interface StageAccordionCardProps {
  def: StageDefinition;
  target: DesignerTarget;
  activeRec: PolicyRecord | null;
  anyRec: PolicyRecord | null;
  overrideStatus?: StageOverrideStatus;
  onJumpToTarget?: (target: DesignerTarget) => void;
  isExpanded: boolean;
  isDirty: boolean;
  pendingSwitchTarget: number | "COLLAPSE" | null;
  editPolicyId: string | undefined;
  editScopeType: PolicyScopeType;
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
  onRequestToggle: (stage: number) => void;
  onTogglePolicy: (policy: PolicyRecord) => Promise<void>;
  onCancelPendingSwitch: () => void;
  onConfirmDiscardAndSwitch: () => void;
  onScopeSwitch: (scope: PolicyScopeType) => void;
  onToggleRawJson: () => void;
  onRawJsonChange: (text: string) => void;
  onPriorityChange: (priority: number) => void;
  onUpdateDraft: (patch: Record<string, unknown>) => void;
  onReplaceDraft: (nextConfig: Record<string, unknown>) => void;
  onEditEnabledChange: (enabled: boolean) => void;
  onDeletePolicy: (policyId: string) => Promise<void>;
  onCancelInspector: () => void;
  onSaveInspector: (e: React.FormEvent) => Promise<void>;
}

export function StageAccordionCard({
  def,
  target,
  activeRec,
  anyRec,
  overrideStatus,
  onJumpToTarget,
  isExpanded,
  isDirty,
  pendingSwitchTarget,
  editPolicyId,
  editScopeType,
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
  onRequestToggle,
  onTogglePolicy,
  onCancelPendingSwitch,
  onConfirmDiscardAndSwitch,
  onScopeSwitch,
  onToggleRawJson,
  onRawJsonChange,
  onPriorityChange,
  onUpdateDraft,
  onReplaceDraft,
  onEditEnabledChange,
  onDeletePolicy,
  onCancelInspector,
  onSaveInspector,
}: StageAccordionCardProps) {
  const isOn = Boolean(activeRec) || def.stage === 7 || def.stage === 8;
  const displayedScope = activeRec?.scopeType ?? anyRec?.scopeType ?? null;
  const originSummary = describePolicyOrigin(target, activeRec, anyRec, def.stage, apis, routes);
  const saveTargetPreview = describeSaveScopePreview(editScopeType, target, apis, routes);

  return (
    <Collapsible
      open={isExpanded}
      className={cn(
        "overflow-hidden rounded-xl border bg-card transition-all",
        isExpanded
          ? "border-zinc-400 shadow-sm ring-1 ring-zinc-900/10"
          : "border-border shadow-xs hover:border-zinc-300"
      )}
    >
      <div
        role="button"
        tabIndex={0}
        aria-expanded={isExpanded}
        aria-controls={`stage-panel-${def.stage}`}
        onClick={() => onRequestToggle(def.stage)}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onRequestToggle(def.stage);
          }
        }}
        className={cn(
          "flex cursor-pointer items-center justify-between gap-3 px-4 py-3 transition-colors",
          isExpanded ? "border-b bg-zinc-50/90" : "bg-card hover:bg-muted/30"
        )}
      >
        <div className="flex min-w-0 items-center gap-3">
          <span
            className={cn(
              "inline-flex size-8 shrink-0 items-center justify-center rounded-lg border",
              STAGE_ICON_TONES[def.stage] ?? "bg-secondary text-foreground border-border"
            )}
          >
            <StageIcon stage={def.stage} />
          </span>
          <div className="flex min-w-0 flex-col">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="truncate text-sm font-semibold text-foreground">
                {def.stage}. {def.name}
              </span>
              {overrideStatus?.overridesHigherLabel && (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Badge
                      variant="outline"
                      onClick={(e) => e.stopPropagation()}
                      className={cn(
                        "gap-1 text-[10px] font-medium",
                        overrideStatus.globalTakesPrecedence
                          ? "border-violet-200 bg-violet-50 text-violet-800"
                          : "border-amber-200 bg-amber-50 text-amber-800"
                      )}
                    >
                      <ArrowUpRight className="size-2.5" aria-hidden="true" />
                      <span>{overrideStatus.overridesHigherLabel}</span>
                    </Badge>
                  </TooltipTrigger>
                  <TooltipContent className="max-w-xs">
                    {overrideStatus.globalTakesPrecedence
                      ? "This level defines a custom override while a Global policy is also active. Note: per compiler precedence (Global > Method > Resource > API), Global wins while enabled."
                      : "This level overrides the higher-level policy configured on the parent API."}
                  </TooltipContent>
                </Tooltip>
              )}
              {overrideStatus?.overriddenByChildrenLabel && (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Badge
                      variant="outline"
                      onClick={(e) => e.stopPropagation()}
                      className={cn(
                        "gap-1 text-[10px] font-medium",
                        overrideStatus.hasActiveSettingOverriddenByChildren
                          ? "border-amber-200 bg-amber-50 text-amber-800"
                          : "border-sky-200 bg-sky-50 text-sky-700"
                      )}
                    >
                      <GitBranch className="size-2.5" aria-hidden="true" />
                      <span>{overrideStatus.overriddenByChildrenLabel}</span>
                    </Badge>
                  </TooltipTrigger>
                  <TooltipContent className="max-w-xs">
                    <div className="flex flex-col gap-1">
                      <span className="font-medium">
                        {overrideStatus.hasActiveSettingOverriddenByChildren
                          ? "Inner level override(s) detected:"
                          : "Inner level custom setting(s):"}
                      </span>
                      <span>
                        {overrideStatus.childOverrides
                          .slice(0, 4)
                          .map((c) => c.label)
                          .join(", ")}
                        {overrideStatus.childOverrides.length > 4
                          ? ` +${overrideStatus.childOverrides.length - 4} more`
                          : ""}
                      </span>
                    </div>
                  </TooltipContent>
                </Tooltip>
              )}
              {isExpanded && isDirty && (
                <Badge variant="warning" className="text-[10px]">
                  Unsaved
                </Badge>
              )}
            </div>
            <span className="truncate text-[11px] text-muted-foreground">{originSummary}</span>
          </div>
        </div>

        <div
          className="flex shrink-0 items-center gap-2.5"
          onClick={(e) => e.stopPropagation()}
        >
          <Badge variant={scopeBadgeVariant(displayedScope)} className="text-[11px]">
            {displayedScope
              ? scopeLabel(displayedScope)
              : def.stage === 7 || def.stage === 8
                ? "Global"
                : "Unconfigured"}
          </Badge>

          <Switch
            aria-label={`Toggle ${def.name}`}
            checked={isOn}
            disabled={busy}
            onCheckedChange={() => {
              if (anyRec) {
                void onTogglePolicy(anyRec);
              } else {
                onRequestToggle(def.stage);
              }
            }}
          />

          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={`${isExpanded ? "Collapse" : "Configure"} ${def.name}`}
                onClick={() => onRequestToggle(def.stage)}
              >
                <span
                  className={cn(
                    "inline-flex transition-transform duration-150",
                    isExpanded && "rotate-180 text-foreground"
                  )}
                >
                  <ChevronDownIcon size={15} />
                </span>
              </Button>
            </TooltipTrigger>
            <TooltipContent>
              {isExpanded ? `Collapse ${def.name}` : `Configure ${def.name}`}
            </TooltipContent>
          </Tooltip>
        </div>
      </div>

      <CollapsibleContent
        id={`stage-panel-${def.stage}`}
        role="region"
        aria-label={`${def.name} Settings`}
        className="bg-background p-4"
      >
          {pendingSwitchTarget !== null && (
            <Alert variant="warning" className="mb-4">
              <AlertTriangle className="size-4" aria-hidden="true" />
              <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
                <span>
                  Stage {def.stage} ({def.name}) has unsaved changes.
                </span>
                <div className="flex items-center gap-2">
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    onClick={onCancelPendingSwitch}
                  >
                    Stay &amp; Save
                  </Button>
                  <Button
                    type="button"
                    size="xs"
                    variant="destructive"
                    onClick={onConfirmDiscardAndSwitch}
                  >
                    {pendingSwitchTarget === "COLLAPSE"
                      ? "Discard & Collapse"
                      : `Discard & Switch to Stage ${pendingSwitchTarget}`}
                  </Button>
                </div>
              </AlertDescription>
            </Alert>
          )}

          <form className="flex flex-col gap-4" onSubmit={(e) => void onSaveInspector(e)}>
            <div className="flex items-baseline justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold text-foreground">{def.name} Settings</h2>
                <p className="mt-0.5 text-xs text-muted-foreground">{def.description}</p>
              </div>
              <Badge variant="outline" className="shrink-0 text-[11px]">
                Stage {def.stage} of 8
              </Badge>
            </div>

            {/* Scope & Raw JSON Switcher */}
            <div className="flex flex-col gap-2 rounded-lg border bg-muted/30 px-3 py-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground">
                    <span>Save to Scope:</span>
                    <HelpTooltip fieldKey="scope_precedence" guidedMode={guidedMode} />
                  </span>
                  <Select
                    value={def.stage === 1 ? "GLOBAL" : editScopeType}
                    disabled={def.stage === 1}
                    onValueChange={(v) => onScopeSwitch(v as PolicyScopeType)}
                  >
                    <SelectTrigger
                      aria-label="Policy Scope"
                      size="sm"
                      className="h-7 w-[225px] bg-background text-xs"
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="GLOBAL">GLOBAL — All APIs &amp; routes</SelectItem>
                      <SelectItem value="API" disabled={apis.length === 0}>
                        API — Entire API
                      </SelectItem>
                      <SelectItem value="RESOURCE" disabled={routes.length === 0}>
                        RESOURCE — All methods on path
                      </SelectItem>
                      <SelectItem value="METHOD" disabled={routes.length === 0}>
                        METHOD — Single method + path
                      </SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <Button type="button" size="xs" variant="outline" onClick={onToggleRawJson}>
                  {rawJsonMode ? "Form View" : "Raw JSON"}
                </Button>
              </div>
              <div className="text-[11px] text-muted-foreground">
                Will apply to:{" "}
                <span className="font-medium text-foreground">{saveTargetPreview}</span>
                {def.stage === 1 && " (Stage 1 Threat Protection is always Global)"}
              </div>
            </div>

            {overrideStatus &&
              (overrideStatus.overridesHigher || overrideStatus.childOverrides.length > 0) && (
                <div className="flex flex-col gap-2 rounded-lg border border-amber-200/80 bg-amber-50/50 px-3 py-2.5 text-xs">
                  {overrideStatus.overridesHigher && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="inline-flex items-center gap-1 font-medium text-amber-900">
                        <ArrowUpRight className="size-3.5 shrink-0" aria-hidden="true" />
                        <span>{overrideStatus.overridesHigherLabel}:</span>
                      </span>
                      <span className="text-amber-800">
                        {overrideStatus.globalTakesPrecedence
                          ? "Higher-level policy exists (Global takes precedence while enabled under Global > Method > Resource > API)."
                          : "This setting replaces the parent API policy for this route."}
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
                            ? "Overridden in inner level(s):"
                            : "Custom inner level(s):"}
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

            {rawJsonMode ? (
              <div className="flex flex-col gap-3">
                <div className="grid gap-1.5">
                  <Label>Policy Config JSON (supports {"${alias.NAME}"})</Label>
                  <Textarea
                    className="min-h-[220px] font-mono text-xs"
                    value={rawJsonText}
                    onChange={(e) => onRawJsonChange(e.target.value)}
                  />
                  {rawJsonError && (
                    <div className="text-xs text-destructive">{rawJsonError}</div>
                  )}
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

            <Separator />

            <div className="flex items-center justify-between gap-3">
              <span className="text-xs font-medium text-foreground">Stage Enabled</span>
              <Switch
                aria-label="Stage Enabled"
                checked={editEnabled}
                onCheckedChange={onEditEnabledChange}
              />
            </div>

            <Separator />

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                {editPolicyId && (
                  <ConfirmAlertDialog
                    trigger={
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        className="border-red-200 text-red-700 hover:bg-red-50 hover:text-red-800"
                        disabled={busy}
                      >
                        <Trash2 className="size-3" aria-hidden="true" />
                        <span>Delete</span>
                      </Button>
                    }
                    title={`Delete Stage ${def.stage} Policy?`}
                    description={`This will remove the ${editScopeType} override for ${def.name}. You can re-create it anytime.`}
                    confirmLabel="Delete Policy"
                    disabled={busy}
                    onConfirm={() => onDeletePolicy(editPolicyId)}
                  />
                )}
              </div>
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={onCancelInspector}
                >
                  Cancel
                </Button>
                <Button type="submit" size="sm" disabled={busy}>
                  Save Changes
                </Button>
              </div>
            </div>
          </form>
      </CollapsibleContent>
    </Collapsible>
  );
}
