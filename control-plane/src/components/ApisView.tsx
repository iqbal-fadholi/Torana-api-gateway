"use client";

import { useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  Play,
  Plus,
  Route,
  Search,
  SlidersHorizontal,
  Trash2,
  X,
} from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { ConfirmAlertDialog } from "@/components/ui/confirm-dialog";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { MethodBadge } from "@/components/ui/method-badge";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import HelpTooltip from "./HelpTooltip";
import PolicyDesigner, {
  type PolicyFlowSaveBatch,
  type PolicyFlowUpsertItem,
} from "./PolicyDesigner";
import {
  DEFAULT_UPSTREAM_URL,
  type ApiRecord,
  type ApplicationRecord,
  type DesignerTarget,
  type EnvName,
  type PolicyRecord,
  type PreviewResult,
  type RouteRecord,
  type SnapshotRecord,
} from "./types";

const HTTP_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS", "HEAD"] as const;
const API_PROTOCOLS = ["REST", "GRAPHQL", "WEBSOCKET", "GRPC"] as const;
const API_STATUSES = ["ACTIVE", "DRAFT", "DEPRECATED"] as const;

export type ApiProtocolOption = (typeof API_PROTOCOLS)[number];
export type ApiStatusOption = (typeof API_STATUSES)[number];

const PROTOCOL_BADGE_STYLES: Record<string, string> = {
  REST: "border-zinc-200 bg-zinc-100 text-zinc-700",
  GRAPHQL: "border-fuchsia-200 bg-fuchsia-50 text-fuchsia-700",
  WEBSOCKET: "border-sky-200 bg-sky-50 text-sky-700",
  GRPC: "border-indigo-200 bg-indigo-50 text-indigo-700",
};

function getStatusBadgeVariant(status: string): "success" | "warning" | "destructive" | "secondary" {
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

function slugifyName(value: string): string {
  return value
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
}

const SAMPLE_OPENAPI = JSON.stringify(
  {
    openapi: "3.0.3",
    info: { title: "Orders Service", version: "1.0.0" },
    servers: [{ url: `${DEFAULT_UPSTREAM_URL}/orders` }],
    paths: {
      "/": {
        get: { summary: "List orders" },
        post: { summary: "Create order" },
      },
      "/{id}": {
        get: { summary: "Get order detail" },
        post: { summary: "Update order" },
      },
    },
  },
  null,
  2
);

interface ApisViewProps {
  env?: EnvName;
  apis: ApiRecord[];
  routes: RouteRecord[];
  policies?: PolicyRecord[];
  apps?: ApplicationRecord[];
  preview?: PreviewResult | null;
  latestSnapshot?: SnapshotRecord | null;
  selectedApiId: string;
  apiDetailTab?: "routes" | "policies";
  onChangeApiDetailTab?: (tab: "routes" | "policies") => void;
  designerTarget?: DesignerTarget | null;
  onChangeDesignerTarget?: (target: DesignerTarget) => void;
  policyFocusStage?: { stage: number; token: number } | null;
  guidedMode?: boolean;
  busy: boolean;
  onSelectApi: (apiId: string) => void;
  onCreateApi: (input: {
    name: string;
    slug: string;
    basePath: string;
    protocol: ApiProtocolOption;
    version: string;
    status: ApiStatusOption;
  }) => Promise<boolean | void>;
  onUpdateApiStatus?: (input: { apiId: string; status: ApiStatusOption }) => Promise<void>;
  onDeleteApi: (apiId: string) => Promise<void>;
  onImportOpenApi: (input: { specText: string; upstreamUrl: string }) => Promise<void>;
  onCreateRoute: (input: { apiId: string; method: string; pathPattern: string }) => Promise<void>;
  onToggleRouteMock: (route: RouteRecord) => Promise<void>;
  onDeleteRoute: (routeId: string) => Promise<void>;
  onOpenPolicyDesigner: (target: DesignerTarget) => void;
  onOpenPlayground?: (route: RouteRecord | null) => void;
  onOpenConsumers?: () => void;
  onSavePolicy?: (params: PolicyFlowUpsertItem) => Promise<void>;
  onSaveFlow?: (batch: PolicyFlowSaveBatch) => Promise<void>;
  onTogglePolicy?: (policy: PolicyRecord) => Promise<void>;
  onDeletePolicy?: (policyId: string) => Promise<void>;
  onRefreshPreview?: () => Promise<void>;
  onResyncOpenApi?: (input: {
    apiId: string;
    specText: string;
    pruneRemovedRoutes: boolean;
  }) => Promise<void>;
  onExportGitOps?: (format: "json" | "yaml") => Promise<string | null>;
  onImportGitOps?: (bundleText: string) => Promise<void>;
}

export default function ApisView({
  env = "DEV",
  apis,
  routes,
  policies = [],
  apps = [],
  preview = null,
  latestSnapshot = null,
  selectedApiId,
  apiDetailTab,
  onChangeApiDetailTab,
  designerTarget = null,
  onChangeDesignerTarget,
  policyFocusStage = null,
  guidedMode = true,
  busy,
  onSelectApi,
  onCreateApi,
  onUpdateApiStatus,
  onDeleteApi,
  onImportOpenApi,
  onCreateRoute,
  onToggleRouteMock,
  onDeleteRoute,
  onOpenPolicyDesigner,
  onOpenPlayground,
  onOpenConsumers,
  onSavePolicy,
  onSaveFlow,
  onTogglePolicy,
  onDeletePolicy,
  onRefreshPreview,
  onResyncOpenApi,
  onExportGitOps,
  onImportGitOps,
}: ApisViewProps) {
  const [mode, setMode] = useState<"registry" | "openapi" | "gitops">("registry");
  const [localDetailTab, setLocalDetailTab] = useState<"routes" | "policies">("routes");
  const [flowDirty, setFlowDirty] = useState(false);
  const [pendingLeaveAction, setPendingLeaveAction] = useState<(() => void) | null>(null);

  const activeDetailTab = apiDetailTab ?? localDetailTab;
  const setActiveDetailTab = (next: "routes" | "policies") => {
    if (onChangeApiDetailTab) {
      onChangeApiDetailTab(next);
    } else {
      setLocalDetailTab(next);
    }
  };

  // Master API table search, filters, and pagination
  const [searchQuery, setSearchQuery] = useState("");
  const [protocolFilter, setProtocolFilter] = useState<string>("ALL");
  const [statusFilter, setStatusFilter] = useState<string>("ALL");
  const [pageSize, setPageSize] = useState<number>(10);
  const [currentPage, setCurrentPage] = useState<number>(1);

  // Register API dialog state
  const [createDialogOpen, setCreateDialogOpen] = useState(false);
  const [apiName, setApiName] = useState("");
  const [apiSlug, setApiSlug] = useState("");
  const [slugTouched, setSlugTouched] = useState(false);
  const [apiBasePath, setApiBasePath] = useState("/v1/");
  const [basePathTouched, setBasePathTouched] = useState(false);
  const [apiProtocol, setApiProtocol] = useState<ApiProtocolOption>("REST");
  const [apiVersion, setApiVersion] = useState("v1");
  const [apiStatus, setApiStatus] = useState<ApiStatusOption>("ACTIVE");

  // Detail route form & filter state
  const [routeMethod, setRouteMethod] = useState<string>("GET");
  const [routePath, setRoutePath] = useState<string>("/v1/orders");
  const [routeSearch, setRouteSearch] = useState<string>("");
  const [routeMethodFilter, setRouteMethodFilter] = useState<string>("ALL");

  // OpenAPI & GitOps state
  const [openApiText, setOpenApiText] = useState(SAMPLE_OPENAPI);
  const [openApiUpstream, setOpenApiUpstream] = useState(DEFAULT_UPSTREAM_URL);
  const [resyncApiId, setResyncApiId] = useState<string>(selectedApiId);
  const [resyncPrune, setResyncPrune] = useState(false);
  const [gitopsFormat, setGitopsFormat] = useState<"yaml" | "json">("yaml");
  const [gitopsBundleText, setGitopsBundleText] = useState("");

  // Precompute route stats per API for fast table rendering
  const routeStatsByApi = useMemo(() => {
    const map = new Map<string, { total: number; mocked: number }>();
    for (const r of routes) {
      const current = map.get(r.apiId) ?? { total: 0, mocked: 0 };
      current.total += 1;
      if (r.mockEnabled) current.mocked += 1;
      map.set(r.apiId, current);
    }
    return map;
  }, [routes]);

  const detailApi = selectedApiId ? apis.find((a) => a.id === selectedApiId) ?? null : null;
  const resyncTargetApi =
    apis.find((a) => a.id === resyncApiId) ??
    detailApi ??
    apis[0] ??
    null;

  // Filtered & paginated API list
  const filteredApis = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return apis.filter((api) => {
      if (protocolFilter !== "ALL" && api.protocol.toUpperCase() !== protocolFilter) {
        return false;
      }
      if (statusFilter !== "ALL" && api.status.toUpperCase() !== statusFilter) {
        return false;
      }
      if (!q) return true;
      return (
        api.name.toLowerCase().includes(q) ||
        api.slug.toLowerCase().includes(q) ||
        api.basePath.toLowerCase().includes(q) ||
        api.version.toLowerCase().includes(q) ||
        api.protocol.toLowerCase().includes(q)
      );
    });
  }, [apis, protocolFilter, searchQuery, statusFilter]);

  const totalPages = Math.max(1, Math.ceil(filteredApis.length / pageSize));
  const safePage = Math.min(currentPage, totalPages);
  const pageStartIndex = (safePage - 1) * pageSize;
  const paginatedApis = filteredApis.slice(pageStartIndex, pageStartIndex + pageSize);

  const hasActiveFilters =
    searchQuery.trim().length > 0 || protocolFilter !== "ALL" || statusFilter !== "ALL";

  // Routes for active detail API
  const apiRoutes = useMemo(() => {
    if (!detailApi) return [];
    return routes.filter((r) => r.apiId === detailApi.id);
  }, [detailApi, routes]);

  const filteredRoutes = useMemo(() => {
    const q = routeSearch.trim().toLowerCase();
    return apiRoutes.filter((r) => {
      if (routeMethodFilter !== "ALL" && r.method.toUpperCase() !== routeMethodFilter) {
        return false;
      }
      if (!q) return true;
      return (
        r.pathPattern.toLowerCase().includes(q) || r.method.toLowerCase().includes(q)
      );
    });
  }, [apiRoutes, routeMethodFilter, routeSearch]);

  function openApiDetail(api: ApiRecord, initialTab: "routes" | "policies" = "routes") {
    onSelectApi(api.id);
    setResyncApiId(api.id);
    setRouteMethod("GET");
    setRoutePath(api.basePath || "/");
    setRouteSearch("");
    setRouteMethodFilter("ALL");
    setActiveDetailTab(initialTab);
    setPendingLeaveAction(null);
    if (initialTab === "policies") {
      onOpenPolicyDesigner({ kind: "API", apiId: api.id });
    }
  }

  function guardLeavePolicyFlow(action: () => void) {
    if (activeDetailTab === "policies" && flowDirty) {
      setPendingLeaveAction(() => action);
      return;
    }
    setPendingLeaveAction(null);
    action();
  }

  const effectiveDesignerTarget: DesignerTarget | null = useMemo(() => {
    if (!detailApi) return null;
    if (designerTarget) {
      if (designerTarget.kind === "API" && designerTarget.apiId === detailApi.id) {
        return designerTarget;
      }
      if (
        designerTarget.kind === "ROUTE" &&
        apiRoutes.some((r) => r.id === designerTarget.routeId)
      ) {
        return designerTarget;
      }
    }
    return { kind: "API", apiId: detailApi.id };
  }, [apiRoutes, designerTarget, detailApi]);

  function resetCreateForm() {
    setApiName("");
    setApiSlug("");
    setSlugTouched(false);
    setApiBasePath("/v1/");
    setBasePathTouched(false);
    setApiProtocol("REST");
    setApiVersion("v1");
    setApiStatus("ACTIVE");
  }

  function handleNameChange(nextName: string) {
    setApiName(nextName);
    if (!slugTouched) {
      const nextSlug = slugifyName(nextName);
      setApiSlug(nextSlug);
      if (!basePathTouched) {
        setApiBasePath(nextSlug ? `/v1/${nextSlug}` : "/v1/");
      }
    }
  }

  const isWidePolicyFlow = Boolean(detailApi && mode === "registry" && activeDetailTab === "policies");

  return (
    <div
      className={cn(
        "mx-auto flex w-full flex-col gap-6 p-6",
        isWidePolicyFlow ? "max-w-none" : "max-w-6xl"
      )}
    >
      <Tabs
        value={mode}
        onValueChange={(v) => setMode(v as "registry" | "openapi" | "gitops")}
        className="gap-6"
      >
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex flex-col gap-1">
            <h1 className="text-xl font-semibold tracking-tight text-foreground">
              API Registry &amp; Routes
            </h1>
            <p className="text-xs text-muted-foreground">
              Register REST/GraphQL/WebSocket/gRPC APIs, import OpenAPI 3.0 specs, and configure routes.
            </p>
          </div>
          <TabsList>
            <TabsTrigger value="registry">API Registry ({apis.length})</TabsTrigger>
            <TabsTrigger value="openapi">OpenAPI Import / Re-Sync</TabsTrigger>
            <TabsTrigger value="gitops">GitOps Bundle</TabsTrigger>
          </TabsList>
        </div>

        <TabsContent value="gitops" className="mt-0">
          <Card>
            <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-4">
              <div>
                <CardTitle className="text-sm">Declarative GitOps Export &amp; Import</CardTitle>
                <CardDescription className="mt-1">
                  Export/import APIs, routes, policies, templates, and alias skeletons (secret alias
                  values stay hidden as <code className="font-mono">null</code>).
                </CardDescription>
              </div>
              <div className="flex items-center gap-2">
                <Select
                  value={gitopsFormat}
                  onValueChange={(v) => setGitopsFormat(v as "yaml" | "json")}
                >
                  <SelectTrigger aria-label="GitOps Format" size="sm" className="w-24">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="yaml">YAML</SelectItem>
                    <SelectItem value="json">JSON</SelectItem>
                  </SelectContent>
                </Select>
                {onExportGitOps && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={busy}
                    onClick={async () => {
                      const out = await onExportGitOps(gitopsFormat);
                      if (out !== null) setGitopsBundleText(out);
                    }}
                  >
                    Export Bundle
                  </Button>
                )}
              </div>
            </CardHeader>
            <CardContent className="flex flex-col gap-4">
              <div className="grid gap-1.5">
                <Label htmlFor="gitops-payload">Bundle Payload (JSON or YAML)</Label>
                <Textarea
                  id="gitops-payload"
                  className="min-h-[280px] font-mono text-xs"
                  value={gitopsBundleText}
                  onChange={(e) => setGitopsBundleText(e.target.value)}
                  placeholder="Click Export Bundle or paste a YAML/JSON bundle to import..."
                />
              </div>

              {onImportGitOps && (
                <Button
                  type="button"
                  className="w-fit"
                  disabled={busy || gitopsBundleText.trim().length === 0}
                  onClick={async () => {
                    await onImportGitOps(gitopsBundleText);
                    setMode("registry");
                  }}
                >
                  Import GitOps Bundle
                </Button>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="openapi" className="mt-0">
          <Card>
            <CardHeader>
              <CardTitle className="text-sm">Import or Re-Sync OpenAPI 3.0 Specification</CardTitle>
              <CardDescription>
                Import a fresh API definition or re-sync routes while keeping attached policies intact.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <form
                className="flex flex-col gap-4"
                onSubmit={async (e) => {
                  e.preventDefault();
                  await onImportOpenApi({ specText: openApiText, upstreamUrl: openApiUpstream });
                  setMode("registry");
                }}
              >
                <div className="grid gap-1.5">
                  <Label htmlFor="openapi-upstream">
                    <span>Upstream Origin / Alias</span>
                    <HelpTooltip fieldKey="alias_syntax" guidedMode={guidedMode} />
                  </Label>
                  <Input
                    id="openapi-upstream"
                    className="font-mono"
                    value={openApiUpstream}
                    onChange={(e) => setOpenApiUpstream(e.target.value)}
                    placeholder={`${DEFAULT_UPSTREAM_URL} or \${alias.BACKEND_URL}`}
                  />
                </div>

                <div className="grid gap-1.5">
                  <Label htmlFor="openapi-spec">OpenAPI 3.0 JSON or YAML</Label>
                  <Textarea
                    id="openapi-spec"
                    className="min-h-[260px] font-mono text-xs"
                    value={openApiText}
                    onChange={(e) => setOpenApiText(e.target.value)}
                  />
                </div>

                <div className="flex flex-wrap items-center gap-3">
                  <Button type="submit" disabled={busy}>
                    Import New OpenAPI 3.0 API
                  </Button>
                  {resyncTargetApi && onResyncOpenApi && (
                    <>
                      <Select
                        value={resyncTargetApi.id}
                        onValueChange={(id) => {
                          setResyncApiId(id);
                          onSelectApi(id);
                        }}
                      >
                        <SelectTrigger aria-label="Target API for Re-Sync" className="w-[220px]">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {apis.map((api) => (
                            <SelectItem key={api.id} value={api.id}>
                              {api.name} ({api.version})
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      <Button
                        type="button"
                        variant="outline"
                        disabled={busy}
                        onClick={async () => {
                          await onResyncOpenApi({
                            apiId: resyncTargetApi.id,
                            specText: openApiText,
                            pruneRemovedRoutes: resyncPrune,
                          });
                          setMode("registry");
                        }}
                      >
                        Re-Sync Routes (Preserve Policies)
                      </Button>
                      <div className="flex items-center gap-2">
                        <Checkbox
                          id="resync-prune-routes"
                          checked={resyncPrune}
                          onCheckedChange={(checked) => setResyncPrune(checked === true)}
                        />
                        <Label
                          htmlFor="resync-prune-routes"
                          className="cursor-pointer font-normal text-muted-foreground"
                        >
                          Prune removed routes
                        </Label>
                      </div>
                    </>
                  )}
                </div>
              </form>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="registry" className="mt-0">
          {!detailApi ? (
            /* MASTER VIEW: Full-width Registered APIs Table */
            <Card>
              <CardHeader className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <CardTitle className="text-sm">Registered APIs</CardTitle>
                  <CardDescription>
                    Click any API row to inspect and configure its routes.
                  </CardDescription>
                </div>
                <Button
                  type="button"
                  size="sm"
                  disabled={busy}
                  onClick={() => {
                    resetCreateForm();
                    setCreateDialogOpen(true);
                  }}
                >
                  <Plus className="size-3.5" aria-hidden="true" />
                  <span>Register API</span>
                </Button>
              </CardHeader>

              <CardContent className="flex flex-col gap-4">
                {/* Search & Filter Toolbar */}
                <div className="flex flex-wrap items-center gap-2.5">
                  <div className="relative min-w-[220px] flex-1">
                    <Search
                      className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
                      aria-hidden="true"
                    />
                    <Input
                      aria-label="Search APIs"
                      placeholder="Search by name, slug, version, or base path..."
                      value={searchQuery}
                      onChange={(e) => {
                        setSearchQuery(e.target.value);
                        setCurrentPage(1);
                      }}
                      className="pl-8"
                    />
                  </div>

                  <Select
                    value={protocolFilter}
                    onValueChange={(value) => {
                      setProtocolFilter(value);
                      setCurrentPage(1);
                    }}
                  >
                    <SelectTrigger aria-label="Filter by Protocol" className="w-[148px]">
                      <SelectValue placeholder="All Protocols" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="ALL">All Protocols</SelectItem>
                      {API_PROTOCOLS.map((protocol) => (
                        <SelectItem key={protocol} value={protocol}>
                          {protocol}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>

                  <Select
                    value={statusFilter}
                    onValueChange={(value) => {
                      setStatusFilter(value);
                      setCurrentPage(1);
                    }}
                  >
                    <SelectTrigger aria-label="Filter by Status" className="w-[142px]">
                      <SelectValue placeholder="All Statuses" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="ALL">All Statuses</SelectItem>
                      {API_STATUSES.map((status) => (
                        <SelectItem key={status} value={status}>
                          {status}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>

                  {hasActiveFilters && (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={() => {
                        setSearchQuery("");
                        setProtocolFilter("ALL");
                        setStatusFilter("ALL");
                        setCurrentPage(1);
                      }}
                    >
                      <X className="size-3.5" aria-hidden="true" />
                      <span>Reset</span>
                    </Button>
                  )}
                </div>

                {apis.length === 0 ? (
                  <div className="rounded-lg border border-dashed py-12 text-center text-xs text-muted-foreground">
                    No APIs registered yet. Click <strong>Register API</strong> above or import an
                    OpenAPI 3.0 spec.
                  </div>
                ) : filteredApis.length === 0 ? (
                  <div className="rounded-lg border border-dashed py-12 text-center text-xs text-muted-foreground">
                    No APIs match your current search or filters.
                  </div>
                ) : (
                  <>
                    <div className="rounded-md border">
                      <Table>
                        <TableHeader>
                          <TableRow>
                            <TableHead>API</TableHead>
                            <TableHead>Protocol</TableHead>
                            <TableHead>
                              <span className="inline-flex items-center gap-1">
                                <span>Base Path</span>
                                <HelpTooltip fieldKey="api_base_path" guidedMode={guidedMode} />
                              </span>
                            </TableHead>
                            <TableHead>Routes</TableHead>
                            <TableHead>Status</TableHead>
                            <TableHead className="text-right">Actions</TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {paginatedApis.map((api) => {
                            const stats = routeStatsByApi.get(api.id) ?? { total: 0, mocked: 0 };
                            const protocolKey = api.protocol.toUpperCase();
                            return (
                              <TableRow
                                key={api.id}
                                className="cursor-pointer"
                                onClick={() => openApiDetail(api)}
                              >
                                <TableCell className="max-w-[260px]">
                                  <div className="truncate font-semibold text-foreground" title={api.name}>
                                    {api.name}
                                  </div>
                                  <div className="truncate font-mono text-[11px] text-muted-foreground">
                                    {api.slug} · {api.version}
                                  </div>
                                </TableCell>
                                <TableCell>
                                  <Badge
                                    variant="outline"
                                    className={cn(
                                      "font-mono text-[11px] font-semibold",
                                      PROTOCOL_BADGE_STYLES[protocolKey] ??
                                        PROTOCOL_BADGE_STYLES.REST
                                    )}
                                  >
                                    {protocolKey}
                                  </Badge>
                                </TableCell>
                                <TableCell className="max-w-[240px] font-mono">
                                  <div className="truncate" title={api.basePath}>
                                    {api.basePath}
                                  </div>
                                </TableCell>
                                <TableCell>
                                  <div className="inline-flex items-center gap-1.5">
                                    <Badge variant="secondary" className="font-mono text-[11px]">
                                      {stats.total} {stats.total === 1 ? "route" : "routes"}
                                    </Badge>
                                    {stats.mocked > 0 && (
                                      <Badge variant="info" className="text-[11px]">
                                        {stats.mocked} mock
                                      </Badge>
                                    )}
                                  </div>
                                </TableCell>
                                <TableCell>
                                  <Badge variant={getStatusBadgeVariant(api.status)}>
                                    {api.status}
                                  </Badge>
                                </TableCell>
                                <TableCell
                                  className="text-right"
                                  onClick={(e) => e.stopPropagation()}
                                >
                                  <div className="inline-flex items-center gap-1.5">
                                    <Button
                                      type="button"
                                      size="xs"
                                      variant="outline"
                                      onClick={() => openApiDetail(api)}
                                    >
                                      <Route className="size-3" aria-hidden="true" />
                                      <span>Routes</span>
                                    </Button>
                                    <Button
                                      type="button"
                                      size="xs"
                                      variant="outline"
                                      onClick={() => openApiDetail(api, "policies")}
                                    >
                                      <SlidersHorizontal className="size-3" aria-hidden="true" />
                                      <span>Policy Flow</span>
                                    </Button>
                                    <ConfirmAlertDialog
                                      trigger={
                                        <Button
                                          type="button"
                                          size="icon-sm"
                                          variant="outline"
                                          className="border-red-200 text-red-700 hover:bg-red-50 hover:text-red-800"
                                          aria-label={`Delete ${api.name}`}
                                          disabled={busy}
                                        >
                                          <Trash2 className="size-3.5" aria-hidden="true" />
                                        </Button>
                                      }
                                      title={`Delete API "${api.name}"?`}
                                      description="All routes and policies scoped to this API will also be removed."
                                      confirmLabel="Delete API"
                                      disabled={busy}
                                      onConfirm={() => onDeleteApi(api.id)}
                                    />
                                  </div>
                                </TableCell>
                              </TableRow>
                            );
                          })}
                        </TableBody>
                      </Table>
                    </div>

                    {/* Pagination Footer */}
                    <div className="flex flex-wrap items-center justify-between gap-3 pt-1 text-xs text-muted-foreground">
                      <div>
                        Showing{" "}
                        <span className="font-medium text-foreground">
                          {pageStartIndex + 1}–
                          {Math.min(pageStartIndex + pageSize, filteredApis.length)}
                        </span>{" "}
                        of <span className="font-medium text-foreground">{filteredApis.length}</span>{" "}
                        APIs
                      </div>

                      <div className="flex flex-wrap items-center gap-3">
                        <div className="flex items-center gap-2">
                          <span>Rows per page</span>
                          <Select
                            value={String(pageSize)}
                            onValueChange={(value) => {
                              setPageSize(Number(value));
                              setCurrentPage(1);
                            }}
                          >
                            <SelectTrigger aria-label="Rows per page" size="sm" className="w-[72px]">
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              {[10, 20, 50].map((size) => (
                                <SelectItem key={size} value={String(size)}>
                                  {size}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </div>

                        <div className="flex items-center gap-1.5">
                          <span className="px-1">
                            Page <span className="font-medium text-foreground">{safePage}</span> of{" "}
                            <span className="font-medium text-foreground">{totalPages}</span>
                          </span>
                          <Button
                            type="button"
                            size="icon-sm"
                            variant="outline"
                            aria-label="Previous page"
                            disabled={safePage <= 1}
                            onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                          >
                            <ChevronLeft className="size-3.5" aria-hidden="true" />
                          </Button>
                          <Button
                            type="button"
                            size="icon-sm"
                            variant="outline"
                            aria-label="Next page"
                            disabled={safePage >= totalPages}
                            onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                          >
                            <ChevronRight className="size-3.5" aria-hidden="true" />
                          </Button>
                        </div>
                      </div>
                    </div>
                  </>
                )}
              </CardContent>
            </Card>
          ) : (
            /* DETAIL VIEW: Compact API Summary + Integrated Overview/Routes & Policy Flow Tabs */
            <Tabs
              value={activeDetailTab}
              onValueChange={(next) => {
                const nextTab = next as "routes" | "policies";
                if (nextTab === activeDetailTab) return;
                if (nextTab === "routes") {
                  guardLeavePolicyFlow(() => setActiveDetailTab("routes"));
                } else {
                  setActiveDetailTab("policies");
                  onOpenPolicyDesigner(
                    effectiveDesignerTarget ?? { kind: "API", apiId: detailApi.id }
                  );
                }
              }}
              className="gap-4"
            >
              <div className="overflow-hidden rounded-xl border border-border bg-card shadow-xs">
                <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                  <div className="flex min-w-0 flex-wrap items-center gap-3">
                    <Button
                      type="button"
                      variant="outline"
                      size="xs"
                      className="shrink-0 text-muted-foreground hover:text-foreground"
                      onClick={() =>
                        guardLeavePolicyFlow(() => {
                          setActiveDetailTab("routes");
                          setFlowDirty(false);
                          onSelectApi("");
                        })
                      }
                    >
                      <ArrowLeft className="size-3.5" aria-hidden="true" />
                      <span>Back to APIs</span>
                    </Button>

                    <Separator orientation="vertical" className="hidden h-6 sm:block" />

                    <div className="flex min-w-0 flex-col gap-0.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <h2 className="text-base leading-tight font-semibold tracking-tight text-foreground">
                          {detailApi.name}
                        </h2>
                        <Badge
                          variant="outline"
                          className={cn(
                            "h-5 font-mono text-[10px] font-semibold",
                            PROTOCOL_BADGE_STYLES[detailApi.protocol.toUpperCase()] ??
                              PROTOCOL_BADGE_STYLES.REST
                          )}
                        >
                          {detailApi.protocol.toUpperCase()}
                        </Badge>
                        <Badge variant={getStatusBadgeVariant(detailApi.status)} className="h-5 text-[10px]">
                          {detailApi.status}
                        </Badge>
                      </div>

                      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] text-muted-foreground">
                        <span>
                          Slug:{" "}
                          <code className="font-mono text-foreground">{detailApi.slug}</code>
                        </span>
                        <span aria-hidden="true" className="text-border">
                          ·
                        </span>
                        <span>
                          Version:{" "}
                          <code className="font-mono text-foreground">{detailApi.version}</code>
                        </span>
                        <span aria-hidden="true" className="text-border">
                          ·
                        </span>
                        <span className="inline-flex items-center gap-1">
                          <span>Base Path:</span>
                          <code className="font-mono text-foreground">{detailApi.basePath}</code>
                          <HelpTooltip fieldKey="api_base_path" guidedMode={guidedMode} />
                        </span>
                        <span aria-hidden="true" className="text-border">
                          ·
                        </span>
                        <span>
                          Routes:{" "}
                          <strong className="font-medium text-foreground">{apiRoutes.length}</strong>
                        </span>
                      </div>
                    </div>
                  </div>

                  <div className="flex shrink-0 flex-wrap items-center gap-2">
                    {onUpdateApiStatus && (
                      <Select
                        value={detailApi.status}
                        disabled={busy}
                        onValueChange={(value) => {
                          void onUpdateApiStatus({
                            apiId: detailApi.id,
                            status: value as ApiStatusOption,
                          });
                        }}
                      >
                        <SelectTrigger aria-label="Change API Status" size="sm" className="h-8 w-[124px]">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {API_STATUSES.map((status) => (
                            <SelectItem key={status} value={status}>
                              {status}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    )}

                    <ConfirmAlertDialog
                      trigger={
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          className="h-8 border-red-200 text-red-700 hover:bg-red-50 hover:text-red-800"
                          disabled={busy}
                        >
                          <Trash2 className="size-3.5" aria-hidden="true" />
                          <span>Delete API</span>
                        </Button>
                      }
                      title={`Delete API "${detailApi.name}"?`}
                      description="All routes and policies scoped to this API will also be removed."
                      confirmLabel="Delete API"
                      disabled={busy}
                      onConfirm={async () => {
                        await onDeleteApi(detailApi.id);
                        setFlowDirty(false);
                        onSelectApi("");
                      }}
                    />
                  </div>
                </div>

                <div className="flex items-center justify-between border-t bg-muted/25 px-4 py-1.5">
                  <TabsList aria-label="API Detail Sections" className="h-8">
                    <TabsTrigger value="routes" className="gap-1.5 text-xs">
                      <Route className="size-3.5" aria-hidden="true" />
                      <span>Overview &amp; Routes ({apiRoutes.length})</span>
                    </TabsTrigger>
                    <TabsTrigger value="policies" className="gap-1.5 text-xs">
                      <SlidersHorizontal className="size-3.5" aria-hidden="true" />
                      <span>Policy Flow</span>
                      {flowDirty && (
                        <Badge variant="warning" className="ml-0.5 h-4 px-1.5 py-0 text-[9px]">
                          Unsaved
                        </Badge>
                      )}
                    </TabsTrigger>
                  </TabsList>
                </div>
              </div>

              {pendingLeaveAction && (
                <Alert variant="warning">
                  <AlertTriangle className="size-4" aria-hidden="true" />
                  <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
                    <span>
                      You have unsaved changes in <strong>Policy Flow</strong>. Save your flow first
                      or discard changes to leave.
                    </span>
                    <div className="flex items-center gap-2">
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        className="bg-background"
                        onClick={() => setPendingLeaveAction(null)}
                      >
                        Stay
                      </Button>
                      <Button
                        type="button"
                        size="xs"
                        variant="destructive"
                        onClick={() => {
                          const fn = pendingLeaveAction;
                          setPendingLeaveAction(null);
                          setFlowDirty(false);
                          fn();
                        }}
                      >
                        Discard &amp; Leave
                      </Button>
                    </div>
                  </AlertDescription>
                </Alert>
              )}

                <TabsContent value="routes" className="mt-0">
                  <Card>
                <CardHeader className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between">
                  <div>
                    <CardTitle className="text-sm">Routes ({apiRoutes.length})</CardTitle>
                    <CardDescription>
                      Add method/path routes, toggle instant mocking, run live Try It tests, or
                      design route-level policies.
                    </CardDescription>
                  </div>
                </CardHeader>

                <CardContent className="flex flex-col gap-4">
                  {/* Add Route Form */}
                  <form
                    onSubmit={async (e) => {
                      e.preventDefault();
                      await onCreateRoute({
                        apiId: detailApi.id,
                        method: routeMethod,
                        pathPattern: routePath,
                      });
                    }}
                    className="flex flex-wrap items-center gap-2 sm:flex-nowrap"
                  >
                    <Select value={routeMethod} onValueChange={setRouteMethod}>
                      <SelectTrigger
                        aria-label="Route HTTP Method"
                        className="w-[116px] shrink-0 font-mono"
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {HTTP_METHODS.map((m) => (
                          <SelectItem key={m} value={m} className="font-mono">
                            {m}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <Input
                      aria-label="Route Path Pattern"
                      className="flex-1 font-mono"
                      value={routePath}
                      onChange={(e) => setRoutePath(e.target.value)}
                      placeholder={`${detailApi.basePath}/{id}`}
                      required
                    />
                    <Button type="submit" size="sm" disabled={busy}>
                      <Plus className="size-3.5" aria-hidden="true" />
                      <span>Add Route</span>
                    </Button>
                  </form>

                  <Separator />

                  {/* Route Filter Bar (shown when routes exist) */}
                  {apiRoutes.length > 0 && (
                    <div className="flex flex-wrap items-center gap-2.5">
                      <div className="relative min-w-[200px] flex-1">
                        <Search
                          className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
                          aria-hidden="true"
                        />
                        <Input
                          aria-label="Filter routes"
                          placeholder="Filter routes by path or method..."
                          value={routeSearch}
                          onChange={(e) => setRouteSearch(e.target.value)}
                          className="pl-8"
                        />
                      </div>
                      <Select value={routeMethodFilter} onValueChange={setRouteMethodFilter}>
                        <SelectTrigger aria-label="Filter routes by method" className="w-[140px]">
                          <SelectValue placeholder="All Methods" />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="ALL">All Methods</SelectItem>
                          {HTTP_METHODS.map((m) => (
                            <SelectItem key={m} value={m} className="font-mono">
                              {m}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                  )}

                  {apiRoutes.length === 0 ? (
                    <div className="rounded-lg border border-dashed py-12 text-center text-xs text-muted-foreground">
                      No routes configured for <strong>{detailApi.name}</strong> yet. Add your first
                      route above.
                    </div>
                  ) : filteredRoutes.length === 0 ? (
                    <div className="rounded-lg border border-dashed py-10 text-center text-xs text-muted-foreground">
                      No routes match your filter.
                    </div>
                  ) : (
                    <div className="rounded-md border">
                      <Table>
                        <TableHeader>
                          <TableRow>
                            <TableHead className="w-[110px]">Method</TableHead>
                            <TableHead>Path Pattern</TableHead>
                            <TableHead className="w-[180px]">Mock</TableHead>
                            <TableHead className="text-right">Actions</TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {filteredRoutes.map((r) => {
                            const ruleCount = r.mockResponseJson?.rules?.length ?? 0;
                            const mockStatusCode = r.mockResponseJson?.status_code;
                            return (
                              <TableRow key={r.id}>
                                <TableCell>
                                  <MethodBadge method={r.method} />
                                </TableCell>
                                <TableCell className="font-mono text-foreground">
                                  {r.pathPattern}
                                </TableCell>
                                <TableCell>
                                  <div className="inline-flex items-center gap-2">
                                    <Switch
                                      checked={r.mockEnabled}
                                      aria-label={`Mock ${r.method} ${r.pathPattern}`}
                                      disabled={busy}
                                      onCheckedChange={() => void onToggleRouteMock(r)}
                                    />
                                    {r.mockEnabled && (
                                      <Badge variant="info" className="font-mono text-[10px]">
                                        {ruleCount > 0
                                          ? `${ruleCount} ${ruleCount === 1 ? "rule" : "rules"}`
                                          : mockStatusCode
                                            ? `HTTP ${mockStatusCode}`
                                            : "Mock On"}
                                      </Badge>
                                    )}
                                  </div>
                                </TableCell>
                                <TableCell className="text-right">
                                  <div className="inline-flex items-center gap-1.5">
                                    {onOpenPlayground && (
                                      <Button
                                        type="button"
                                        size="xs"
                                        variant="outline"
                                        onClick={() => onOpenPlayground(r)}
                                      >
                                        <Play className="size-3" aria-hidden="true" />
                                        <span>Try It</span>
                                      </Button>
                                    )}
                                    <Button
                                      type="button"
                                      size="xs"
                                      variant="outline"
                                      onClick={() => {
                                        setActiveDetailTab("policies");
                                        onOpenPolicyDesigner({ kind: "ROUTE", routeId: r.id });
                                      }}
                                    >
                                      <SlidersHorizontal className="size-3" aria-hidden="true" />
                                      <span>Design Policies</span>
                                    </Button>
                                    <ConfirmAlertDialog
                                      trigger={
                                        <Button
                                          type="button"
                                          size="icon-sm"
                                          variant="outline"
                                          className="border-red-200 text-red-700 hover:bg-red-50 hover:text-red-800"
                                          aria-label={`Delete ${r.method} ${r.pathPattern}`}
                                          disabled={busy}
                                        >
                                          <Trash2 className="size-3.5" aria-hidden="true" />
                                        </Button>
                                      }
                                      title={`Delete route ${r.method} ${r.pathPattern}?`}
                                      description="Route-specific policies attached to this route will no longer apply."
                                      confirmLabel="Delete Route"
                                      disabled={busy}
                                      onConfirm={() => onDeleteRoute(r.id)}
                                    />
                                  </div>
                                </TableCell>
                              </TableRow>
                            );
                          })}
                        </TableBody>
                      </Table>
                    </div>
                  )}
                </CardContent>
              </Card>
                </TabsContent>

                <TabsContent value="policies" className="mt-0">
                  {effectiveDesignerTarget && (
                    <PolicyDesigner
                      embedded
                      env={env}
                      apis={apis}
                      routes={routes}
                      policies={policies}
                      apps={apps}
                      target={effectiveDesignerTarget}
                      focusStage={policyFocusStage}
                      preview={preview}
                      latestSnapshot={latestSnapshot}
                      guidedMode={guidedMode}
                      busy={busy}
                      onSavePolicy={onSavePolicy ?? (async () => {})}
                      onSaveFlow={onSaveFlow}
                      onTogglePolicy={onTogglePolicy ?? (async () => {})}
                      onDeletePolicy={onDeletePolicy ?? (async () => {})}
                      onRefreshPreview={onRefreshPreview ?? (async () => {})}
                      onChangeTarget={(next) => {
                        onChangeDesignerTarget?.(next);
                        onOpenPolicyDesigner(next);
                      }}
                      onOpenConsumers={onOpenConsumers}
                      onOpenPlayground={onOpenPlayground}
                      onDirtyChange={setFlowDirty}
                    />
                  )}
                </TabsContent>
              </Tabs>
          )}
        </TabsContent>
      </Tabs>

      {/* Register API Modal Dialog */}
      <Dialog
        open={createDialogOpen}
        onOpenChange={(open) => {
          setCreateDialogOpen(open);
          if (!open) resetCreateForm();
        }}
      >
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Register New API</DialogTitle>
            <DialogDescription>
              Define your API metadata, protocol, base path, and lifecycle status.
            </DialogDescription>
          </DialogHeader>

          <form
            onSubmit={async (e) => {
              e.preventDefault();
              const ok = await onCreateApi({
                name: apiName.trim(),
                slug: apiSlug.trim(),
                basePath: apiBasePath.trim(),
                protocol: apiProtocol,
                version: apiVersion.trim() || "v1",
                status: apiStatus,
              });
              if (ok !== false) {
                setCreateDialogOpen(false);
                resetCreateForm();
              }
            }}
            className="flex flex-col gap-4"
          >
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="grid gap-1.5">
                <Label htmlFor="api-name">API Name</Label>
                <Input
                  id="api-name"
                  placeholder="Orders Service"
                  value={apiName}
                  onChange={(e) => handleNameChange(e.target.value)}
                  required
                />
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="api-slug">Slug</Label>
                <Input
                  id="api-slug"
                  className="font-mono"
                  placeholder="orders-service"
                  value={apiSlug}
                  onChange={(e) => {
                    setSlugTouched(true);
                    setApiSlug(e.target.value);
                  }}
                  required
                />
              </div>
            </div>

            <div className="grid gap-1.5">
              <Label htmlFor="api-base-path">
                <span>Base Path</span>
                <HelpTooltip fieldKey="api_base_path" guidedMode={guidedMode} />
              </Label>
              <Input
                id="api-base-path"
                className="font-mono"
                placeholder="/v1/orders"
                value={apiBasePath}
                onChange={(e) => {
                  setBasePathTouched(true);
                  setApiBasePath(e.target.value);
                }}
                required
              />
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="grid gap-1.5">
                <Label htmlFor="api-protocol">Protocol</Label>
                <Select
                  value={apiProtocol}
                  onValueChange={(value) => setApiProtocol(value as ApiProtocolOption)}
                >
                  <SelectTrigger id="api-protocol">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {API_PROTOCOLS.map((protocol) => (
                      <SelectItem key={protocol} value={protocol}>
                        {protocol}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="grid gap-1.5">
                <Label htmlFor="api-version">Version</Label>
                <Input
                  id="api-version"
                  className="font-mono"
                  placeholder="v1"
                  value={apiVersion}
                  onChange={(e) => setApiVersion(e.target.value)}
                  required
                />
              </div>

              <div className="grid gap-1.5">
                <Label htmlFor="api-status">Status</Label>
                <Select
                  value={apiStatus}
                  onValueChange={(value) => setApiStatus(value as ApiStatusOption)}
                >
                  <SelectTrigger id="api-status">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {API_STATUSES.map((status) => (
                      <SelectItem key={status} value={status}>
                        {status}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            <DialogFooter className="pt-2">
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() => setCreateDialogOpen(false)}
              >
                Cancel
              </Button>
              <Button type="submit" disabled={busy}>
                <Plus className="size-3.5" aria-hidden="true" />
                <span>Register API</span>
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
