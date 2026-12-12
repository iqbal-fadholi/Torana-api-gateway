"use client";

import { useMemo, useState } from "react";
import {
  ArrowUpRight,
  Check,
  ChevronRight,
  ChevronsUpDown,
  GitBranch,
  Globe,
  Info,
  Layers,
  Route as RouteIcon,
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
import { cn } from "@/lib/utils";
import type { ApiRecord, DesignerTarget, EnvName, PolicyRecord, RouteRecord } from "../types";
import { summarizeOverridesForTarget } from "./utils";

interface TargetContextCardProps {
  env: EnvName;
  apis: ApiRecord[];
  routes: RouteRecord[];
  policies?: PolicyRecord[];
  target: DesignerTarget;
  onChangeTarget?: (target: DesignerTarget) => void;
  onOpenConsumers?: () => void;
}

function getStatusVariant(status: string): "success" | "warning" | "destructive" | "secondary" {
  switch (status.toUpperCase()) {
    case "ACTIVE":
      return "success";
    case "DRAFT":
      return "warning";
    case "DEPRECATED":
      return "destructive";
    default:
      return "secondary";
  }
}

export function TargetContextCard({
  env,
  apis,
  routes,
  policies = [],
  target,
  onChangeTarget,
  onOpenConsumers,
}: TargetContextCardProps) {
  const [apiPickerOpen, setApiPickerOpen] = useState(false);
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

  const routeCountByApi = useMemo(() => {
    const map = new Map<string, number>();
    for (const r of routes) {
      map.set(r.apiId, (map.get(r.apiId) ?? 0) + 1);
    }
    return map;
  }, [routes]);

  function switchLevel(nextKind: DesignerTarget["kind"]) {
    if (!onChangeTarget) return;
    if (nextKind === "GLOBAL") {
      onChangeTarget({ kind: "GLOBAL" });
      return;
    }
    if (nextKind === "API") {
      const targetApiId = selectedApi?.id ?? apis[0]?.id;
      if (targetApiId) {
        onChangeTarget({ kind: "API", apiId: targetApiId });
      }
      return;
    }
    // nextKind === "ROUTE"
    const routeInCurrentApi = selectedApi
      ? routes.find((r) => r.apiId === selectedApi.id)
      : undefined;
    const fallbackRoute = routeInCurrentApi ?? routes[0];
    if (fallbackRoute) {
      onChangeTarget({ kind: "ROUTE", routeId: fallbackRoute.id });
    }
  }

  function handleSelectApi(api: ApiRecord) {
    setApiPickerOpen(false);
    if (!onChangeTarget) return;
    if (target.kind === "ROUTE") {
      const firstRouteOfApi = routes.find((r) => r.apiId === api.id);
      if (firstRouteOfApi) {
        onChangeTarget({ kind: "ROUTE", routeId: firstRouteOfApi.id });
      } else {
        onChangeTarget({ kind: "API", apiId: api.id });
      }
    } else {
      onChangeTarget({ kind: "API", apiId: api.id });
    }
  }

  function handleSelectRoute(route: RouteRecord) {
    setRoutePickerOpen(false);
    onChangeTarget?.({ kind: "ROUTE", routeId: route.id });
  }

  const theme =
    target.kind === "GLOBAL"
      ? {
          card: "border-violet-200/90 bg-violet-50/40",
          pill: "border-violet-200 bg-violet-100/80 text-violet-800",
          label: "GLOBAL SCOPE",
          icon: <Globe className="size-3.5 text-violet-700" aria-hidden="true" />,
        }
      : target.kind === "API"
        ? {
            card: "border-sky-200/90 bg-sky-50/40",
            pill: "border-sky-200 bg-sky-100/80 text-sky-800",
            label: "API SCOPE",
            icon: <Layers className="size-3.5 text-sky-700" aria-hidden="true" />,
          }
        : {
            card: "border-emerald-200/90 bg-emerald-50/40",
            pill: "border-emerald-200 bg-emerald-100/80 text-emerald-800",
            label: "METHOD / ROUTE SCOPE",
            icon: <RouteIcon className="size-3.5 text-emerald-700" aria-hidden="true" />,
          };

  const quickRoutesPreview = routesForSelectedApi.slice(0, 4);
  const remainingRoutesCount = Math.max(0, routesForSelectedApi.length - quickRoutesPreview.length);
  const overrideSummary = useMemo(
    () => summarizeOverridesForTarget({ target, policies, apis, routes }),
    [apis, policies, routes, target]
  );

  return (
    <div
      className={cn("flex flex-col gap-3 rounded-xl border p-4 shadow-xs transition-colors", theme.card)}
      aria-label="Current Policy Target Context"
    >
      {/* Top Row: Scope Status + 3-Level Switcher */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">
            Currently Configuring
          </span>
          <Badge variant="outline" className={cn("gap-1 font-mono text-[11px] font-semibold", theme.pill)}>
            {theme.icon}
            <span>{theme.label}</span>
          </Badge>
          <Badge variant="secondary" className="font-mono text-[10px]">
            {env}
          </Badge>
          {overrideSummary.overridesHigherStages > 0 && (
            <Badge
              variant="outline"
              className="gap-1 border-amber-200 bg-amber-50 text-[10px] font-medium text-amber-800"
            >
              <ArrowUpRight className="size-2.5" aria-hidden="true" />
              <span>
                {overrideSummary.overridesHigherStages}{" "}
                {overrideSummary.overridesHigherStages === 1 ? "stage overrides" : "stages override"}{" "}
                higher level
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
                below
              </span>
            </Badge>
          )}
        </div>

        {onChangeTarget && (
          <div
            role="group"
            aria-label="Choose policy target level"
            className="inline-flex items-center rounded-lg border bg-background p-0.5 shadow-2xs"
          >
            <Button
              type="button"
              size="xs"
              variant={target.kind === "GLOBAL" ? "default" : "ghost"}
              className="h-7 gap-1.5 rounded-md px-2.5 text-xs"
              onClick={() => switchLevel("GLOBAL")}
            >
              <Globe className="size-3" aria-hidden="true" />
              <span>Global</span>
            </Button>
            <Button
              type="button"
              size="xs"
              variant={target.kind === "API" ? "default" : "ghost"}
              className="h-7 gap-1.5 rounded-md px-2.5 text-xs"
              disabled={apis.length === 0}
              onClick={() => switchLevel("API")}
            >
              <Layers className="size-3" aria-hidden="true" />
              <span>API</span>
            </Button>
            <Button
              type="button"
              size="xs"
              variant={target.kind === "ROUTE" ? "default" : "ghost"}
              className="h-7 gap-1.5 rounded-md px-2.5 text-xs"
              disabled={routes.length === 0}
              onClick={() => switchLevel("ROUTE")}
            >
              <RouteIcon className="size-3" aria-hidden="true" />
              <span>Route / Method</span>
            </Button>
          </div>
        )}
      </div>

      {/* Main Context Body per Level */}
      {target.kind === "GLOBAL" && (
        <div className="flex flex-col gap-1.5 rounded-lg border bg-background/95 p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-sm font-semibold text-foreground">
              Global Gateway Defaults
            </div>
            <Badge variant="secondary" className="font-mono text-[11px]">
              Affects all {apis.length} APIs · {routes.length} routes
            </Badge>
          </div>
          <p className="text-xs leading-relaxed text-muted-foreground">
            Policies configured here apply across every API and route in{" "}
            <strong className="text-foreground">{env}</strong> and hold the highest precedence (
            <code className="font-mono text-[11px] text-foreground">
              Global &gt; Method &gt; Resource &gt; API
            </code>
            ). Stage 1 Threat Protection is always global.
          </p>
        </div>
      )}

      {target.kind === "API" && (
        <div className="flex flex-col gap-2.5 rounded-lg border bg-background/95 p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
              {onChangeTarget && apis.length > 0 ? (
                <Popover open={apiPickerOpen} onOpenChange={setApiPickerOpen}>
                  <PopoverTrigger asChild>
                    <Button
                      type="button"
                      variant="outline"
                      role="combobox"
                      aria-expanded={apiPickerOpen}
                      aria-label="Select API"
                      className="h-9 min-w-[240px] max-w-full justify-between gap-2 bg-background px-3 text-left font-semibold"
                    >
                      <span className="flex min-w-0 items-center gap-2 truncate">
                        <Layers className="size-3.5 shrink-0 text-sky-600" aria-hidden="true" />
                        <span className="truncate">
                          {selectedApi ? selectedApi.name : "Select an API..."}
                        </span>
                      </span>
                      <ChevronsUpDown className="size-3.5 shrink-0 opacity-50" aria-hidden="true" />
                    </Button>
                  </PopoverTrigger>
                  <PopoverContent align="start" className="w-[380px] max-w-[calc(100vw-2rem)] p-0">
                    <Command>
                      <CommandInput placeholder="Search API by name, slug, or base path..." />
                      <CommandList>
                        <CommandEmpty>No APIs found.</CommandEmpty>
                        <CommandGroup heading={`Registered APIs (${apis.length})`}>
                          {apis.map((api) => {
                            const count = routeCountByApi.get(api.id) ?? 0;
                            const isSelected = selectedApi?.id === api.id;
                            return (
                              <CommandItem
                                key={api.id}
                                value={`${api.name} ${api.slug} ${api.basePath} ${api.protocol}`}
                                onSelect={() => handleSelectApi(api)}
                                className="flex items-center justify-between gap-2 py-2"
                              >
                                <div className="flex min-w-0 flex-col">
                                  <span className="truncate text-xs font-semibold text-foreground">
                                    {api.name}
                                  </span>
                                  <span className="truncate font-mono text-[11px] text-muted-foreground">
                                    {api.basePath} · {api.protocol} · {count}{" "}
                                    {count === 1 ? "route" : "routes"}
                                  </span>
                                </div>
                                {isSelected && (
                                  <Check className="size-3.5 shrink-0 text-foreground" aria-hidden="true" />
                                )}
                              </CommandItem>
                            );
                          })}
                        </CommandGroup>
                      </CommandList>
                    </Command>
                  </PopoverContent>
                </Popover>
              ) : (
                <div className="text-sm font-semibold text-foreground">
                  {selectedApi ? selectedApi.name : "No API selected"}
                </div>
              )}

              {selectedApi && (
                <div className="flex flex-wrap items-center gap-1.5">
                  <Badge variant="outline" className="font-mono text-[11px]">
                    {selectedApi.protocol.toUpperCase()}
                  </Badge>
                  <Badge variant={getStatusVariant(selectedApi.status)} className="text-[11px]">
                    {selectedApi.status}
                  </Badge>
                </div>
              )}
            </div>

            {selectedApi && (
              <Badge variant="secondary" className="font-mono text-[11px]">
                Applies to all {routesForSelectedApi.length}{" "}
                {routesForSelectedApi.length === 1 ? "route" : "routes"}
              </Badge>
            )}
          </div>

          {selectedApi && (
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
              <span>
                Base Path:{" "}
                <code className="font-mono text-foreground">{selectedApi.basePath}</code>
              </span>
              <span>
                Slug: <code className="font-mono text-foreground">{selectedApi.slug}</code>
              </span>
              <span>
                Version: <code className="font-mono text-foreground">{selectedApi.version}</code>
              </span>
            </div>
          )}

          {selectedApi && routesForSelectedApi.length > 0 && onChangeTarget && (
            <div className="flex flex-wrap items-center gap-1.5 border-t pt-2">
              <span className="text-[11px] font-medium text-muted-foreground">
                Override a specific route:
              </span>
              {quickRoutesPreview.map((rt) => (
                <button
                  key={rt.id}
                  type="button"
                  onClick={() => handleSelectRoute(rt)}
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border bg-muted/40 px-2 py-0.5 text-[11px] transition-colors hover:border-emerald-300 hover:bg-emerald-50/70"
                >
                  <MethodBadge method={rt.method} className="px-1 py-0 text-[10px]" />
                  <span className="max-w-[200px] truncate font-mono text-foreground">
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
        <div className="flex flex-col gap-2.5 rounded-lg border bg-background/95 p-3">
          {/* Inheritance Breadcrumb */}
          <div className="flex flex-wrap items-center gap-1 text-[11px] text-muted-foreground">
            <button
              type="button"
              disabled={!onChangeTarget}
              onClick={() => switchLevel("GLOBAL")}
              className="inline-flex cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 hover:bg-muted hover:text-foreground disabled:cursor-default"
            >
              <Globe className="size-3" aria-hidden="true" />
              <span>Global</span>
            </button>
            <ChevronRight className="size-3 opacity-50" aria-hidden="true" />
            {selectedApi && (
              <>
                <button
                  type="button"
                  disabled={!onChangeTarget}
                  onClick={() => onChangeTarget?.({ kind: "API", apiId: selectedApi.id })}
                  className="inline-flex cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 hover:bg-muted hover:text-foreground disabled:cursor-default"
                >
                  <Layers className="size-3" aria-hidden="true" />
                  <span>{selectedApi.name}</span>
                </button>
                <ChevronRight className="size-3 opacity-50" aria-hidden="true" />
              </>
            )}
            <span className="inline-flex items-center gap-1 rounded bg-emerald-50 px-1.5 py-0.5 font-medium text-emerald-800">
              <span>This Method</span>
            </span>
          </div>

          {/* Two-step API + Route Pickers */}
          {onChangeTarget ? (
            <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
              <div className="flex flex-col gap-1">
                <span className="text-[11px] font-medium text-muted-foreground">1. Parent API</span>
                <Popover open={apiPickerOpen} onOpenChange={setApiPickerOpen}>
                  <PopoverTrigger asChild>
                    <Button
                      type="button"
                      variant="outline"
                      role="combobox"
                      aria-expanded={apiPickerOpen}
                      aria-label="Select Parent API"
                      className="h-9 w-full justify-between gap-2 bg-background px-3 text-left text-xs font-medium"
                    >
                      <span className="flex min-w-0 items-center gap-2 truncate">
                        <Layers className="size-3.5 shrink-0 text-sky-600" aria-hidden="true" />
                        <span className="truncate">
                          {selectedApi ? selectedApi.name : "Select API..."}
                        </span>
                      </span>
                      <ChevronsUpDown className="size-3.5 shrink-0 opacity-50" aria-hidden="true" />
                    </Button>
                  </PopoverTrigger>
                  <PopoverContent align="start" className="w-[360px] max-w-[calc(100vw-2rem)] p-0">
                    <Command>
                      <CommandInput placeholder="Search API..." />
                      <CommandList>
                        <CommandEmpty>No APIs found.</CommandEmpty>
                        <CommandGroup heading={`APIs (${apis.length})`}>
                          {apis.map((api) => {
                            const count = routeCountByApi.get(api.id) ?? 0;
                            return (
                              <CommandItem
                                key={api.id}
                                value={`${api.name} ${api.slug} ${api.basePath}`}
                                onSelect={() => handleSelectApi(api)}
                                className="flex items-center justify-between gap-2 py-2"
                              >
                                <div className="flex min-w-0 flex-col">
                                  <span className="truncate text-xs font-semibold">{api.name}</span>
                                  <span className="truncate font-mono text-[11px] text-muted-foreground">
                                    {api.basePath} · {count} {count === 1 ? "route" : "routes"}
                                  </span>
                                </div>
                                {selectedApi?.id === api.id && (
                                  <Check className="size-3.5 shrink-0" aria-hidden="true" />
                                )}
                              </CommandItem>
                            );
                          })}
                        </CommandGroup>
                      </CommandList>
                    </Command>
                  </PopoverContent>
                </Popover>
              </div>

              <div className="flex flex-col gap-1">
                <span className="text-[11px] font-medium text-muted-foreground">
                  2. Method &amp; Path ({routesForSelectedApi.length})
                </span>
                <Popover open={routePickerOpen} onOpenChange={setRoutePickerOpen}>
                  <PopoverTrigger asChild>
                    <Button
                      type="button"
                      variant="outline"
                      role="combobox"
                      aria-expanded={routePickerOpen}
                      aria-label="Select Route Method"
                      className="h-9 w-full justify-between gap-2 bg-background px-3 text-left text-xs font-medium"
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
              </div>
            </div>
          ) : (
            selectedRoute && (
              <div className="flex flex-wrap items-center gap-2">
                <MethodBadge method={selectedRoute.method} />
                <code className="font-mono text-sm font-semibold text-foreground">
                  {selectedRoute.pathPattern}
                </code>
              </div>
            )
          )}

          {selectedRoute && (
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
              <span>
                Overrides apply only to{" "}
                <strong className="font-mono text-foreground">
                  {selectedRoute.method} {selectedRoute.pathPattern}
                </strong>
                ; other stages inherit from{" "}
                <strong className="text-foreground">{selectedApi?.name ?? "API"}</strong> &amp;{" "}
                <strong className="text-foreground">Global</strong>.
              </span>
              {selectedRoute.mockEnabled && (
                <Badge variant="info" className="text-[11px]">
                  Instant Mock Active
                </Badge>
              )}
            </div>
          )}
        </div>
      )}

      {/* Compact Helper Note clarifying Consumer Applications vs Policy Scope */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground">
        <span className="inline-flex items-center gap-1.5">
          <Info className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
          <span>
            Policies attach to <strong className="text-foreground">Global</strong>,{" "}
            <strong className="text-foreground">API</strong>, or{" "}
            <strong className="text-foreground">Route / Method</strong>. Consumer{" "}
            <strong className="text-foreground">Applications</strong> (API keys &amp; quotas) are
            managed in Consumers and matched in Stage 3.
          </span>
        </span>
        {onOpenConsumers && (
          <Button
            type="button"
            variant="link"
            size="xs"
            className="h-auto p-0 text-[11px] text-foreground"
            onClick={onOpenConsumers}
          >
            <Users className="size-3" aria-hidden="true" />
            <span>Open Consumers</span>
          </Button>
        )}
      </div>
    </div>
  );
}
