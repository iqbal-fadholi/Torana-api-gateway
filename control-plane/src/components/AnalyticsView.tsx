"use client";

import { RefreshCw, X } from "lucide-react";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Line,
  LineChart,
  XAxis,
  YAxis,
} from "recharts";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from "@/components/ui/chart";
import { MethodBadge } from "@/components/ui/method-badge";
import { Progress } from "@/components/ui/progress";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type { AnalyticsSummaryState, ApiRecord, ApplicationRecord } from "./types";

interface AnalyticsViewProps {
  analytics: AnalyticsSummaryState | null;
  apis?: ApiRecord[];
  apps?: ApplicationRecord[];
  filters?: { apiId: string; consumerId: string };
  onFilterChange?: (filters: { apiId: string; consumerId: string }) => Promise<void>;
  busy: boolean;
  onRefresh: () => Promise<void>;
}

const ALL_FILTER = "__all__";

const throughputChartConfig = {
  requestCount: {
    label: "Requests",
    color: "var(--chart-1)",
  },
} satisfies ChartConfig;

const errorRateChartConfig = {
  errorRatePct: {
    label: "Error Rate",
    color: "var(--chart-2)",
  },
} satisfies ChartConfig;

const latencyChartConfig = {
  p95LatencyMs: {
    label: "p95 Latency",
    color: "var(--chart-3)",
  },
} satisfies ChartConfig;

export default function AnalyticsView({
  analytics,
  apis = [],
  apps = [],
  filters = { apiId: "", consumerId: "" },
  onFilterChange,
  busy,
  onRefresh,
}: AnalyticsViewProps) {
  const topApis = analytics?.topApis ?? [];
  const maxRequests = Math.max(1, ...topApis.map((a) => a.requestCount));
  const quotas = analytics?.consumerQuotas ?? [];
  const recentTraces = analytics?.recentTraces ?? [];
  const timeSeries = analytics?.timeSeries ?? [];

  const apiOptions = new Map<string, string>();
  for (const api of apis) {
    apiOptions.set(api.id, `${api.name} (${api.basePath})`);
  }
  for (const top of topApis) {
    if (!apiOptions.has(top.apiId)) {
      apiOptions.set(top.apiId, top.apiName || top.apiId);
    }
  }

  const consumerOptions = new Map<string, string>();
  for (const app of apps) {
    consumerOptions.set(app.id, `${app.name} (${app.id})`);
  }
  for (const cId of analytics?.availableConsumers ?? []) {
    if (!consumerOptions.has(cId)) {
      consumerOptions.set(cId, cId);
    }
  }

  const maxThroughput = Math.max(1, ...timeSeries.map((b) => b.requestCount));
  const maxErrPct = Math.max(1, ...timeSeries.map((b) => b.errorRatePct));
  const maxP95 = Math.max(1, ...timeSeries.map((b) => b.p95LatencyMs));

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-6 p-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex flex-col gap-1">
          <h1 className="text-xl font-semibold tracking-tight text-foreground">
            Observability &amp; Usage Analytics
          </h1>
          <p className="text-xs text-muted-foreground">
            Monitor request throughput, error rates (4xx/5xx), latency percentiles, and consumer
            quotas.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Select
            value={filters.apiId || ALL_FILTER}
            disabled={busy}
            onValueChange={(val) =>
              void onFilterChange?.({
                ...filters,
                apiId: val === ALL_FILTER ? "" : val,
              })
            }
          >
            <SelectTrigger aria-label="Filter by API" size="sm" className="w-[180px]">
              <SelectValue placeholder="All APIs" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL_FILTER}>All APIs</SelectItem>
              {Array.from(apiOptions.entries()).map(([id, label]) => (
                <SelectItem key={id} value={id}>
                  {label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>

          <Select
            value={filters.consumerId || ALL_FILTER}
            disabled={busy}
            onValueChange={(val) =>
              void onFilterChange?.({
                ...filters,
                consumerId: val === ALL_FILTER ? "" : val,
              })
            }
          >
            <SelectTrigger aria-label="Filter by Consumer" size="sm" className="w-[180px]">
              <SelectValue placeholder="All Consumers" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL_FILTER}>All Consumers</SelectItem>
              {Array.from(consumerOptions.entries()).map(([id, label]) => (
                <SelectItem key={id} value={id}>
                  {label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>

          {(filters.apiId || filters.consumerId) && onFilterChange && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => void onFilterChange({ apiId: "", consumerId: "" })}
            >
              <X className="size-3.5" aria-hidden="true" />
              <span>Clear Filters</span>
            </Button>
          )}

          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() => void onRefresh()}
          >
            <RefreshCw className="size-3.5" aria-hidden="true" />
            <span>Refresh Metrics</span>
          </Button>
        </div>
      </div>

      {/* KPI Cards */}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
        <Card className="gap-2 py-4">
          <CardHeader className="px-5">
            <CardDescription className="font-medium">Total Gateway Requests</CardDescription>
            {analytics === null ? (
              <Skeleton className="h-8 w-24" />
            ) : (
              <CardTitle className="text-2xl tabular-nums">
                {analytics.totalRequests.toLocaleString()}
              </CardTitle>
            )}
          </CardHeader>
          <CardContent className="px-5 text-xs text-muted-foreground">
            Telemetry collected from Pingora Data Plane
          </CardContent>
        </Card>

        <Card className="gap-2 py-4">
          <CardHeader className="px-5">
            <CardDescription className="font-medium">Error Rates (4xx / 5xx)</CardDescription>
            {analytics === null ? (
              <Skeleton className="h-8 w-28" />
            ) : (
              <CardTitle className="text-2xl tabular-nums">
                {analytics.errorRate4xxPct}%{" "}
                <span className="font-normal text-muted-foreground">/</span>{" "}
                {analytics.errorRate5xxPct}%
              </CardTitle>
            )}
          </CardHeader>
          <CardContent className="px-5 text-xs text-muted-foreground">
            {analytics?.count4xx ?? 0} client 4xx · {analytics?.count5xx ?? 0} upstream 5xx
          </CardContent>
        </Card>

        <Card className="gap-2 py-4">
          <CardHeader className="px-5">
            <CardDescription className="font-medium">Latency Percentiles</CardDescription>
            {analytics === null ? (
              <Skeleton className="h-7 w-40" />
            ) : (
              <CardTitle className="text-xl tabular-nums">
                p50 {analytics.latencyPercentiles.p50Ms}ms · p95{" "}
                {analytics.latencyPercentiles.p95Ms}ms
              </CardTitle>
            )}
          </CardHeader>
          <CardContent className="px-5 text-xs text-muted-foreground">
            p99: {analytics?.latencyPercentiles.p99Ms ?? 0}ms · avg:{" "}
            {analytics?.latencyPercentiles.avgMs ?? 0}ms
          </CardContent>
        </Card>
      </div>

      {/* Time-Series Recharts Charts */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <Card className="gap-3 py-4">
          <CardHeader className="px-4">
            <CardTitle className="text-sm">Throughput Time-Series (req/bucket)</CardTitle>
            <CardDescription>Peak: {maxThroughput} reqs</CardDescription>
          </CardHeader>
          <CardContent className="px-4">
            {timeSeries.length === 0 ? (
              <div className="rounded-lg border border-dashed py-10 text-center text-xs text-muted-foreground">
                No time-series traffic buckets yet.
              </div>
            ) : (
              <div className="flex flex-col gap-2">
                <ChartContainer
                  config={throughputChartConfig}
                  role="img"
                  aria-label="Throughput time-series chart"
                  className="h-[150px] w-full aspect-auto"
                >
                  <BarChart data={timeSeries} margin={{ top: 6, right: 6, left: -24, bottom: 0 }}>
                    <CartesianGrid vertical={false} strokeDasharray="3 3" />
                    <XAxis
                      dataKey="label"
                      tickLine={false}
                      axisLine={false}
                      tickMargin={6}
                      fontSize={10}
                    />
                    <YAxis tickLine={false} axisLine={false} fontSize={10} allowDecimals={false} />
                    <ChartTooltip content={<ChartTooltipContent unit=" reqs" />} />
                    <Bar
                      dataKey="requestCount"
                      fill="var(--color-requestCount)"
                      radius={[4, 4, 0, 0]}
                      maxBarSize={42}
                    />
                  </BarChart>
                </ChartContainer>
                <div className="flex justify-between text-[11px] text-muted-foreground">
                  <span>{timeSeries[0]?.label}</span>
                  <span>{timeSeries[timeSeries.length - 1]?.label}</span>
                </div>
              </div>
            )}
          </CardContent>
        </Card>

        <Card className="gap-3 py-4">
          <CardHeader className="px-4">
            <CardTitle className="text-sm">Error Rate Time-Series (%)</CardTitle>
            <CardDescription>Peak: {maxErrPct}%</CardDescription>
          </CardHeader>
          <CardContent className="px-4">
            {timeSeries.length === 0 ? (
              <div className="rounded-lg border border-dashed py-10 text-center text-xs text-muted-foreground">
                No time-series error buckets yet.
              </div>
            ) : (
              <div className="flex flex-col gap-2">
                <ChartContainer
                  config={errorRateChartConfig}
                  role="img"
                  aria-label="Error rate time-series chart"
                  className="h-[150px] w-full aspect-auto"
                >
                  <AreaChart data={timeSeries} margin={{ top: 6, right: 6, left: -24, bottom: 0 }}>
                    <CartesianGrid vertical={false} strokeDasharray="3 3" />
                    <XAxis
                      dataKey="label"
                      tickLine={false}
                      axisLine={false}
                      tickMargin={6}
                      fontSize={10}
                    />
                    <YAxis tickLine={false} axisLine={false} fontSize={10} />
                    <ChartTooltip content={<ChartTooltipContent unit="%" />} />
                    <Area
                      type="monotone"
                      dataKey="errorRatePct"
                      stroke="var(--color-errorRatePct)"
                      fill="var(--color-errorRatePct)"
                      fillOpacity={0.14}
                      strokeWidth={2}
                    />
                  </AreaChart>
                </ChartContainer>
                <div className="flex justify-between text-[11px] text-muted-foreground">
                  <span>{timeSeries[0]?.label}</span>
                  <span>{timeSeries[timeSeries.length - 1]?.label}</span>
                </div>
              </div>
            )}
          </CardContent>
        </Card>

        <Card className="gap-3 py-4">
          <CardHeader className="px-4">
            <CardTitle className="text-sm">p95 Latency Time-Series (ms)</CardTitle>
            <CardDescription>Peak p95: {maxP95}ms</CardDescription>
          </CardHeader>
          <CardContent className="px-4">
            {timeSeries.length === 0 ? (
              <div className="rounded-lg border border-dashed py-10 text-center text-xs text-muted-foreground">
                No time-series latency buckets yet.
              </div>
            ) : (
              <div className="flex flex-col gap-2">
                <ChartContainer
                  config={latencyChartConfig}
                  role="img"
                  aria-label="p95 latency time-series chart"
                  className="h-[150px] w-full aspect-auto"
                >
                  <LineChart data={timeSeries} margin={{ top: 6, right: 6, left: -20, bottom: 0 }}>
                    <CartesianGrid vertical={false} strokeDasharray="3 3" />
                    <XAxis
                      dataKey="label"
                      tickLine={false}
                      axisLine={false}
                      tickMargin={6}
                      fontSize={10}
                    />
                    <YAxis tickLine={false} axisLine={false} fontSize={10} />
                    <ChartTooltip content={<ChartTooltipContent unit="ms" />} />
                    <Line
                      type="monotone"
                      dataKey="p95LatencyMs"
                      stroke="var(--color-p95LatencyMs)"
                      strokeWidth={2}
                      dot={{ r: 3 }}
                      activeDot={{ r: 5 }}
                    />
                  </LineChart>
                </ChartContainer>
                <div className="flex justify-between text-[11px] text-muted-foreground">
                  <span>{timeSeries[0]?.label}</span>
                  <span>{timeSeries[timeSeries.length - 1]?.label}</span>
                </div>
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Top APIs & Quotas */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="text-sm">Top APIs by Request Volume</CardTitle>
          </CardHeader>
          <CardContent>
            {topApis.length === 0 ? (
              <div className="rounded-lg border border-dashed py-10 text-center text-xs text-muted-foreground">
                No gateway traffic recorded yet.
              </div>
            ) : (
              <div className="rounded-md border">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>API</TableHead>
                      <TableHead>Volume</TableHead>
                      <TableHead>Error %</TableHead>
                      <TableHead>Avg Latency</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {topApis.map((item) => {
                      const pct = Math.round((item.requestCount / maxRequests) * 100);
                      return (
                        <TableRow key={item.apiId}>
                          <TableCell>
                            <div className="font-semibold text-foreground">{item.apiName}</div>
                            <div className="font-mono text-[11px] text-muted-foreground">
                              {item.apiId}
                            </div>
                          </TableCell>
                          <TableCell className="min-w-[140px]">
                            <div className="mb-1 flex justify-between text-xs">
                              <span className="font-mono">{item.requestCount}</span>
                              <span className="text-muted-foreground">{pct}%</span>
                            </div>
                            <Progress value={pct} className="h-1.5" />
                          </TableCell>
                          <TableCell>
                            <Badge variant={item.errorRatePct > 5 ? "destructive" : "success"}>
                              {item.errorRatePct}%
                            </Badge>
                          </TableCell>
                          <TableCell className="font-mono">{item.avgLatencyMs}ms</TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </div>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-sm">Consumer Quota Consumption</CardTitle>
          </CardHeader>
          <CardContent>
            {quotas.length === 0 ? (
              <div className="rounded-lg border border-dashed py-10 text-center text-xs text-muted-foreground">
                No consumer quota usage recorded yet.
              </div>
            ) : (
              <div className="rounded-md border">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Consumer</TableHead>
                      <TableHead>Used / Monthly Quota</TableHead>
                      <TableHead>Utilization</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {quotas.map((q) => {
                      const util = Math.min(100, q.utilizationPct ?? 0);
                      return (
                        <TableRow key={q.applicationId}>
                          <TableCell className="font-semibold text-foreground">
                            {q.applicationName}
                          </TableCell>
                          <TableCell className="font-mono">
                            {q.usedMonthlyQuota.toLocaleString()} /{" "}
                            {q.planMonthlyQuota !== null
                              ? q.planMonthlyQuota.toLocaleString()
                              : "∞"}
                          </TableCell>
                          <TableCell className="min-w-[130px]">
                            {q.utilizationPct !== null ? (
                              <div className="flex flex-col gap-1">
                                <div className="text-xs font-medium">{q.utilizationPct}%</div>
                                <Progress
                                  value={util}
                                  className="h-1.5"
                                  indicatorClassName={
                                    util >= 90
                                      ? "bg-red-600"
                                      : util >= 75
                                        ? "bg-amber-500"
                                        : "bg-primary"
                                  }
                                />
                              </div>
                            ) : (
                              <span className="text-muted-foreground">Unlimited</span>
                            )}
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

      {/* Live Request Trace Viewer */}
      <Card>
        <CardHeader>
          <CardTitle className="text-sm">Live Request Trace Viewer</CardTitle>
          <CardDescription>Recent gateway invocations streamed from Redis telemetry.</CardDescription>
        </CardHeader>
        <CardContent>
          {recentTraces.length === 0 ? (
            <div className="rounded-lg border border-dashed py-10 text-center text-xs text-muted-foreground">
              No live traces recorded yet. Send traffic via the Try It Playground.
            </div>
          ) : (
            <div className="rounded-md border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Time</TableHead>
                    <TableHead>Method &amp; Path</TableHead>
                    <TableHead>Consumer</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Latency</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {recentTraces.slice(0, 25).map((tr, idx) => (
                    <TableRow key={`${tr.timestamp_ms}-${idx}`}>
                      <TableCell className="font-mono text-muted-foreground">
                        {new Date(tr.timestamp_ms).toLocaleTimeString()}
                      </TableCell>
                      <TableCell className="font-mono">
                        <div className="inline-flex items-center gap-2">
                          <MethodBadge method={tr.method} />
                          <span>{tr.path}</span>
                        </div>
                      </TableCell>
                      <TableCell className="font-mono">{tr.consumer_id}</TableCell>
                      <TableCell>
                        <Badge variant={tr.status < 400 ? "success" : "destructive"}>
                          {tr.status}
                        </Badge>
                      </TableCell>
                      <TableCell className="font-mono">{tr.latency_ms}ms</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
