"use client";

import { useEffect, useMemo, useState } from "react";
import {
  ChevronLeft,
  ChevronRight,
  Plus,
  RotateCw,
  Search,
  Trash2,
  X,
} from "lucide-react";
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import HelpTooltip from "./HelpTooltip";
import type {
  ApiRecord,
  ApplicationRecord,
  PackageRecord,
  PlanRecord,
  SubscriptionRecord,
} from "./types";

const APP_STATUS_OPTIONS = ["ACTIVE", "SUSPENDED", "REVOKED"] as const;
const SUBSCRIPTION_STATUS_OPTIONS = ["ACTIVE", "PAUSED", "CANCELLED"] as const;

function getStatusBadgeVariant(status: string): "success" | "warning" | "destructive" | "secondary" {
  switch (status.toUpperCase()) {
    case "ACTIVE":
      return "success";
    case "PAUSED":
    case "PENDING":
    case "DRAFT":
      return "warning";
    case "SUSPENDED":
    case "REVOKED":
    case "CANCELLED":
    case "DISABLED":
      return "destructive";
    default:
      return "secondary";
  }
}

interface TablePaginationFooterProps {
  totalItems: number;
  pageStartIndex: number;
  pageSize: number;
  safePage: number;
  totalPages: number;
  itemLabel: string;
  onPageSizeChange: (nextSize: number) => void;
  onPageChange: (nextPage: number) => void;
}

function TablePaginationFooter({
  totalItems,
  pageStartIndex,
  pageSize,
  safePage,
  totalPages,
  itemLabel,
  onPageSizeChange,
  onPageChange,
}: TablePaginationFooterProps) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 pt-1 text-xs text-muted-foreground">
      <div>
        Showing{" "}
        <span className="font-medium text-foreground">
          {pageStartIndex + 1}–{Math.min(pageStartIndex + pageSize, totalItems)}
        </span>{" "}
        of <span className="font-medium text-foreground">{totalItems}</span> {itemLabel}
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <div className="flex items-center gap-2">
          <span>Rows per page</span>
          <Select
            value={String(pageSize)}
            onValueChange={(value) => onPageSizeChange(Number(value))}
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
            onClick={() => onPageChange(Math.max(1, safePage - 1))}
          >
            <ChevronLeft className="size-3.5" aria-hidden="true" />
          </Button>
          <Button
            type="button"
            size="icon-sm"
            variant="outline"
            aria-label="Next page"
            disabled={safePage >= totalPages}
            onClick={() => onPageChange(Math.min(totalPages, safePage + 1))}
          >
            <ChevronRight className="size-3.5" aria-hidden="true" />
          </Button>
        </div>
      </div>
    </div>
  );
}

interface ConsumersViewProps {
  apis: ApiRecord[];
  apps: ApplicationRecord[];
  packages: PackageRecord[];
  plans: PlanRecord[];
  subscriptions: SubscriptionRecord[];
  initialSubTab?: "apps" | "monetization" | "subscriptions";
  subTabToken?: number;
  guidedMode?: boolean;
  busy: boolean;
  onCreateApp: (input: { name: string; apiKey?: string }) => Promise<boolean | void>;
  onDeleteApp?: (appId: string) => Promise<void>;
  onRotateAppKey?: (input: { appId: string; gracePeriodHours: number }) => Promise<void>;
  onRevokeAppKey?: (input: { appId: string; revokeKeyId: string }) => Promise<void>;
  onCreatePackage: (input: { name: string; apiIds: string[] }) => Promise<boolean | void>;
  onDeletePackage?: (packageId: string) => Promise<void>;
  onCreatePlan: (input: {
    packageId: string;
    name: string;
    rateLimitRpm: number;
    monthlyQuota: number;
  }) => Promise<boolean | void>;
  onDeletePlan?: (planId: string) => Promise<void>;
  onCreateSubscription: (input: {
    applicationId: string;
    planId: string;
  }) => Promise<boolean | void>;
  onDeleteSubscription?: (subscriptionId: string) => Promise<void>;
}

export default function ConsumersView({
  apis,
  apps,
  packages,
  plans,
  subscriptions,
  initialSubTab = "apps",
  subTabToken = 0,
  guidedMode = true,
  busy,
  onCreateApp,
  onDeleteApp,
  onRotateAppKey,
  onRevokeAppKey,
  onCreatePackage,
  onDeletePackage,
  onCreatePlan,
  onDeletePlan,
  onCreateSubscription,
  onDeleteSubscription,
}: ConsumersViewProps) {
  const [subTab, setSubTab] = useState<"apps" | "monetization" | "subscriptions">(initialSubTab);

  useEffect(() => {
    setSubTab(initialSubTab);
  }, [initialSubTab, subTabToken]);

  // Applications table search, filters, pagination, and per-row rotation grace hours
  const [appSearch, setAppSearch] = useState("");
  const [appStatusFilter, setAppStatusFilter] = useState<string>("ALL");
  const [appPageSize, setAppPageSize] = useState<number>(10);
  const [appPage, setAppPage] = useState<number>(1);
  const [graceHoursByApp, setGraceHoursByApp] = useState<Record<string, number>>({});

  // Plans & Packages table search, filters, and pagination
  const [planSearch, setPlanSearch] = useState("");
  const [planPkgFilter, setPlanPkgFilter] = useState<string>("ALL");
  const [planPageSize, setPlanPageSize] = useState<number>(10);
  const [planPage, setPlanPage] = useState<number>(1);
  const [pkgSearch, setPkgSearch] = useState("");
  const [pkgPageSize, setPkgPageSize] = useState<number>(10);
  const [pkgPage, setPkgPage] = useState<number>(1);

  // Subscriptions table search, filters, and pagination
  const [subSearch, setSubSearch] = useState("");
  const [subPlanFilter, setSubPlanFilter] = useState<string>("ALL");
  const [subStatusFilter, setSubStatusFilter] = useState<string>("ALL");
  const [subPageSize, setSubPageSize] = useState<number>(10);
  const [subPage, setSubPage] = useState<number>(1);

  // Modal dialog states
  const [appDialogOpen, setAppDialogOpen] = useState(false);
  const [appName, setAppName] = useState("");
  const [appApiKey, setAppApiKey] = useState("");

  const [pkgDialogOpen, setPkgDialogOpen] = useState(false);
  const [pkgName, setPkgName] = useState("");
  const [pkgApiIds, setPkgApiIds] = useState<string[]>([]);

  const [planDialogOpen, setPlanDialogOpen] = useState(false);
  const [planPkgId, setPlanPkgId] = useState("");
  const [planName, setPlanName] = useState("");
  const [planRpm, setPlanRpm] = useState(60);
  const [planQuota, setPlanQuota] = useState(10000);

  const [subDialogOpen, setSubDialogOpen] = useState(false);
  const [subAppId, setSubAppId] = useState("");
  const [subPlanId, setSubPlanId] = useState("");

  const effectivePkgId = planPkgId || packages[0]?.id || "";
  const effectiveSubAppId = subAppId || apps[0]?.id || "";
  const effectiveSubPlanId = subPlanId || plans[0]?.id || "";

  // Lookup maps for clean O(1) table rendering
  const apiById = useMemo(() => new Map(apis.map((a) => [a.id, a])), [apis]);
  const appById = useMemo(() => new Map(apps.map((a) => [a.id, a])), [apps]);
  const pkgById = useMemo(() => new Map(packages.map((p) => [p.id, p])), [packages]);
  const planById = useMemo(() => new Map(plans.map((p) => [p.id, p])), [plans]);

  const subscriptionsByApp = useMemo(() => {
    const map = new Map<string, SubscriptionRecord[]>();
    for (const s of subscriptions) {
      const list = map.get(s.applicationId) ?? [];
      list.push(s);
      map.set(s.applicationId, list);
    }
    return map;
  }, [subscriptions]);

  const subscriptionCountByPlan = useMemo(() => {
    const map = new Map<string, number>();
    for (const s of subscriptions) {
      map.set(s.planId, (map.get(s.planId) ?? 0) + 1);
    }
    return map;
  }, [subscriptions]);

  const planCountByPkg = useMemo(() => {
    const map = new Map<string, number>();
    for (const p of plans) {
      map.set(p.packageId, (map.get(p.packageId) ?? 0) + 1);
    }
    return map;
  }, [plans]);

  // Filtered & paginated Applications
  const filteredApps = useMemo(() => {
    const q = appSearch.trim().toLowerCase();
    return apps.filter((app) => {
      if (appStatusFilter !== "ALL" && app.status.toUpperCase() !== appStatusFilter) {
        return false;
      }
      if (!q) return true;
      return (
        app.name.toLowerCase().includes(q) ||
        app.id.toLowerCase().includes(q) ||
        app.apiKeyHash.toLowerCase().includes(q)
      );
    });
  }, [appSearch, appStatusFilter, apps]);

  const appTotalPages = Math.max(1, Math.ceil(filteredApps.length / appPageSize));
  const appSafePage = Math.min(appPage, appTotalPages);
  const appPageStart = (appSafePage - 1) * appPageSize;
  const paginatedApps = filteredApps.slice(appPageStart, appPageStart + appPageSize);
  const hasAppFilters = appSearch.trim().length > 0 || appStatusFilter !== "ALL";

  // Filtered & paginated Plans
  const filteredPlans = useMemo(() => {
    const q = planSearch.trim().toLowerCase();
    return plans.filter((plan) => {
      if (planPkgFilter !== "ALL" && plan.packageId !== planPkgFilter) {
        return false;
      }
      if (!q) return true;
      const pkg = pkgById.get(plan.packageId);
      return (
        plan.name.toLowerCase().includes(q) ||
        (pkg?.name.toLowerCase().includes(q) ?? false) ||
        plan.packageId.toLowerCase().includes(q)
      );
    });
  }, [pkgById, planPkgFilter, planSearch, plans]);

  const planTotalPages = Math.max(1, Math.ceil(filteredPlans.length / planPageSize));
  const planSafePage = Math.min(planPage, planTotalPages);
  const planPageStart = (planSafePage - 1) * planPageSize;
  const paginatedPlans = filteredPlans.slice(planPageStart, planPageStart + planPageSize);
  const hasPlanFilters = planSearch.trim().length > 0 || planPkgFilter !== "ALL";

  // Filtered & paginated Packages
  const filteredPackages = useMemo(() => {
    const q = pkgSearch.trim().toLowerCase();
    if (!q) return packages;
    return packages.filter((pkg) => {
      const apiNames = pkg.apiIds
        .map((id) => apiById.get(id)?.name ?? id)
        .join(" ")
        .toLowerCase();
      return (
        pkg.name.toLowerCase().includes(q) ||
        pkg.id.toLowerCase().includes(q) ||
        apiNames.includes(q)
      );
    });
  }, [apiById, packages, pkgSearch]);

  const pkgTotalPages = Math.max(1, Math.ceil(filteredPackages.length / pkgPageSize));
  const pkgSafePage = Math.min(pkgPage, pkgTotalPages);
  const pkgPageStart = (pkgSafePage - 1) * pkgPageSize;
  const paginatedPackages = filteredPackages.slice(pkgPageStart, pkgPageStart + pkgPageSize);

  // Filtered & paginated Subscriptions
  const filteredSubs = useMemo(() => {
    const q = subSearch.trim().toLowerCase();
    return subscriptions.filter((sub) => {
      if (subPlanFilter !== "ALL" && sub.planId !== subPlanFilter) {
        return false;
      }
      if (subStatusFilter !== "ALL" && sub.status.toUpperCase() !== subStatusFilter) {
        return false;
      }
      if (!q) return true;
      const app = appById.get(sub.applicationId);
      const plan = planById.get(sub.planId);
      const pkg = plan ? pkgById.get(plan.packageId) : undefined;
      return (
        (app?.name.toLowerCase().includes(q) ?? false) ||
        sub.applicationId.toLowerCase().includes(q) ||
        (plan?.name.toLowerCase().includes(q) ?? false) ||
        (pkg?.name.toLowerCase().includes(q) ?? false)
      );
    });
  }, [appById, pkgById, planById, subPlanFilter, subSearch, subStatusFilter, subscriptions]);

  const subTotalPages = Math.max(1, Math.ceil(filteredSubs.length / subPageSize));
  const subSafePage = Math.min(subPage, subTotalPages);
  const subPageStart = (subSafePage - 1) * subPageSize;
  const paginatedSubs = filteredSubs.slice(subPageStart, subPageStart + subPageSize);
  const hasSubFilters =
    subSearch.trim().length > 0 || subPlanFilter !== "ALL" || subStatusFilter !== "ALL";

  function resetAppForm() {
    setAppName("");
    setAppApiKey("");
  }

  function resetPkgForm() {
    setPkgName("");
    setPkgApiIds([]);
  }

  function resetPlanForm(presetPackageId?: string) {
    setPlanPkgId(presetPackageId ?? packages[0]?.id ?? "");
    setPlanName("");
    setPlanRpm(60);
    setPlanQuota(10000);
  }

  function resetSubForm() {
    setSubAppId(apps[0]?.id ?? "");
    setSubPlanId(plans[0]?.id ?? "");
  }

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-6 p-6">
      <Tabs
        value={subTab}
        onValueChange={(v) => setSubTab(v as "apps" | "monetization" | "subscriptions")}
        className="gap-6"
      >
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex flex-col gap-1">
            <h1 className="text-xl font-semibold tracking-tight text-foreground">
              Consumers &amp; Monetization
            </h1>
            <p className="text-xs text-muted-foreground">
              Manage registered consumer applications, API keys, monetization packages, plans, and
              quotas.
            </p>
          </div>
          <TabsList>
            <TabsTrigger value="apps">Applications ({apps.length})</TabsTrigger>
            <TabsTrigger value="monetization">Packages &amp; Plans ({plans.length})</TabsTrigger>
            <TabsTrigger value="subscriptions">
              Subscriptions ({subscriptions.length})
            </TabsTrigger>
          </TabsList>
        </div>

        {/* TAB 1: APPLICATIONS (Full-width Table First) */}
        <TabsContent value="apps" className="mt-0">
          <Card>
            <CardHeader className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <CardTitle className="text-sm">Consumer Applications</CardTitle>
                <CardDescription>
                  Issue SHA-256 hashed API keys, rotate keys with zero-downtime grace periods, or
                  revoke retiring keys.
                </CardDescription>
              </div>
              <Button
                type="button"
                size="sm"
                disabled={busy}
                onClick={() => {
                  resetAppForm();
                  setAppDialogOpen(true);
                }}
              >
                <Plus className="size-3.5" aria-hidden="true" />
                <span>Register App</span>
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
                    aria-label="Search applications"
                    placeholder="Search by application name, ID, or key hash..."
                    value={appSearch}
                    onChange={(e) => {
                      setAppSearch(e.target.value);
                      setAppPage(1);
                    }}
                    className="pl-8"
                  />
                </div>

                <Select
                  value={appStatusFilter}
                  onValueChange={(value) => {
                    setAppStatusFilter(value);
                    setAppPage(1);
                  }}
                >
                  <SelectTrigger aria-label="Filter applications by status" className="w-[148px]">
                    <SelectValue placeholder="All Statuses" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="ALL">All Statuses</SelectItem>
                    {APP_STATUS_OPTIONS.map((status) => (
                      <SelectItem key={status} value={status}>
                        {status}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>

                {hasAppFilters && (
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      setAppSearch("");
                      setAppStatusFilter("ALL");
                      setAppPage(1);
                    }}
                  >
                    <X className="size-3.5" aria-hidden="true" />
                    <span>Reset</span>
                  </Button>
                )}
              </div>

              {apps.length === 0 ? (
                <div className="rounded-lg border border-dashed py-12 text-center text-xs text-muted-foreground">
                  No consumer applications registered yet. Click <strong>Register App</strong> above
                  to issue a hashed API key.
                </div>
              ) : filteredApps.length === 0 ? (
                <div className="rounded-lg border border-dashed py-12 text-center text-xs text-muted-foreground">
                  No applications match your current search or filters.
                </div>
              ) : (
                <>
                  <div className="rounded-md border">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>Application</TableHead>
                          <TableHead className="w-[110px]">Status</TableHead>
                          <TableHead>Subscriptions</TableHead>
                          <TableHead>
                            <span className="inline-flex items-center gap-1.5">
                              <span>Active Keys &amp; Rotation</span>
                              <HelpTooltip
                                fieldKey="api_key_grace"
                                guidedMode={guidedMode}
                                align="right"
                              />
                            </span>
                          </TableHead>
                          {onDeleteApp && <TableHead className="text-right">Actions</TableHead>}
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {paginatedApps.map((app) => {
                          const entries =
                            Array.isArray(app.apiKeyEntries) && app.apiKeyEntries.length > 0
                              ? app.apiKeyEntries
                              : [
                                  {
                                    id: "primary",
                                    hash: app.apiKeyHash,
                                    createdAt: "",
                                    expiresAt: null,
                                  },
                                ];
                          const appSubs = subscriptionsByApp.get(app.id) ?? [];
                          const appGraceHours = graceHoursByApp[app.id] ?? 24;
                          return (
                            <TableRow key={app.id}>
                              <TableCell className="max-w-[220px]">
                                <div className="truncate font-semibold text-foreground" title={app.name}>
                                  {app.name}
                                </div>
                                <div className="truncate font-mono text-[11px] text-muted-foreground">
                                  {app.id}
                                </div>
                              </TableCell>
                              <TableCell>
                                <Badge variant={getStatusBadgeVariant(app.status)}>
                                  {app.status}
                                </Badge>
                              </TableCell>
                              <TableCell>
                                {appSubs.length === 0 ? (
                                  <span className="text-xs text-muted-foreground">None</span>
                                ) : (
                                  <div className="flex flex-wrap gap-1">
                                    {appSubs.map((s) => {
                                      const plan = planById.get(s.planId);
                                      return (
                                        <Badge
                                          key={s.id}
                                          variant="secondary"
                                          className="text-[11px]"
                                        >
                                          {plan?.name ?? s.planId}
                                        </Badge>
                                      );
                                    })}
                                  </div>
                                )}
                              </TableCell>
                              <TableCell>
                                <div className="flex flex-col gap-2">
                                  {entries.map((entry) => (
                                    <div
                                      key={entry.id}
                                      className="flex flex-wrap items-center justify-between gap-2 text-xs"
                                    >
                                      <div className="inline-flex items-center gap-1.5 font-mono text-[11px]">
                                        <span>{entry.hash.slice(0, 14)}...</span>
                                        {entry.expiresAt ? (
                                          <Badge variant="warning" className="text-[10px]">
                                            grace until {entry.expiresAt.slice(0, 16)}Z
                                          </Badge>
                                        ) : (
                                          <Badge variant="success" className="text-[10px]">
                                            primary
                                          </Badge>
                                        )}
                                      </div>
                                      {onRevokeAppKey && entries.length > 1 && (
                                        <ConfirmAlertDialog
                                          trigger={
                                            <Button
                                              type="button"
                                              size="xs"
                                              variant="outline"
                                              disabled={busy}
                                            >
                                              Revoke
                                            </Button>
                                          }
                                          title={`Revoke API key for "${app.name}"?`}
                                          description="Clients still using this retiring key will immediately receive HTTP 401 after the next publish."
                                          confirmLabel="Revoke Key"
                                          disabled={busy}
                                          onConfirm={() =>
                                            onRevokeAppKey({
                                              appId: app.id,
                                              revokeKeyId: entry.id,
                                            })
                                          }
                                        />
                                      )}
                                    </div>
                                  ))}
                                  {onRotateAppKey && (
                                    <div className="flex items-center gap-1.5 pt-1">
                                      <Select
                                        value={String(appGraceHours)}
                                        onValueChange={(v) =>
                                          setGraceHoursByApp((prev) => ({
                                            ...prev,
                                            [app.id]: Number(v),
                                          }))
                                        }
                                      >
                                        <SelectTrigger
                                          aria-label={`Grace period for ${app.name}`}
                                          size="sm"
                                          className="h-7 w-[132px] text-xs"
                                        >
                                          <SelectValue />
                                        </SelectTrigger>
                                        <SelectContent>
                                          <SelectItem value="0">0h (Immediate)</SelectItem>
                                          <SelectItem value="1">1h grace</SelectItem>
                                          <SelectItem value="24">24h grace</SelectItem>
                                          <SelectItem value="72">72h grace</SelectItem>
                                        </SelectContent>
                                      </Select>
                                      <Button
                                        type="button"
                                        size="xs"
                                        variant="outline"
                                        disabled={busy}
                                        onClick={() =>
                                          void onRotateAppKey({
                                            appId: app.id,
                                            gracePeriodHours: appGraceHours,
                                          })
                                        }
                                      >
                                        <RotateCw className="size-3" aria-hidden="true" />
                                        <span>Rotate Key</span>
                                      </Button>
                                    </div>
                                  )}
                                </div>
                              </TableCell>
                              {onDeleteApp && (
                                <TableCell className="text-right">
                                  <ConfirmAlertDialog
                                    trigger={
                                      <Button
                                        type="button"
                                        size="icon-sm"
                                        variant="outline"
                                        className="border-red-200 text-red-700 hover:bg-red-50 hover:text-red-800"
                                        aria-label={`Delete application ${app.name}`}
                                        disabled={busy}
                                      >
                                        <Trash2 className="size-3.5" aria-hidden="true" />
                                      </Button>
                                    }
                                    title={`Delete application "${app.name}"?`}
                                    description="Its API keys and active subscriptions will also be removed after the next publish."
                                    confirmLabel="Delete Application"
                                    disabled={busy}
                                    onConfirm={() => onDeleteApp(app.id)}
                                  />
                                </TableCell>
                              )}
                            </TableRow>
                          );
                        })}
                      </TableBody>
                    </Table>
                  </div>

                  <TablePaginationFooter
                    totalItems={filteredApps.length}
                    pageStartIndex={appPageStart}
                    pageSize={appPageSize}
                    safePage={appSafePage}
                    totalPages={appTotalPages}
                    itemLabel="applications"
                    onPageSizeChange={(size) => {
                      setAppPageSize(size);
                      setAppPage(1);
                    }}
                    onPageChange={setAppPage}
                  />
                </>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {/* TAB 2: PACKAGES & PLANS (Full-width Tables First) */}
        <TabsContent value="monetization" className="mt-0">
          <div className="flex flex-col gap-5">
            {/* Tiered Plans Table Card */}
            <Card>
              <CardHeader className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <CardTitle className="text-sm">Tiered Plans</CardTitle>
                  <CardDescription>
                    Plans compiled into ConfigSnapshot are enforced atomically in Redis.
                  </CardDescription>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    onClick={() => {
                      resetPkgForm();
                      setPkgDialogOpen(true);
                    }}
                  >
                    <Plus className="size-3.5" aria-hidden="true" />
                    <span>Create Package</span>
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    disabled={busy}
                    onClick={() => {
                      resetPlanForm();
                      setPlanDialogOpen(true);
                    }}
                  >
                    <Plus className="size-3.5" aria-hidden="true" />
                    <span>Create Plan</span>
                  </Button>
                </div>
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
                      aria-label="Search plans"
                      placeholder="Search plans by name or package..."
                      value={planSearch}
                      onChange={(e) => {
                        setPlanSearch(e.target.value);
                        setPlanPage(1);
                      }}
                      className="pl-8"
                    />
                  </div>

                  <Select
                    value={planPkgFilter}
                    onValueChange={(value) => {
                      setPlanPkgFilter(value);
                      setPlanPage(1);
                    }}
                  >
                    <SelectTrigger aria-label="Filter plans by package" className="w-[180px]">
                      <SelectValue placeholder="All Packages" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="ALL">All Packages</SelectItem>
                      {packages.map((pkg) => (
                        <SelectItem key={pkg.id} value={pkg.id}>
                          {pkg.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>

                  {hasPlanFilters && (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={() => {
                        setPlanSearch("");
                        setPlanPkgFilter("ALL");
                        setPlanPage(1);
                      }}
                    >
                      <X className="size-3.5" aria-hidden="true" />
                      <span>Reset</span>
                    </Button>
                  )}
                </div>

                {plans.length === 0 ? (
                  <div className="rounded-lg border border-dashed py-12 text-center text-xs text-muted-foreground">
                    No tiered plans configured yet. Click{" "}
                    <strong>{packages.length === 0 ? "Create Package" : "Create Plan"}</strong>{" "}
                    above to configure rate limits and monthly quotas.
                  </div>
                ) : filteredPlans.length === 0 ? (
                  <div className="rounded-lg border border-dashed py-12 text-center text-xs text-muted-foreground">
                    No plans match your current search or filters.
                  </div>
                ) : (
                  <>
                    <div className="rounded-md border">
                      <Table>
                        <TableHeader>
                          <TableRow>
                            <TableHead>Plan</TableHead>
                            <TableHead>Package</TableHead>
                            <TableHead>
                              <span className="inline-flex items-center gap-1">
                                <span>Rate Limit (RPM)</span>
                                <HelpTooltip
                                  fieldKey="plan_rate_limit_rpm"
                                  guidedMode={guidedMode}
                                />
                              </span>
                            </TableHead>
                            <TableHead>
                              <span className="inline-flex items-center gap-1">
                                <span>Monthly Quota</span>
                                <HelpTooltip
                                  fieldKey="plan_monthly_quota"
                                  guidedMode={guidedMode}
                                />
                              </span>
                            </TableHead>
                            <TableHead>Subscriptions</TableHead>
                            <TableHead>Status</TableHead>
                            {onDeletePlan && <TableHead className="text-right">Actions</TableHead>}
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {paginatedPlans.map((p) => {
                            const pkg = pkgById.get(p.packageId);
                            const subCount = subscriptionCountByPlan.get(p.id) ?? 0;
                            return (
                              <TableRow key={p.id}>
                                <TableCell className="font-semibold text-foreground">
                                  {p.name}
                                </TableCell>
                                <TableCell>{pkg?.name ?? p.packageId}</TableCell>
                                <TableCell className="font-mono">{p.rateLimitRpm}</TableCell>
                                <TableCell className="font-mono">
                                  {p.monthlyQuota.toLocaleString()}
                                </TableCell>
                                <TableCell>
                                  <Badge variant="secondary" className="font-mono text-[11px]">
                                    {subCount} {subCount === 1 ? "sub" : "subs"}
                                  </Badge>
                                </TableCell>
                                <TableCell>
                                  <Badge variant={getStatusBadgeVariant(p.status)}>
                                    {p.status}
                                  </Badge>
                                </TableCell>
                                {onDeletePlan && (
                                  <TableCell className="text-right">
                                    <ConfirmAlertDialog
                                      trigger={
                                        <Button
                                          type="button"
                                          size="icon-sm"
                                          variant="outline"
                                          className="border-red-200 text-red-700 hover:bg-red-50 hover:text-red-800"
                                          aria-label={`Delete plan ${p.name}`}
                                          disabled={busy}
                                        >
                                          <Trash2 className="size-3.5" aria-hidden="true" />
                                        </Button>
                                      }
                                      title={`Delete plan "${p.name}"?`}
                                      description="All active subscriptions attached to this plan will also be removed."
                                      confirmLabel="Delete Plan"
                                      disabled={busy}
                                      onConfirm={() => onDeletePlan(p.id)}
                                    />
                                  </TableCell>
                                )}
                              </TableRow>
                            );
                          })}
                        </TableBody>
                      </Table>
                    </div>

                    <TablePaginationFooter
                      totalItems={filteredPlans.length}
                      pageStartIndex={planPageStart}
                      pageSize={planPageSize}
                      safePage={planSafePage}
                      totalPages={planTotalPages}
                      itemLabel="plans"
                      onPageSizeChange={(size) => {
                        setPlanPageSize(size);
                        setPlanPage(1);
                      }}
                      onPageChange={setPlanPage}
                    />
                  </>
                )}
              </CardContent>
            </Card>

            {/* API Packages Table Card */}
            <Card>
              <CardHeader className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <CardTitle className="text-sm">API Packages ({packages.length})</CardTitle>
                  <CardDescription>
                    Group APIs into reusable bundles that tiered plans enforce.
                  </CardDescription>
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => {
                    resetPkgForm();
                    setPkgDialogOpen(true);
                  }}
                >
                  <Plus className="size-3.5" aria-hidden="true" />
                  <span>Create Package</span>
                </Button>
              </CardHeader>

              <CardContent className="flex flex-col gap-4">
                {packages.length > 0 && (
                  <div className="flex flex-wrap items-center gap-2.5">
                    <div className="relative min-w-[220px] flex-1">
                      <Search
                        className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
                        aria-hidden="true"
                      />
                      <Input
                        aria-label="Search packages"
                        placeholder="Search packages by name or included API..."
                        value={pkgSearch}
                        onChange={(e) => {
                          setPkgSearch(e.target.value);
                          setPkgPage(1);
                        }}
                        className="pl-8"
                      />
                    </div>
                    {pkgSearch.trim().length > 0 && (
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        onClick={() => {
                          setPkgSearch("");
                          setPkgPage(1);
                        }}
                      >
                        <X className="size-3.5" aria-hidden="true" />
                        <span>Reset</span>
                      </Button>
                    )}
                  </div>
                )}

                {packages.length === 0 ? (
                  <div className="rounded-lg border border-dashed py-10 text-center text-xs text-muted-foreground">
                    No API packages created yet. Click <strong>Create Package</strong> above to
                    bundle your APIs.
                  </div>
                ) : filteredPackages.length === 0 ? (
                  <div className="rounded-lg border border-dashed py-10 text-center text-xs text-muted-foreground">
                    No packages match your search.
                  </div>
                ) : (
                  <>
                    <div className="rounded-md border">
                      <Table>
                        <TableHeader>
                          <TableRow>
                            <TableHead>Package</TableHead>
                            <TableHead>Included APIs</TableHead>
                            <TableHead>Plans</TableHead>
                            <TableHead>Status</TableHead>
                            <TableHead className="text-right">Actions</TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {paginatedPackages.map((pkg) => {
                            const planCount = planCountByPkg.get(pkg.id) ?? 0;
                            return (
                              <TableRow key={pkg.id}>
                                <TableCell>
                                  <div className="font-semibold text-foreground">{pkg.name}</div>
                                  <div className="font-mono text-[11px] text-muted-foreground">
                                    {pkg.id}
                                  </div>
                                </TableCell>
                                <TableCell>
                                  {pkg.apiIds.length === 0 ? (
                                    <span className="text-xs text-muted-foreground">No APIs</span>
                                  ) : (
                                    <div className="flex flex-wrap gap-1">
                                      {pkg.apiIds.map((apiId) => (
                                        <Badge key={apiId} variant="outline" className="text-[11px]">
                                          {apiById.get(apiId)?.name ?? apiId}
                                        </Badge>
                                      ))}
                                    </div>
                                  )}
                                </TableCell>
                                <TableCell>
                                  <Badge variant="secondary" className="font-mono text-[11px]">
                                    {planCount} {planCount === 1 ? "plan" : "plans"}
                                  </Badge>
                                </TableCell>
                                <TableCell>
                                  <Badge variant={getStatusBadgeVariant(pkg.status)}>
                                    {pkg.status}
                                  </Badge>
                                </TableCell>
                                <TableCell className="text-right">
                                  <div className="inline-flex items-center gap-1.5">
                                    <Button
                                      type="button"
                                      size="xs"
                                      variant="outline"
                                      disabled={busy}
                                      onClick={() => {
                                        resetPlanForm(pkg.id);
                                        setPlanDialogOpen(true);
                                      }}
                                    >
                                      <Plus className="size-3" aria-hidden="true" />
                                      <span>Add Plan</span>
                                    </Button>
                                    {onDeletePackage && (
                                      <ConfirmAlertDialog
                                        trigger={
                                          <Button
                                            type="button"
                                            size="icon-sm"
                                            variant="outline"
                                            className="border-red-200 text-red-700 hover:bg-red-50 hover:text-red-800"
                                            aria-label={`Delete package ${pkg.name}`}
                                            disabled={busy}
                                          >
                                            <Trash2 className="size-3.5" aria-hidden="true" />
                                          </Button>
                                        }
                                        title={`Delete package "${pkg.name}"?`}
                                        description="All plans and subscriptions inside this package will also be removed."
                                        confirmLabel="Delete Package"
                                        disabled={busy}
                                        onConfirm={() => onDeletePackage(pkg.id)}
                                      />
                                    )}
                                  </div>
                                </TableCell>
                              </TableRow>
                            );
                          })}
                        </TableBody>
                      </Table>
                    </div>

                    <TablePaginationFooter
                      totalItems={filteredPackages.length}
                      pageStartIndex={pkgPageStart}
                      pageSize={pkgPageSize}
                      safePage={pkgSafePage}
                      totalPages={pkgTotalPages}
                      itemLabel="packages"
                      onPageSizeChange={(size) => {
                        setPkgPageSize(size);
                        setPkgPage(1);
                      }}
                      onPageChange={setPkgPage}
                    />
                  </>
                )}
              </CardContent>
            </Card>
          </div>
        </TabsContent>

        {/* TAB 3: SUBSCRIPTIONS (Full-width Table First) */}
        <TabsContent value="subscriptions" className="mt-0">
          <Card>
            <CardHeader className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <CardTitle className="text-sm">Subscriptions</CardTitle>
                <CardDescription>
                  Active consumer-to-plan entitlements synced to Data Plane on publish.
                </CardDescription>
              </div>
              <Button
                type="button"
                size="sm"
                disabled={busy}
                onClick={() => {
                  resetSubForm();
                  setSubDialogOpen(true);
                }}
              >
                <Plus className="size-3.5" aria-hidden="true" />
                <span>Activate Subscription</span>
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
                    aria-label="Search subscriptions"
                    placeholder="Search by application, plan, or package..."
                    value={subSearch}
                    onChange={(e) => {
                      setSubSearch(e.target.value);
                      setSubPage(1);
                    }}
                    className="pl-8"
                  />
                </div>

                <Select
                  value={subPlanFilter}
                  onValueChange={(value) => {
                    setSubPlanFilter(value);
                    setSubPage(1);
                  }}
                >
                  <SelectTrigger aria-label="Filter subscriptions by plan" className="w-[170px]">
                    <SelectValue placeholder="All Plans" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="ALL">All Plans</SelectItem>
                    {plans.map((plan) => (
                      <SelectItem key={plan.id} value={plan.id}>
                        {plan.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>

                <Select
                  value={subStatusFilter}
                  onValueChange={(value) => {
                    setSubStatusFilter(value);
                    setSubPage(1);
                  }}
                >
                  <SelectTrigger aria-label="Filter subscriptions by status" className="w-[144px]">
                    <SelectValue placeholder="All Statuses" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="ALL">All Statuses</SelectItem>
                    {SUBSCRIPTION_STATUS_OPTIONS.map((status) => (
                      <SelectItem key={status} value={status}>
                        {status}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>

                {hasSubFilters && (
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      setSubSearch("");
                      setSubPlanFilter("ALL");
                      setSubStatusFilter("ALL");
                      setSubPage(1);
                    }}
                  >
                    <X className="size-3.5" aria-hidden="true" />
                    <span>Reset</span>
                  </Button>
                )}
              </div>

              {subscriptions.length === 0 ? (
                <div className="rounded-lg border border-dashed py-12 text-center text-xs text-muted-foreground">
                  No active subscriptions yet. Click <strong>Activate Subscription</strong> above to
                  bind a consumer application to a monetization plan.
                </div>
              ) : filteredSubs.length === 0 ? (
                <div className="rounded-lg border border-dashed py-12 text-center text-xs text-muted-foreground">
                  No subscriptions match your current search or filters.
                </div>
              ) : (
                <>
                  <div className="rounded-md border">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>Application</TableHead>
                          <TableHead>Plan</TableHead>
                          <TableHead>Limits</TableHead>
                          <TableHead>Status</TableHead>
                          {onDeleteSubscription && (
                            <TableHead className="text-right">Actions</TableHead>
                          )}
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {paginatedSubs.map((s) => {
                          const app = appById.get(s.applicationId);
                          const plan = planById.get(s.planId);
                          const pkg = plan ? pkgById.get(plan.packageId) : undefined;
                          return (
                            <TableRow key={s.id}>
                              <TableCell>
                                <div className="font-medium text-foreground">
                                  {app?.name ?? s.applicationId}
                                </div>
                                <div className="font-mono text-[11px] text-muted-foreground">
                                  {s.applicationId}
                                </div>
                              </TableCell>
                              <TableCell>
                                <div className="font-medium text-foreground">
                                  {plan?.name ?? s.planId}
                                </div>
                                {pkg && (
                                  <div className="text-[11px] text-muted-foreground">
                                    {pkg.name}
                                  </div>
                                )}
                              </TableCell>
                              <TableCell className="font-mono text-xs text-muted-foreground">
                                {plan
                                  ? `${plan.rateLimitRpm} RPM · ${plan.monthlyQuota.toLocaleString()}/mo`
                                  : "—"}
                              </TableCell>
                              <TableCell>
                                <Badge variant={getStatusBadgeVariant(s.status)}>{s.status}</Badge>
                              </TableCell>
                              {onDeleteSubscription && (
                                <TableCell className="text-right">
                                  <ConfirmAlertDialog
                                    trigger={
                                      <Button
                                        type="button"
                                        size="icon-sm"
                                        variant="outline"
                                        className="border-red-200 text-red-700 hover:bg-red-50 hover:text-red-800"
                                        aria-label={`Remove subscription for ${app?.name ?? s.applicationId}`}
                                        disabled={busy}
                                      >
                                        <Trash2 className="size-3.5" aria-hidden="true" />
                                      </Button>
                                    }
                                    title={`Remove subscription for "${app?.name ?? s.applicationId}"?`}
                                    description="This application will no longer be bound to this plan's quota after the next publish."
                                    confirmLabel="Remove Subscription"
                                    disabled={busy}
                                    onConfirm={() => onDeleteSubscription(s.id)}
                                  />
                                </TableCell>
                              )}
                            </TableRow>
                          );
                        })}
                      </TableBody>
                    </Table>
                  </div>

                  <TablePaginationFooter
                    totalItems={filteredSubs.length}
                    pageStartIndex={subPageStart}
                    pageSize={subPageSize}
                    safePage={subSafePage}
                    totalPages={subTotalPages}
                    itemLabel="subscriptions"
                    onPageSizeChange={(size) => {
                      setSubPageSize(size);
                      setSubPage(1);
                    }}
                    onPageChange={setSubPage}
                  />
                </>
              )}
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

      {/* Register Consumer Application Modal Dialog */}
      <Dialog
        open={appDialogOpen}
        onOpenChange={(open) => {
          setAppDialogOpen(open);
          if (!open) resetAppForm();
        }}
      >
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Register Consumer Application</DialogTitle>
            <DialogDescription>
              Issue SHA-256 hashed API keys verified in constant time by Rust Data Plane.
            </DialogDescription>
          </DialogHeader>

          <form
            className="flex flex-col gap-4"
            onSubmit={async (e) => {
              e.preventDefault();
              const ok = await onCreateApp({
                name: appName.trim(),
                apiKey: appApiKey.trim().length >= 8 ? appApiKey.trim() : undefined,
              });
              if (ok !== false) {
                setAppDialogOpen(false);
                resetAppForm();
              }
            }}
          >
            <div className="grid gap-1.5">
              <Label htmlFor="app-name">Application Name</Label>
              <Input
                id="app-name"
                placeholder="Mobile App iOS"
                value={appName}
                onChange={(e) => setAppName(e.target.value)}
                required
              />
            </div>

            <div className="grid gap-1.5">
              <Label htmlFor="app-key">API Key (optional, leave empty to auto-generate)</Label>
              <Input
                id="app-key"
                className="font-mono"
                placeholder="min 8 chars..."
                value={appApiKey}
                onChange={(e) => setAppApiKey(e.target.value)}
              />
            </div>

            <DialogFooter className="pt-2">
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() => setAppDialogOpen(false)}
              >
                Cancel
              </Button>
              <Button type="submit" disabled={busy}>
                <Plus className="size-3.5" aria-hidden="true" />
                <span>Create Consumer App</span>
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Create Package Modal Dialog */}
      <Dialog
        open={pkgDialogOpen}
        onOpenChange={(open) => {
          setPkgDialogOpen(open);
          if (!open) resetPkgForm();
        }}
      >
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Create API Package</DialogTitle>
            <DialogDescription>
              Group APIs into a package to attach RPM rate limits and monthly quotas.
            </DialogDescription>
          </DialogHeader>

          <form
            className="flex flex-col gap-4"
            onSubmit={async (e) => {
              e.preventDefault();
              const ok = await onCreatePackage({
                name: pkgName.trim(),
                apiIds: pkgApiIds.length > 0 ? pkgApiIds : apis[0] ? [apis[0].id] : [],
              });
              if (ok !== false) {
                setPkgDialogOpen(false);
                resetPkgForm();
              }
            }}
          >
            <div className="grid gap-1.5">
              <Label htmlFor="pkg-name">Package Name</Label>
              <Input
                id="pkg-name"
                placeholder="Commerce Core Bundle"
                value={pkgName}
                onChange={(e) => setPkgName(e.target.value)}
                required
              />
            </div>

            {apis.length > 0 && (
              <div className="grid gap-2">
                <Label>Included APIs</Label>
                <div className="flex flex-wrap gap-3 rounded-lg border bg-muted/30 p-3">
                  {apis.map((api) => (
                    <div key={api.id} className="flex items-center gap-2">
                      <Checkbox
                        id={`pkg-api-${api.id}`}
                        checked={pkgApiIds.includes(api.id)}
                        onCheckedChange={(checked) =>
                          setPkgApiIds((prev) =>
                            checked === true
                              ? [...prev, api.id]
                              : prev.filter((id) => id !== api.id)
                          )
                        }
                      />
                      <Label htmlFor={`pkg-api-${api.id}`} className="cursor-pointer font-normal">
                        {api.name}
                      </Label>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <DialogFooter className="pt-2">
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() => setPkgDialogOpen(false)}
              >
                Cancel
              </Button>
              <Button type="submit" disabled={busy}>
                <Plus className="size-3.5" aria-hidden="true" />
                <span>Create Package</span>
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Create Tiered Plan Modal Dialog */}
      <Dialog
        open={planDialogOpen}
        onOpenChange={(open) => {
          setPlanDialogOpen(open);
          if (!open) resetPlanForm();
        }}
      >
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Create Tiered Plan</DialogTitle>
            <DialogDescription>
              Configure per-minute rate limits and monthly quotas enforced in Redis.
            </DialogDescription>
          </DialogHeader>

          <form
            className="flex flex-col gap-4"
            onSubmit={async (e) => {
              e.preventDefault();
              const ok = await onCreatePlan({
                packageId: effectivePkgId,
                name: planName.trim(),
                rateLimitRpm: planRpm,
                monthlyQuota: planQuota,
              });
              if (ok !== false) {
                setPlanDialogOpen(false);
                resetPlanForm();
              }
            }}
          >
            <div className="grid gap-1.5">
              <Label>Package</Label>
              <Select
                value={effectivePkgId || undefined}
                onValueChange={setPlanPkgId}
                disabled={packages.length === 0}
              >
                <SelectTrigger>
                  <SelectValue placeholder="Create a package first" />
                </SelectTrigger>
                <SelectContent>
                  {packages.map((pkg) => (
                    <SelectItem key={pkg.id} value={pkg.id}>
                      {pkg.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {packages.length === 0 && (
                <p className="text-[11px] text-muted-foreground">
                  Create an API package first before adding a tiered plan.
                </p>
              )}
            </div>

            <div className="grid gap-1.5">
              <Label htmlFor="plan-name">Plan Name</Label>
              <Input
                id="plan-name"
                placeholder="Pro Tier"
                value={planName}
                onChange={(e) => setPlanName(e.target.value)}
                required
              />
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="grid gap-1.5">
                <Label htmlFor="plan-rpm">
                  <span>Rate Limit (RPM)</span>
                  <HelpTooltip fieldKey="plan_rate_limit_rpm" guidedMode={guidedMode} />
                </Label>
                <Input
                  id="plan-rpm"
                  type="number"
                  min={1}
                  value={planRpm}
                  onChange={(e) => setPlanRpm(Number(e.target.value))}
                  required
                />
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="plan-quota">
                  <span>Monthly Quota</span>
                  <HelpTooltip fieldKey="plan_monthly_quota" guidedMode={guidedMode} />
                </Label>
                <Input
                  id="plan-quota"
                  type="number"
                  min={1}
                  value={planQuota}
                  onChange={(e) => setPlanQuota(Number(e.target.value))}
                  required
                />
              </div>
            </div>

            <DialogFooter className="pt-2">
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() => setPlanDialogOpen(false)}
              >
                Cancel
              </Button>
              <Button type="submit" disabled={busy || !effectivePkgId}>
                <Plus className="size-3.5" aria-hidden="true" />
                <span>Create Plan</span>
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Activate Subscription Modal Dialog */}
      <Dialog
        open={subDialogOpen}
        onOpenChange={(open) => {
          setSubDialogOpen(open);
          if (!open) resetSubForm();
        }}
      >
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Activate Subscription</DialogTitle>
            <DialogDescription>
              Bind a registered consumer application to a monetization plan.
            </DialogDescription>
          </DialogHeader>

          <form
            className="flex flex-col gap-4"
            onSubmit={async (e) => {
              e.preventDefault();
              const ok = await onCreateSubscription({
                applicationId: effectiveSubAppId,
                planId: effectiveSubPlanId,
              });
              if (ok !== false) {
                setSubDialogOpen(false);
                resetSubForm();
              }
            }}
          >
            <div className="grid gap-1.5">
              <Label>Consumer Application</Label>
              <Select
                value={effectiveSubAppId || undefined}
                onValueChange={setSubAppId}
                disabled={apps.length === 0}
              >
                <SelectTrigger>
                  <SelectValue placeholder="No applications registered" />
                </SelectTrigger>
                <SelectContent>
                  {apps.map((a) => (
                    <SelectItem key={a.id} value={a.id}>
                      {a.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="grid gap-1.5">
              <Label>Plan</Label>
              <Select
                value={effectiveSubPlanId || undefined}
                onValueChange={setSubPlanId}
                disabled={plans.length === 0}
              >
                <SelectTrigger>
                  <SelectValue placeholder="No plans configured" />
                </SelectTrigger>
                <SelectContent>
                  {plans.map((p) => (
                    <SelectItem key={p.id} value={p.id}>
                      {p.name} ({p.rateLimitRpm} rpm / {p.monthlyQuota.toLocaleString()}/mo)
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            {(apps.length === 0 || plans.length === 0) && (
              <p className="text-[11px] text-muted-foreground">
                Register at least one consumer application and one tiered plan before activating a
                subscription.
              </p>
            )}

            <DialogFooter className="pt-2">
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() => setSubDialogOpen(false)}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={busy || !effectiveSubAppId || !effectiveSubPlanId}
              >
                <Plus className="size-3.5" aria-hidden="true" />
                <span>Activate Subscription</span>
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
