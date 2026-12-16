"use client";

import { useMemo, useState } from "react";
import {
  ArrowUpRight,
  Check,
  ChevronsUpDown,
  GitBranch,
  Layers,
  Play,
  RotateCcw,
  Route as RouteIcon,
  Save,
  Sparkles,
  Users,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { MethodBadge } from "@/components/ui/method-badge";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { POLICY_PRESETS, type PolicyPreset } from "@/lib/policy-designer-helpers";
import { cn } from "@/lib/utils";
import { AlertIcon, CheckCircleIcon } from "../icons";
import type { ApiRecord, DesignerTarget, EnvName, PolicyRecord, RouteRecord } from "../types";
import { summarizeOverridesForTarget } from "./utils";

interface TargetContextCardProps {
  env: EnvName;
  embedded?: boolean;
  apis: ApiRecord[];
  routes: RouteRecord[];
  policies?: PolicyRecord[];
  target: DesignerTarget;
  conflictCount: number;
  dirtyCount: number;
  busy: boolean;
  savingFlow: boolean;
  onChangeTarget?: (target: DesignerTarget) => void;
  onRefreshPreview: () => void;
  onDiscardFlow: () => void;
  onSaveFlow: () => void;
  onApplyPreset: (preset: PolicyPreset) => void;
  onOpenConsumers?: () => void;
  onOpenPlayground?: (route: RouteRecord | null) => void;
}

export function TargetContextCard({
  env,
  embedded = false,
  apis,
  routes,
  policies = [],
  target,
  conflictCount,
  dirtyCount,
  busy,
  savingFlow,
  onChangeTarget,
  onRefreshPreview,
  onDiscardFlow,
  onSaveFlow,
  onApplyPreset,
  onOpenConsumers,
  onOpenPlayground,
}: TargetContextCardProps) {
  const [routePickerOpen, setRoutePickerOpen] = useState(false);

  const selectedRoute = useMemo(
    () => (target.kind === "ROUTE" ? routes.find((r) => r.id === target.routeId) ?? null : null),
    [routes, target]
  );

  const selectedApi = useMemo(() => {
    if (target.kind === "API") {
      return apis.find((a) => a.id === target.apiId) ?? null;
    }
    if (selectedRoute) {
      return apis.find((a) => a.id === selectedRoute.apiId) ?? null;
    }
    return null;
  }, [apis, selectedRoute, target]);

  const routesForSelectedApi = useMemo(() => {
    if (!selectedApi) return [];
    return routes.filter((r) => r.apiId === selectedApi.id);
  }, [routes, selectedApi]);

  function switchLevel(nextKind: DesignerTarget["kind"]) {
    if (!onChangeTarget || !selectedApi) return;
    if (nextKind === "API") {
      onChangeTarget({ kind: "API", apiId: selectedApi.id });
      return;
    }
    const firstRoute = routesForSelectedApi[0];
    if (firstRoute) {
      onChangeTarget({ kind: "ROUTE", routeId: firstRoute.id });
    }
  }

  function handleSelectRoute(route: RouteRecord) {
    setRoutePickerOpen(false);
    onChangeTarget?.({ kind: "ROUTE", routeId: route.id });
  }

  const scopePill =
    target.kind === "API"
      ? {
          className: "border-sky-200 bg-sky-50 text-sky-800",
          label: "API DEFAULT",
          icon: <Layers className="size-3 text-sky-700" aria-hidden="true" />,
        }
      : {
          className: "border-emerald-200 bg-emerald-50 text-emerald-800",
          label: "ROUTE OVERRIDE",
          icon: <RouteIcon className="size-3 text-emerald-700" aria-hidden="true" />,
        };

  const quickRoutesPreview = routesForSelectedApi.slice(0, 4);
  const remainingRoutesCount = Math.max(0, routesForSelectedApi.length - quickRoutesPreview.length);
  const overrideSummary = useMemo(
    () => summarizeOverridesForTarget({ target, policies, apis, routes }),
    [apis, policies, routes, target]
  );
  const hasUnsavedChanges = dirtyCount > 0;

  return (
    <section
      aria-label="Policy Flow Controls and Target Context"
      className="flex flex-col overflow-hidden rounded-xl border border-border bg-card shadow-xs"
    >
      {/* Row 1: Flow Status & Primary Actions */}
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
        <div className="flex flex-wrap items-center gap-2">
          {embedded ? (
            <h2 className="text-sm font-semibold tracking-tight text-foreground">
              8-Stage Policy Flow
            </h2>
          ) : (
            <h1 className="text-lg font-semibold tracking-tight text-foreground">
              API Gateway Policy Designer
            </h1>
          )}

          <Badge
            variant="outline"
            className={cn("gap-1 font-mono text-[10px] font-semibold", scopePill.className)}
          >
            {scopePill.icon}
            <span>{scopePill.label}</span>
          </Badge>

          <Badge variant="secondary" className="font-mono text-[10px]">
            {env}
          </Badge>

          {hasUnsavedChanges ? (
            <Badge variant="warning" className="font-mono text-[10px]">
              {dirtyCount} {dirtyCount === 1 ? "unsaved stage" : "unsaved stages"}
            </Badge>
          ) : (
            <span className="text-[11px] text-muted-foreground">All changes saved</span>
          )}

          {overrideSummary.overridesHigherStages > 0 && (
            <Badge
              variant="outline"
              className="gap-1 border-amber-200 bg-amber-50 text-[10px] font-medium text-amber-800"
            >
              <ArrowUpRight className="size-2.5" aria-hidden="true" />
              <span>
                {overrideSummary.overridesHigherStages}{" "}
                {overrideSummary.overridesHigherStages === 1 ? "stage overrides" : "stages override"}{" "}
                API default
              </span>
            </Badge>
          )}
          {overrideSummary.overriddenByChildrenStages > 0 && (
            <Badge
              variant="outline"
              className="gap-1 border-amber-200 bg-amber-50 text-[10px] font-medium text-amber-800"
            >
              <GitBranch className="size-2.5" aria-hidden="true" />
              <span>
                {overrideSummary.overriddenByChildrenStages}{" "}
                {overrideSummary.overriddenByChildrenStages === 1 ? "stage" : "stages"} overridden
                by routes
              </span>
            </Badge>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {onOpenPlayground && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                const routeObj =
                  target.kind === "ROUTE"
                    ? routes.find((r) => r.id === target.routeId) ?? null
                    : routes.find((r) => r.apiId === target.apiId) ?? routes[0] ?? null;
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
                onClick={onRefreshPreview}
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

          {hasUnsavedChanges && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={onDiscardFlow}
            >
              <RotateCcw className="size-3.5" aria-hidden="true" />
              <span>Discard</span>
            </Button>
          )}

          <Button
            type="button"
            size="sm"
            disabled={busy || !hasUnsavedChanges}
            onClick={onSaveFlow}
          >
            <Save className="size-3.5" aria-hidden="true" />
            <span>
              {savingFlow
                ? "Saving..."
                : hasUnsavedChanges
                  ? `Save Policy Flow (${dirtyCount})`
                  : "Save Policy Flow"}
            </span>
          </Button>
        </div>
      </div>

      {/* Row 2: Scope Switcher & Inline Route Target Selector */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-t px-4 py-2.5">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2.5">
          {onChangeTarget && (
            <div
              role="group"
              aria-label="Choose policy target level"
              className="inline-flex shrink-0 items-center rounded-lg border bg-muted/40 p-0.5"
            >
              <Button
                type="button"
                size="xs"
                variant={target.kind === "API" ? "default" : "ghost"}
                className="h-7 gap-1.5 rounded-md px-2.5 text-xs"
                onClick={() => switchLevel("API")}
              >
                <Layers className="size-3" aria-hidden="true" />
                <span>Entire API</span>
              </Button>
              <Button
                type="button"
                size="xs"
                variant={target.kind === "ROUTE" ? "default" : "ghost"}
                className="h-7 gap-1.5 rounded-md px-2.5 text-xs"
                disabled={routesForSelectedApi.length === 0}
                onClick={() => switchLevel("ROUTE")}
              >
                <RouteIcon className="size-3" aria-hidden="true" />
                <span>Route Override</span>
              </Button>
            </div>
          )}

          {target.kind === "API" && selectedApi && (
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
              <span className="text-xs text-muted-foreground">
                Default for all{" "}
                <strong className="text-foreground">
                  {routesForSelectedApi.length}{" "}
                  {routesForSelectedApi.length === 1 ? "route" : "routes"}
                </strong>
                {routesForSelectedApi.length > 0 && onChangeTarget ? " · Override:" : ""}
              </span>
              {routesForSelectedApi.length > 0 && onChangeTarget && (
                <div className="flex flex-wrap items-center gap-1.5">
                  {quickRoutesPreview.map((rt) => (
                    <button
                      key={rt.id}
                      type="button"
                      onClick={() => handleSelectRoute(rt)}
                      className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border bg-muted/40 px-2 py-0.5 text-[11px] transition-colors hover:border-emerald-300 hover:bg-emerald-50/70"
                    >
                      <MethodBadge method={rt.method} className="px-1 py-0 text-[10px]" />
                      <span className="max-w-[180px] truncate font-mono text-foreground">
                        {rt.pathPattern}
                      </span>
                    </button>
                  ))}
                  {remainingRoutesCount > 0 && (
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      className="h-6 px-2 text-[11px]"
                      onClick={() => switchLevel("ROUTE")}
                    >
                      +{remainingRoutesCount} more
                    </Button>
                  )}
                </div>
              )}
            </div>
          )}

          {target.kind === "ROUTE" && (
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2.5">
              {onChangeTarget ? (
                <Popover open={routePickerOpen} onOpenChange={setRoutePickerOpen}>
                  <PopoverTrigger asChild>
                    <Button
                      type="button"
                      variant="outline"
                      role="combobox"
                      aria-expanded={routePickerOpen}
                      aria-label="Select Route Method"
                      className="h-8 min-w-[240px] max-w-full justify-between gap-2 bg-background px-2.5 text-left text-xs font-medium"
                    >
                      <span className="flex min-w-0 items-center gap-2 truncate">
                        {selectedRoute ? (
                          <>
                            <MethodBadge method={selectedRoute.method} className="shrink-0" />
                            <span className="truncate font-mono">{selectedRoute.pathPattern}</span>
                          </>
                        ) : (
                          <span>Select route...</span>
                        )}
                      </span>
                      <ChevronsUpDown className="size-3.5 shrink-0 opacity-50" aria-hidden="true" />
                    </Button>
                  </PopoverTrigger>
                  <PopoverContent align="start" className="w-[400px] max-w-[calc(100vw-2rem)] p-0">
                    <Command>
                      <CommandInput placeholder="Filter route by method or path..." />
                      <CommandList>
                        <CommandEmpty>No routes in this API.</CommandEmpty>
                        <CommandGroup
                          heading={
                            selectedApi
                              ? `Routes in ${selectedApi.name} (${routesForSelectedApi.length})`
                              : "Routes"
                          }
                        >
                          {routesForSelectedApi.map((rt) => (
                            <CommandItem
                              key={rt.id}
                              value={`${rt.method} ${rt.pathPattern}`}
                              onSelect={() => handleSelectRoute(rt)}
                              className="flex items-center justify-between gap-2 py-2"
                            >
                              <div className="flex min-w-0 items-center gap-2">
                                <MethodBadge method={rt.method} className="shrink-0" />
                                <span className="truncate font-mono text-xs">{rt.pathPattern}</span>
                                {rt.mockEnabled && (
                                  <Badge variant="info" className="text-[10px]">
                                    Mock
                                  </Badge>
                                )}
                              </div>
                              {selectedRoute?.id === rt.id && (
                                <Check className="size-3.5 shrink-0" aria-hidden="true" />
                              )}
                            </CommandItem>
                          ))}
                        </CommandGroup>
                      </CommandList>
                    </Command>
                  </PopoverContent>
                </Popover>
              ) : (
                selectedRoute && (
                  <div className="inline-flex items-center gap-2">
                    <MethodBadge method={selectedRoute.method} />
                    <code className="font-mono text-xs font-semibold text-foreground">
                      {selectedRoute.pathPattern}
                    </code>
                  </div>
                )
              )}

              {selectedRoute && (
                <span className="text-xs text-muted-foreground">
                  Inherits unconfigured stages from{" "}
                  <strong className="text-foreground">{selectedApi?.name ?? "API"}</strong>.
                </span>
              )}

              {selectedRoute?.mockEnabled && (
                <Badge variant="info" className="text-[10px]">
                  Instant Mock Active
                </Badge>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Row 3: Compact 1-Click Presets & Consumers Shortcut */}
      <div
        className="flex flex-wrap items-center justify-between gap-2 border-t bg-muted/30 px-4 py-2"
        aria-label="1-Click Policy Presets"
      >
        <div className="flex flex-wrap items-center gap-2">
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
                    disabled={busy || (apis.length === 0 && routes.length === 0)}
                    onClick={() => onApplyPreset(preset)}
                  >
                    {preset.name}
                  </Button>
                </TooltipTrigger>
                <TooltipContent>{preset.summary}</TooltipContent>
              </Tooltip>
            ))}
          </div>
        </div>

        {onOpenConsumers && (
          <Button
            type="button"
            variant="link"
            size="xs"
            className="h-auto p-0 text-[11px] text-muted-foreground hover:text-foreground"
            onClick={onOpenConsumers}
          >
            <Users className="size-3" aria-hidden="true" />
            <span>Open Consumers</span>
          </Button>
        )}
      </div>
    </section>
  );
}
