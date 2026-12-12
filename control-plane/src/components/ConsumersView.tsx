"use client";

import { useEffect, useState } from "react";
import { RotateCw } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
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
  onCreateApp: (input: { name: string; apiKey?: string }) => Promise<void>;
  onRotateAppKey?: (input: { appId: string; gracePeriodHours: number }) => Promise<void>;
  onRevokeAppKey?: (input: { appId: string; revokeKeyId: string }) => Promise<void>;
  onCreatePackage: (input: { name: string; apiIds: string[] }) => Promise<void>;
  onCreatePlan: (input: {
    packageId: string;
    name: string;
    rateLimitRpm: number;
    monthlyQuota: number;
  }) => Promise<void>;
  onCreateSubscription: (input: { applicationId: string; planId: string }) => Promise<void>;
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
  onRotateAppKey,
  onRevokeAppKey,
  onCreatePackage,
  onCreatePlan,
  onCreateSubscription,
}: ConsumersViewProps) {
  const [subTab, setSubTab] = useState<"apps" | "monetization" | "subscriptions">(initialSubTab);

  useEffect(() => {
    setSubTab(initialSubTab);
  }, [initialSubTab, subTabToken]);
  const [appName, setAppName] = useState("");
  const [appApiKey, setAppApiKey] = useState("");
  const [graceHours, setGraceHours] = useState<number>(24);

  const [pkgName, setPkgName] = useState("");
  const [pkgApiIds, setPkgApiIds] = useState<string[]>([]);
  const [planPkgId, setPlanPkgId] = useState(packages[0]?.id ?? "");
  const [planName, setPlanName] = useState("");
  const [planRpm, setPlanRpm] = useState(60);
  const [planQuota, setPlanQuota] = useState(10000);

  const [subAppId, setSubAppId] = useState(apps[0]?.id ?? "");
  const [subPlanId, setSubPlanId] = useState(plans[0]?.id ?? "");

  const effectivePkgId = planPkgId || packages[0]?.id || "";
  const effectiveSubAppId = subAppId || apps[0]?.id || "";
  const effectiveSubPlanId = subPlanId || plans[0]?.id || "";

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

        <TabsContent value="apps" className="mt-0">
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
            <Card>
              <CardHeader>
                <CardTitle className="text-sm">Register Consumer Application</CardTitle>
                <CardDescription>
                  Issue SHA-256 hashed API keys verified in constant time by Rust Data Plane.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <form
                  className="flex flex-col gap-4"
                  onSubmit={async (e) => {
                    e.preventDefault();
                    await onCreateApp({
                      name: appName,
                      apiKey: appApiKey.trim().length >= 8 ? appApiKey.trim() : undefined,
                    });
                    setAppName("");
                    setAppApiKey("");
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
                    <Label htmlFor="app-key">
                      API Key (optional, leave empty to auto-generate)
                    </Label>
                    <Input
                      id="app-key"
                      className="font-mono"
                      placeholder="min 8 chars..."
                      value={appApiKey}
                      onChange={(e) => setAppApiKey(e.target.value)}
                    />
                  </div>
                  <Button type="submit" disabled={busy} className="w-fit">
                    Create Consumer App
                  </Button>
                </form>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="text-sm">Consumer Applications</CardTitle>
                <CardDescription>
                  Rotate keys with zero-downtime grace periods or revoke secondary keys.
                </CardDescription>
              </CardHeader>
              <CardContent>
                {apps.length === 0 ? (
                  <div className="rounded-lg border border-dashed py-10 text-center text-xs text-muted-foreground">
                    No consumer applications registered yet.
                  </div>
                ) : (
                  <div className="rounded-md border">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>Application</TableHead>
                          <TableHead>Status</TableHead>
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
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {apps.map((app) => {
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
                          return (
                            <TableRow key={app.id}>
                              <TableCell>
                                <div className="font-semibold text-foreground">{app.name}</div>
                                <div className="font-mono text-[11px] text-muted-foreground">
                                  {app.id}
                                </div>
                              </TableCell>
                              <TableCell>
                                <Badge variant="success">{app.status}</Badge>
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
                                        value={String(graceHours)}
                                        onValueChange={(v) => setGraceHours(Number(v))}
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
                                            gracePeriodHours: graceHours,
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
                            </TableRow>
                          );
                        })}
                      </TableBody>
                    </Table>
                  </div>
                )}
              </CardContent>
            </Card>
          </div>
        </TabsContent>

        <TabsContent value="monetization" className="mt-0">
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
            <Card>
              <CardHeader>
                <CardTitle className="text-sm">Packages &amp; Tiered Plans</CardTitle>
                <CardDescription>
                  Group APIs into packages and attach RPM rate limits and monthly quotas.
                </CardDescription>
              </CardHeader>
              <CardContent className="flex flex-col gap-6">
                <form
                  className="flex flex-col gap-3"
                  onSubmit={async (e) => {
                    e.preventDefault();
                    await onCreatePackage({
                      name: pkgName,
                      apiIds: pkgApiIds.length > 0 ? pkgApiIds : apis[0] ? [apis[0].id] : [],
                    });
                    setPkgName("");
                  }}
                >
                  <div className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                    Create Package
                  </div>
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
                      <div className="flex flex-wrap gap-3">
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
                            <Label
                              htmlFor={`pkg-api-${api.id}`}
                              className="cursor-pointer font-normal"
                            >
                              {api.name}
                            </Label>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                  <Button type="submit" variant="outline" size="sm" disabled={busy} className="w-fit">
                    Create Package
                  </Button>
                </form>

                <Separator />

                <form
                  className="flex flex-col gap-3"
                  onSubmit={async (e) => {
                    e.preventDefault();
                    await onCreatePlan({
                      packageId: effectivePkgId,
                      name: planName,
                      rateLimitRpm: planRpm,
                      monthlyQuota: planQuota,
                    });
                    setPlanName("");
                  }}
                >
                  <div className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                    Create Tiered Plan
                  </div>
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
                        value={planRpm}
                        onChange={(e) => setPlanRpm(Number(e.target.value))}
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
                        value={planQuota}
                        onChange={(e) => setPlanQuota(Number(e.target.value))}
                      />
                    </div>
                  </div>
                  <Button
                    type="submit"
                    size="sm"
                    disabled={busy || !effectivePkgId}
                    className="w-fit"
                  >
                    Create Plan
                  </Button>
                </form>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="text-sm">Active Packages &amp; Plans</CardTitle>
                <CardDescription>
                  Plans compiled into ConfigSnapshot are enforced atomically in Redis.
                </CardDescription>
              </CardHeader>
              <CardContent>
                {plans.length === 0 ? (
                  <div className="rounded-lg border border-dashed py-10 text-center text-xs text-muted-foreground">
                    No plans configured yet.
                  </div>
                ) : (
                  <div className="rounded-md border">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>Plan</TableHead>
                          <TableHead>Package</TableHead>
                          <TableHead>RPM</TableHead>
                          <TableHead>Monthly Quota</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {plans.map((p) => {
                          const pkg = packages.find((item) => item.id === p.packageId);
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
                            </TableRow>
                          );
                        })}
                      </TableBody>
                    </Table>
                  </div>
                )}
              </CardContent>
            </Card>
          </div>
        </TabsContent>

        <TabsContent value="subscriptions" className="mt-0">
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
            <Card>
              <CardHeader>
                <CardTitle className="text-sm">Activate Subscription</CardTitle>
                <CardDescription>
                  Bind a registered application to a monetization plan.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <form
                  className="flex flex-col gap-4"
                  onSubmit={async (e) => {
                    e.preventDefault();
                    await onCreateSubscription({
                      applicationId: effectiveSubAppId,
                      planId: effectiveSubPlanId,
                    });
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
                            {p.name} ({p.rateLimitRpm} rpm / {p.monthlyQuota}/mo)
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <Button
                    type="submit"
                    disabled={busy || !effectiveSubAppId || !effectiveSubPlanId}
                    className="w-fit"
                  >
                    Activate Subscription
                  </Button>
                </form>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="text-sm">Subscriptions</CardTitle>
                <CardDescription>
                  Active consumer-to-plan entitlements synced on publish.
                </CardDescription>
              </CardHeader>
              <CardContent>
                {subscriptions.length === 0 ? (
                  <div className="rounded-lg border border-dashed py-10 text-center text-xs text-muted-foreground">
                    No active subscriptions yet.
                  </div>
                ) : (
                  <div className="rounded-md border">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>Application</TableHead>
                          <TableHead>Plan</TableHead>
                          <TableHead>Status</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {subscriptions.map((s) => {
                          const app = apps.find((a) => a.id === s.applicationId);
                          const plan = plans.find((p) => p.id === s.planId);
                          return (
                            <TableRow key={s.id}>
                              <TableCell className="font-medium text-foreground">
                                {app?.name ?? s.applicationId}
                              </TableCell>
                              <TableCell>{plan?.name ?? s.planId}</TableCell>
                              <TableCell>
                                <Badge variant="success">{s.status}</Badge>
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
          </div>
        </TabsContent>
      </Tabs>
    </div>
  );
}
