"use client";

import { useState } from "react";
import { ArrowRight, Play, Plus, SlidersHorizontal, Trash2, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { ConfirmAlertDialog } from "@/components/ui/confirm-dialog";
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
import {
  DEFAULT_UPSTREAM_URL,
  type ApiRecord,
  type DesignerTarget,
  type RouteRecord,
} from "./types";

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
  apis: ApiRecord[];
  routes: RouteRecord[];
  selectedApiId: string;
  guidedMode?: boolean;
  busy: boolean;
  onSelectApi: (apiId: string) => void;
  onCreateApi: (input: { name: string; slug: string; basePath: string }) => Promise<void>;
  onDeleteApi: (apiId: string) => Promise<void>;
  onImportOpenApi: (input: { specText: string; upstreamUrl: string }) => Promise<void>;
  onCreateRoute: (input: { apiId: string; method: string; pathPattern: string }) => Promise<void>;
  onToggleRouteMock: (route: RouteRecord) => Promise<void>;
  onDeleteRoute: (routeId: string) => Promise<void>;
  onOpenPolicyDesigner: (target: DesignerTarget) => void;
  onOpenPlayground?: (route: RouteRecord) => void;
  onResyncOpenApi?: (input: {
    apiId: string;
    specText: string;
    pruneRemovedRoutes: boolean;
  }) => Promise<void>;
  onExportGitOps?: (format: "json" | "yaml") => Promise<string | null>;
  onImportGitOps?: (bundleText: string) => Promise<void>;
}

export default function ApisView({
  apis,
  routes,
  selectedApiId,
  guidedMode = true,
  busy,
  onSelectApi,
  onCreateApi,
  onDeleteApi,
  onImportOpenApi,
  onCreateRoute,
  onToggleRouteMock,
  onDeleteRoute,
  onOpenPolicyDesigner,
  onOpenPlayground,
  onResyncOpenApi,
  onExportGitOps,
  onImportGitOps,
}: ApisViewProps) {
  const [mode, setMode] = useState<"registry" | "openapi" | "gitops">("registry");
  const [apiName, setApiName] = useState("");
  const [apiSlug, setApiSlug] = useState("");
  const [apiBasePath, setApiBasePath] = useState("/v1/orders");
  const [routeMethod, setRouteMethod] = useState("GET");
  const [routePath, setRoutePath] = useState("/v1/orders");
  const [openApiText, setOpenApiText] = useState(SAMPLE_OPENAPI);
  const [openApiUpstream, setOpenApiUpstream] = useState(DEFAULT_UPSTREAM_URL);
  const [resyncPrune, setResyncPrune] = useState(false);
  const [gitopsFormat, setGitopsFormat] = useState<"yaml" | "json">("yaml");
  const [gitopsBundleText, setGitopsBundleText] = useState("");

  const activeApi = apis.find((a) => a.id === selectedApiId) ?? apis[0] ?? null;
  const apiRoutes = activeApi ? routes.filter((r) => r.apiId === activeApi.id) : [];

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-6 p-6">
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
              Register REST/GraphQL/WebSocket APIs, import OpenAPI 3.0 specs, and configure routes.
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
                  {activeApi && onResyncOpenApi && (
                    <>
                      <Button
                        type="button"
                        variant="outline"
                        disabled={busy}
                        onClick={async () => {
                          await onResyncOpenApi({
                            apiId: activeApi.id,
                            specText: openApiText,
                            pruneRemovedRoutes: resyncPrune,
                          });
                          setMode("registry");
                        }}
                      >
                        Re-Sync Routes for &quot;{activeApi.name}&quot; (Preserve Policies)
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
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
            <Card>
              <CardHeader>
                <CardTitle className="text-sm">Registered APIs</CardTitle>
                <CardDescription>
                  Select an API row to inspect and configure its routes on the right.
                </CardDescription>
              </CardHeader>
              <CardContent className="flex flex-col gap-5">
                  <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    await onCreateApi({ name: apiName, slug: apiSlug, basePath: apiBasePath });
                    setApiName("");
                    setApiSlug("");
                  }}
                  className="flex flex-col gap-3"
                >
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div className="grid gap-1.5">
                      <Label htmlFor="api-name">API Name</Label>
                      <Input
                        id="api-name"
                        placeholder="Orders Service"
                        value={apiName}
                        onChange={(e) => setApiName(e.target.value)}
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
                        onChange={(e) => setApiSlug(e.target.value)}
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
                      value={apiBasePath}
                      onChange={(e) => setApiBasePath(e.target.value)}
                      required
                    />
                  </div>
                  <Button type="submit" size="sm" disabled={busy} className="w-fit">
                    <Plus className="size-3.5" aria-hidden="true" />
                    <span>Register API</span>
                  </Button>
                </form>

                <Separator />

                {apis.length === 0 ? (
                  <div className="rounded-lg border border-dashed py-10 text-center text-xs text-muted-foreground">
                    No APIs registered yet. Create one above or import OpenAPI 3.0.
                  </div>
                ) : (
                  <div className="rounded-md border">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>API</TableHead>
                          <TableHead>Base Path</TableHead>
                          <TableHead>Status</TableHead>
                          <TableHead className="text-right">Actions</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {apis.map((api) => (
                          <TableRow
                            key={api.id}
                            data-state={activeApi?.id === api.id ? "selected" : undefined}
                            className={cn(
                              "cursor-pointer",
                              activeApi?.id === api.id && "bg-muted/70"
                            )}
                            onClick={() => onSelectApi(api.id)}
                          >
                            <TableCell>
                              <div className="font-semibold text-foreground">{api.name}</div>
                              <div className="font-mono text-[11px] text-muted-foreground">
                                {api.slug} · {api.version}
                              </div>
                            </TableCell>
                            <TableCell className="font-mono">{api.basePath}</TableCell>
                            <TableCell>
                              <Badge variant="success">{api.status}</Badge>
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
                                  onClick={() =>
                                    onOpenPolicyDesigner({ kind: "API", apiId: api.id })
                                  }
                                >
                                  Policies
                                </Button>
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
                                  title={`Delete API "${api.name}"?`}
                                  description="All routes and policies scoped to this API will also be removed."
                                  confirmLabel="Delete API"
                                  disabled={busy}
                                  onConfirm={() => onDeleteApi(api.id)}
                                />
                              </div>
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="flex flex-row items-center justify-between gap-2">
                <div>
                  <CardTitle className="text-sm">
                    {activeApi ? `Routes · ${activeApi.name}` : "Routes"}
                  </CardTitle>
                  <CardDescription>
                    Add method/path routes, toggle instant mocking, or open Policy Designer.
                  </CardDescription>
                </div>
                {activeApi && (
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    onClick={() => onOpenPolicyDesigner({ kind: "API", apiId: activeApi.id })}
                  >
                    <span>Open in Policy Designer</span>
                    <ArrowRight className="size-3" aria-hidden="true" />
                  </Button>
                )}
              </CardHeader>
              <CardContent className="flex flex-col gap-4">
                {!activeApi ? (
                  <div className="rounded-lg border border-dashed py-10 text-center text-xs text-muted-foreground">
                    Select an API on the left to manage its routes.
                  </div>
                ) : (
                  <>
                    <form
                      onSubmit={async (e) => {
                        e.preventDefault();
                        await onCreateRoute({
                          apiId: activeApi.id,
                          method: routeMethod,
                          pathPattern: routePath,
                        });
                      }}
                      className="flex flex-wrap items-center gap-2 sm:flex-nowrap"
                    >
                      <Select value={routeMethod} onValueChange={setRouteMethod}>
                        <SelectTrigger className="w-[106px] shrink-0 font-mono">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {["GET", "POST", "PUT", "PATCH", "DELETE"].map((m) => (
                            <SelectItem key={m} value={m} className="font-mono">
                              {m}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      <Input
                        className="flex-1 font-mono"
                        value={routePath}
                        onChange={(e) => setRoutePath(e.target.value)}
                        placeholder="/v1/orders/{id}"
                        required
                      />
                      <Button type="submit" size="sm" disabled={busy}>
                        <Plus className="size-3.5" aria-hidden="true" />
                        <span>Route</span>
                      </Button>
                    </form>

                    {apiRoutes.length === 0 ? (
                      <div className="rounded-lg border border-dashed py-10 text-center text-xs text-muted-foreground">
                        No routes configured for {activeApi.name}.
                      </div>
                    ) : (
                      <div className="rounded-md border">
                        <Table>
                          <TableHeader>
                            <TableRow>
                              <TableHead>Method</TableHead>
                              <TableHead>Path</TableHead>
                              <TableHead>Mock</TableHead>
                              <TableHead className="text-right">Actions</TableHead>
                            </TableRow>
                          </TableHeader>
                          <TableBody>
                            {apiRoutes.map((r) => (
                              <TableRow key={r.id}>
                                <TableCell>
                                  <MethodBadge method={r.method} />
                                </TableCell>
                                <TableCell className="font-mono">{r.pathPattern}</TableCell>
                                <TableCell>
                                  <Switch
                                    checked={r.mockEnabled}
                                    aria-label={`Mock ${r.method} ${r.pathPattern}`}
                                    disabled={busy}
                                    onCheckedChange={() => void onToggleRouteMock(r)}
                                  />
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
                                      onClick={() =>
                                        onOpenPolicyDesigner({ kind: "ROUTE", routeId: r.id })
                                      }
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
                                          <X className="size-3.5" aria-hidden="true" />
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
                            ))}
                          </TableBody>
                        </Table>
                      </div>
                    )}
                  </>
                )}
              </CardContent>
            </Card>
          </div>
        </TabsContent>
      </Tabs>
    </div>
  );
}
