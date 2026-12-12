"use client";

import { useEffect, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Edit3,
  KeyRound,
  Layers,
  Route,
  Shield,
} from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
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
import { ScrollArea } from "@/components/ui/scroll-area";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import type {
  ChangeStatus,
  FieldChange,
  PublishReviewSummary,
} from "@/lib/publish-review";
import type { EnvName, PreviewResult } from "./types";

type ReviewTab = "changes" | "all" | "json";

interface PublishReviewModalProps {
  open: boolean;
  env: EnvName;
  draftVersion: number;
  preview: PreviewResult | null;
  review: PublishReviewSummary;
  busy: boolean;
  onClose: () => void;
  onConfirmPublish: (opts: { releaseNote?: string }) => Promise<void>;
  onEditGlobalSecurity: () => void;
  onEditRoute: (routeId: string) => void;
  onEditConsumers: () => void;
  onGoToPolicies: () => void;
  onGoToAliases: () => void;
}

function StatusBadge({ status }: { status: ChangeStatus }) {
  const map: Record<
    ChangeStatus,
    { label: string; variant: "success" | "warning" | "destructive" | "secondary" }
  > = {
    ADDED: { label: "Added", variant: "success" },
    MODIFIED: { label: "Modified", variant: "warning" },
    REMOVED: { label: "Removed", variant: "destructive" },
    UNCHANGED: { label: "Unchanged", variant: "secondary" },
  };
  const cfg = map[status];
  return (
    <Badge variant={cfg.variant} className="text-[10px]">
      {cfg.label}
    </Badge>
  );
}

function FieldDiffTable({ fields }: { fields: FieldChange[] }) {
  if (fields.length === 0) {
    return (
      <div className="py-2 text-xs text-muted-foreground">
        Tidak ada perbedaan field terhadap snapshot ter-publish sebelumnya.
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-2">
      {fields.map((field, idx) => (
        <div
          key={`${field.section}-${field.label}-${idx}`}
          className="flex flex-col gap-1.5 rounded-md border bg-background p-2.5 text-xs"
        >
          <div className="flex items-center gap-2">
            <Badge variant="secondary" className="text-[10px]">
              {field.section}
            </Badge>
            <code className="font-mono font-medium text-foreground">{field.label}</code>
          </div>
          <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
            <div className="flex items-baseline gap-2 rounded border border-red-200/80 bg-red-50/70 px-2 py-1 text-[11px] text-red-900">
              <span className="font-semibold uppercase">Before</span>
              <code className="break-all font-mono">{field.before}</code>
            </div>
            <div className="flex items-baseline gap-2 rounded border border-emerald-200/80 bg-emerald-50/70 px-2 py-1 text-[11px] text-emerald-900">
              <span className="font-semibold uppercase">After</span>
              <code className="break-all font-mono">{field.after}</code>
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}

export default function PublishReviewModal({
  open,
  env,
  draftVersion,
  preview,
  review,
  busy,
  onClose,
  onConfirmPublish,
  onEditGlobalSecurity,
  onEditRoute,
  onEditConsumers,
  onGoToPolicies,
  onGoToAliases,
}: PublishReviewModalProps) {
  const [tab, setTab] = useState<ReviewTab>("changes");
  const [expandedKeys, setExpandedKeys] = useState<Record<string, boolean>>({});
  const [releaseNote, setReleaseNote] = useState<string>("");
  const [forceRepublish, setForceRepublish] = useState<boolean>(false);
  const [prodConfirmText, setProdConfirmText] = useState<string>("");

  useEffect(() => {
    if (open) {
      setTab("changes");
      setExpandedKeys({});
      setReleaseNote("");
      setForceRepublish(false);
      setProdConfirmText("");
    }
  }, [open, env, draftVersion]);

  const hasCompilerErrors = Boolean(preview && !preview.valid && preview.errors.length > 0);
  const hasNoChanges =
    !hasCompilerErrors && review.hasBaseline && review.counts.totalChanged === 0;
  const prodGuardPassed = env !== "PROD" || prodConfirmText.trim().toUpperCase() === "PROD";
  const canConfirm =
    !busy && !hasCompilerErrors && (!hasNoChanges || forceRepublish) && prodGuardPassed;

  function toggleExpand(key: string) {
    setExpandedKeys((prev) => ({ ...prev, [key]: !prev[key] }));
  }

  const showAll = tab === "all";
  const showGlobal = showAll || review.globalSecurity.status !== "UNCHANGED";
  const visibleRouteGroups = review.routesByApi
    .map((group) => ({
      ...group,
      items: showAll ? group.items : group.items.filter((i) => i.status !== "UNCHANGED"),
    }))
    .filter((group) => group.items.length > 0);
  const visibleApps = showAll
    ? review.applications
    : review.applications.filter((a) => a.status !== "UNCHANGED");

  const hasVisibleStructuredItems =
    showGlobal || visibleRouteGroups.length > 0 || visibleApps.length > 0;

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) onClose();
      }}
    >
      <DialogContent
        className="sm:max-w-4xl"
        aria-label={`Review Publish v${draftVersion}`}
      >
        <DialogHeader>
          <div className="flex flex-wrap items-center gap-2 pr-6">
            <DialogTitle>Review Publish · v{draftVersion}</DialogTitle>
            <Badge variant={env === "PROD" ? "destructive" : "secondary"}>{env}</Badge>
            <Badge variant="outline">
              {review.hasBaseline
                ? `vs Published v${review.baselineVersion}`
                : "Initial Publish"}
            </Badge>
          </div>
          <DialogDescription>
            Periksa daftar konfigurasi yang akan dikompilasi dan disinkronkan secara atomik ke Data
            Plane.
          </DialogDescription>
        </DialogHeader>

        {/* Summary Counters */}
        {!hasCompilerErrors && (
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="success">+{review.counts.added} Added</Badge>
            <Badge variant="warning">~{review.counts.modified} Modified</Badge>
            <Badge variant="destructive">-{review.counts.removed} Removed</Badge>
            <Badge variant="secondary">{review.counts.unchanged} Unchanged</Badge>
          </div>
        )}

        {/* Compiler Errors */}
        {hasCompilerErrors && preview && (
          <Alert variant="destructive">
            <AlertTriangle className="size-4" aria-hidden="true" />
            <AlertTitle>Kompilasi Snapshot Gagal ({preview.errors.length} error)</AlertTitle>
            <AlertDescription className="mt-1 flex flex-col gap-2">
              <ul className="list-disc space-y-1 pl-4">
                {preview.errors.map((err, idx) => (
                  <li key={idx}>{err}</li>
                ))}
              </ul>
              <div className="flex flex-wrap gap-2 pt-1">
                <Button type="button" size="xs" variant="outline" onClick={onGoToPolicies}>
                  Buka Policy Designer
                </Button>
                <Button type="button" size="xs" variant="outline" onClick={onGoToAliases}>
                  Periksa Aliases ({env})
                </Button>
              </div>
            </AlertDescription>
          </Alert>
        )}

        {/* Zero Changes Notice */}
        {hasNoChanges && (
          <Alert variant="default" className="bg-muted/40">
            <CheckCircle2 className="size-4 text-emerald-600" aria-hidden="true" />
            <AlertDescription className="flex flex-col gap-2 text-foreground">
              <span>
                Tidak ada perubahan konfigurasi dibanding snapshot{" "}
                <strong>v{review.baselineVersion}</strong>.
              </span>
              <div className="flex items-center gap-2">
                <Checkbox
                  id="force-republish-checkbox"
                  checked={forceRepublish}
                  onCheckedChange={(checked) => setForceRepublish(checked === true)}
                />
                <Label
                  htmlFor="force-republish-checkbox"
                  className="cursor-pointer font-normal text-muted-foreground"
                >
                  Re-publish paksa (re-sync ke Redis / Data Plane)
                </Label>
              </div>
            </AlertDescription>
          </Alert>
        )}

        {/* Tabs */}
        {!hasCompilerErrors && (
          <Tabs
            value={tab}
            onValueChange={(v) => setTab(v as ReviewTab)}
            className="flex flex-col gap-3"
          >
            <TabsList aria-label="Publish Review Tabs" className="w-fit">
              <TabsTrigger value="changes">
                Perubahan ({review.counts.totalChanged})
              </TabsTrigger>
              <TabsTrigger value="all">
                Semua Item ({review.counts.totalItems})
              </TabsTrigger>
              <TabsTrigger value="json">
                JSON Diff (+{review.jsonDiff.added} / -{review.jsonDiff.removed})
              </TabsTrigger>
            </TabsList>

            <ScrollArea className="max-h-[360px] rounded-lg border bg-muted/20 p-3">
              <TabsContent value="json" className="mt-0">
                {review.jsonDiff.hasChanges ? (
                  <div className="overflow-x-auto rounded-md border bg-zinc-950 p-3 font-mono text-[11px] leading-5 text-zinc-100">
                    {review.jsonDiff.lines.map((line, i) => (
                      <div
                        key={i}
                        className={cn(
                          "flex gap-2 px-1",
                          line.kind === "add" && "bg-emerald-950/80 text-emerald-300",
                          line.kind === "remove" && "bg-red-950/80 text-red-300"
                        )}
                      >
                        <span className="select-none opacity-70">
                          {line.kind === "add" ? "+" : line.kind === "remove" ? "-" : " "}
                        </span>
                        <span className="whitespace-pre">{line.text}</span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="py-8 text-center text-xs text-muted-foreground">
                    Tidak ada perbedaan JSON antara snapshot ter-publish dan draft saat ini.
                  </div>
                )}
              </TabsContent>

              {(["changes", "all"] as const).map((tabValue) => (
                <TabsContent key={tabValue} value={tabValue} className="mt-0">
                  {!hasVisibleStructuredItems ? (
                    <div className="py-8 text-center text-xs text-muted-foreground">
                      Tidak ada item yang berubah dibanding snapshot v{review.baselineVersion}. Buka
                      tab <strong>Semua Item</strong> untuk melihat seluruh isi snapshot.
                    </div>
                  ) : (
                    <div className="flex flex-col gap-4">
                      {/* 1. Global Security */}
                      {showGlobal && (
                        <div className="flex flex-col gap-2">
                          <div className="flex items-center gap-1.5 text-xs font-semibold text-muted-foreground">
                            <Shield className="size-3.5" aria-hidden="true" />
                            <span>Global Security (Stage 1 · Threat Protection)</span>
                          </div>
                          <Collapsible
                            open={Boolean(expandedKeys["global"])}
                            onOpenChange={() => toggleExpand("global")}
                            className="rounded-lg border bg-background"
                          >
                            <div className="flex items-center justify-between gap-2 px-3 py-2.5">
                              <CollapsibleTrigger asChild>
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="sm"
                                  className="h-auto min-w-0 flex-1 justify-start gap-2 px-1 py-0.5 text-left text-xs font-normal hover:bg-transparent"
                                >
                                  {expandedKeys["global"] ? (
                                    <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
                                  ) : (
                                    <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />
                                  )}
                                  <span className="font-semibold text-foreground">
                                    Global Threat Protection Defaults
                                  </span>
                                  <span className="truncate text-muted-foreground">
                                    {review.globalSecurity.summaryText}
                                  </span>
                                </Button>
                              </CollapsibleTrigger>
                              <div className="flex shrink-0 items-center gap-2">
                                <StatusBadge status={review.globalSecurity.status} />
                                <Tooltip>
                                  <TooltipTrigger asChild>
                                    <Button
                                      type="button"
                                      size="xs"
                                      variant="outline"
                                      onClick={onEditGlobalSecurity}
                                    >
                                      <Edit3 className="size-3" aria-hidden="true" />
                                      <span>Edit</span>
                                    </Button>
                                  </TooltipTrigger>
                                  <TooltipContent>
                                    Edit Global Security di Policy Designer
                                  </TooltipContent>
                                </Tooltip>
                              </div>
                            </div>
                            <CollapsibleContent className="border-t bg-muted/30 p-3">
                              <FieldDiffTable fields={review.globalSecurity.fields} />
                            </CollapsibleContent>
                          </Collapsible>
                        </div>
                      )}

                      {/* 2. Routes & Policies grouped by API */}
                      {visibleRouteGroups.map((group) => (
                        <div key={group.apiId} className="flex flex-col gap-2">
                          <div className="flex items-center gap-1.5 text-xs font-semibold text-muted-foreground">
                            <Layers className="size-3.5" aria-hidden="true" />
                            <span>API · {group.apiName}</span>
                            {group.basePath && (
                              <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] font-normal">
                                {group.basePath}
                              </code>
                            )}
                          </div>
                          <div className="flex flex-col gap-2">
                            {group.items.map((item) => {
                              const rowKey = `route:${item.routeId}`;
                              const isExpanded = Boolean(expandedKeys[rowKey]);
                              return (
                                <Collapsible
                                  key={item.routeId}
                                  open={isExpanded}
                                  onOpenChange={() => toggleExpand(rowKey)}
                                  className="rounded-lg border bg-background"
                                >
                                  <div className="flex items-center justify-between gap-2 px-3 py-2.5">
                                    <CollapsibleTrigger asChild>
                                      <Button
                                        type="button"
                                        variant="ghost"
                                        size="sm"
                                        className="h-auto min-w-0 flex-1 justify-start gap-2 px-1 py-0.5 text-left text-xs font-normal hover:bg-transparent"
                                      >
                                        {isExpanded ? (
                                          <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
                                        ) : (
                                          <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />
                                        )}
                                        <MethodBadge method={item.method} />
                                        <code className="font-mono font-semibold text-foreground">
                                          {item.pathPattern}
                                        </code>
                                        <span className="inline-flex items-center gap-1 truncate text-muted-foreground">
                                          <Route className="size-3 shrink-0" aria-hidden="true" />
                                          <span className="truncate">{item.summaryText}</span>
                                        </span>
                                      </Button>
                                    </CollapsibleTrigger>
                                    <div className="flex shrink-0 items-center gap-2">
                                      <StatusBadge status={item.status} />
                                      {item.status !== "REMOVED" && (
                                        <Tooltip>
                                          <TooltipTrigger asChild>
                                            <Button
                                              type="button"
                                              size="xs"
                                              variant="outline"
                                              onClick={() => onEditRoute(item.routeId)}
                                            >
                                              <Edit3 className="size-3" aria-hidden="true" />
                                              <span>Edit</span>
                                            </Button>
                                          </TooltipTrigger>
                                          <TooltipContent>
                                            Edit Route Policy di Policy Designer
                                          </TooltipContent>
                                        </Tooltip>
                                      )}
                                    </div>
                                  </div>
                                  <CollapsibleContent className="border-t bg-muted/30 p-3">
                                    <FieldDiffTable fields={item.fieldChanges} />
                                  </CollapsibleContent>
                                </Collapsible>
                              );
                            })}
                          </div>
                        </div>
                      ))}

                      {/* 3. Consumer Applications & Quotas */}
                      {visibleApps.length > 0 && (
                        <div className="flex flex-col gap-2">
                          <div className="flex items-center gap-1.5 text-xs font-semibold text-muted-foreground">
                            <KeyRound className="size-3.5" aria-hidden="true" />
                            <span>Consumer Applications &amp; Quotas</span>
                          </div>
                          <div className="flex flex-col gap-2">
                            {visibleApps.map((app) => {
                              const rowKey = `app:${app.appId}`;
                              const isExpanded = Boolean(expandedKeys[rowKey]);
                              return (
                                <Collapsible
                                  key={app.appId}
                                  open={isExpanded}
                                  onOpenChange={() => toggleExpand(rowKey)}
                                  className="rounded-lg border bg-background"
                                >
                                  <div className="flex items-center justify-between gap-2 px-3 py-2.5">
                                    <CollapsibleTrigger asChild>
                                      <Button
                                        type="button"
                                        variant="ghost"
                                        size="sm"
                                        className="h-auto min-w-0 flex-1 justify-start gap-2 px-1 py-0.5 text-left text-xs font-normal hover:bg-transparent"
                                      >
                                        {isExpanded ? (
                                          <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
                                        ) : (
                                          <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />
                                        )}
                                        <span className="font-semibold text-foreground">
                                          {app.appName}
                                        </span>
                                        <span className="truncate text-muted-foreground">
                                          {app.summaryText}
                                        </span>
                                      </Button>
                                    </CollapsibleTrigger>
                                    <div className="flex shrink-0 items-center gap-2">
                                      <StatusBadge status={app.status} />
                                      {app.status !== "REMOVED" && (
                                        <Tooltip>
                                          <TooltipTrigger asChild>
                                            <Button
                                              type="button"
                                              size="xs"
                                              variant="outline"
                                              onClick={onEditConsumers}
                                            >
                                              <Edit3 className="size-3" aria-hidden="true" />
                                              <span>Edit</span>
                                            </Button>
                                          </TooltipTrigger>
                                          <TooltipContent>
                                            Kelola Consumer Applications &amp; Subscriptions
                                          </TooltipContent>
                                        </Tooltip>
                                      )}
                                    </div>
                                  </div>
                                  <CollapsibleContent className="border-t bg-muted/30 p-3">
                                    <FieldDiffTable fields={app.fieldChanges} />
                                  </CollapsibleContent>
                                </Collapsible>
                              );
                            })}
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </TabsContent>
              ))}
            </ScrollArea>
          </Tabs>
        )}

        {/* Release Note + Strict PROD Safeguard */}
        {!hasCompilerErrors && (
          <div className="flex flex-col gap-3">
            <div className="grid gap-1.5">
              <Label htmlFor="gw-release-note-input">Catatan Rilis (opsional)</Label>
              <Input
                id="gw-release-note-input"
                type="text"
                maxLength={500}
                placeholder="Mis. Tambah rate limit 120 RPM untuk /v1/orders"
                value={releaseNote}
                onChange={(e) => setReleaseNote(e.target.value)}
              />
            </div>

            {env === "PROD" && (
              <Alert variant="destructive">
                <AlertTriangle className="size-4" aria-hidden="true" />
                <AlertDescription className="flex flex-col gap-2">
                  <span>
                    Anda akan mem-publish ke environment <strong>PROD</strong>. Ketik{" "}
                    <code className="rounded bg-red-100 px-1 py-0.5 font-mono">PROD</code> untuk
                    mengaktifkan tombol Publish.
                  </span>
                  <Input
                    type="text"
                    aria-label="Ketik PROD untuk konfirmasi"
                    className="bg-background font-mono"
                    placeholder="Ketik PROD"
                    value={prodConfirmText}
                    onChange={(e) => setProdConfirmText(e.target.value)}
                  />
                </AlertDescription>
              </Alert>
            )}
          </div>
        )}

        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
            Batal
          </Button>
          <Button
            type="button"
            disabled={!canConfirm}
            onClick={() =>
              void onConfirmPublish({
                releaseNote: releaseNote.trim() || undefined,
              })
            }
          >
            {busy ? "Publishing..." : `Confirm & Publish v${draftVersion}`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
