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
  RotateCcw,
  Route,
  Shield,
  Trash2,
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
import { ScrollArea } from "@/components/ui/scroll-area";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import type { DiscardDraftTarget } from "@/compiler/types";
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
  onDiscardChanges: () => Promise<void>;
  onDiscardItem: (target: DiscardDraftTarget, itemLabel: string) => Promise<void>;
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
        No field differences compared to the previously published snapshot.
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

function ItemDiscardAction({
  status,
  itemLabel,
  baselineVersion,
  busy,
  onConfirm,
}: {
  status: ChangeStatus;
  itemLabel: string;
  baselineVersion: number | null;
  busy: boolean;
  onConfirm: () => Promise<void>;
}) {
  if (status === "UNCHANGED") return null;

  const isAdded = status === "ADDED";
  const isRemoved = status === "REMOVED";
  const actionLabel = isAdded ? "Discard" : isRemoved ? "Restore" : "Revert";
  const title = isAdded
    ? `Discard unpublished ${itemLabel}?`
    : isRemoved
      ? `Restore removed ${itemLabel}?`
      : `Revert unpublished changes to ${itemLabel}?`;
  const description = isAdded
    ? `This removes the unpublished draft ${itemLabel} before publishing. Previously published snapshots will not be affected.`
    : isRemoved
      ? `This cancels the pending deletion and restores ${itemLabel} from published snapshot v${baselineVersion ?? "?"}. Previously published snapshots will not be affected.`
      : `This discards your pending draft changes and restores ${itemLabel} to published snapshot v${baselineVersion ?? "?"}. Previously published snapshots will not be affected.`;

  return (
    <ConfirmAlertDialog
      trigger={
        <Button
          type="button"
          size="xs"
          variant="outline"
          disabled={busy}
          aria-label={`${actionLabel} ${itemLabel}`}
          title={
            isAdded
              ? `Discard unpublished ${itemLabel}`
              : isRemoved
                ? `Restore ${itemLabel} from snapshot v${baselineVersion ?? "?"}`
                : `Revert ${itemLabel} to snapshot v${baselineVersion ?? "?"}`
          }
          className={cn(
            !isRemoved &&
              "border-destructive/40 text-destructive hover:bg-destructive/10 hover:text-destructive"
          )}
        >
          {isAdded ? (
            <Trash2 className="size-3" aria-hidden="true" />
          ) : (
            <RotateCcw className="size-3" aria-hidden="true" />
          )}
          <span>{actionLabel}</span>
        </Button>
      }
      title={title}
      description={description}
      confirmLabel={actionLabel}
      cancelLabel="Cancel"
      destructive={!isRemoved}
      disabled={busy}
      onConfirm={onConfirm}
    />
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
  onDiscardChanges,
  onDiscardItem,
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
  const canDiscard =
    !busy && review.hasBaseline && (review.counts.totalChanged > 0 || hasCompilerErrors);
  const discardDisabledReason = !review.hasBaseline
    ? "Publish an initial snapshot first to enable discarding changes"
    : "No unpublished changes to discard";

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
            Review the configuration changes that will be compiled and synced atomically to the Data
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
            <AlertTitle>
              Snapshot Compilation Failed ({preview.errors.length}{" "}
              {preview.errors.length === 1 ? "error" : "errors"})
            </AlertTitle>
            <AlertDescription className="mt-1 flex flex-col gap-2">
              <ul className="list-disc space-y-1 pl-4">
                {preview.errors.map((err, idx) => (
                  <li key={idx}>{err}</li>
                ))}
              </ul>
              <div className="flex flex-wrap gap-2 pt-1">
                <Button type="button" size="xs" variant="outline" onClick={onGoToPolicies}>
                  Open Policy Designer
                </Button>
                <Button type="button" size="xs" variant="outline" onClick={onGoToAliases}>
                  Check Aliases ({env})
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
                No configuration changes compared to snapshot{" "}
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
                  Force re-publish (re-sync to Redis / Data Plane)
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
                Changes ({review.counts.totalChanged})
              </TabsTrigger>
              <TabsTrigger value="all">
                All Items ({review.counts.totalItems})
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
                    No JSON differences between the published snapshot and the current draft.
                  </div>
                )}
              </TabsContent>

              {(["changes", "all"] as const).map((tabValue) => (
                <TabsContent key={tabValue} value={tabValue} className="mt-0">
                  {!hasVisibleStructuredItems ? (
                    <div className="py-8 text-center text-xs text-muted-foreground">
                      No items changed compared to snapshot v{review.baselineVersion}. Open the{" "}
                      <strong>All Items</strong> tab to inspect the full snapshot.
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
                                    Edit Global Security in Policy Designer
                                  </TooltipContent>
                                </Tooltip>
                                {review.hasBaseline && (
                                  <ItemDiscardAction
                                    status={review.globalSecurity.status}
                                    itemLabel="Global Threat Protection"
                                    baselineVersion={review.baselineVersion}
                                    busy={busy}
                                    onConfirm={() =>
                                      onDiscardItem(
                                        { kind: "GLOBAL_SECURITY" },
                                        "Global Threat Protection"
                                      )
                                    }
                                  />
                                )}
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
                                            Edit Route Policy in Policy Designer
                                          </TooltipContent>
                                        </Tooltip>
                                      )}
                                      <ItemDiscardAction
                                        status={item.status}
                                        itemLabel={`${item.method} ${item.pathPattern}`}
                                        baselineVersion={review.baselineVersion}
                                        busy={busy}
                                        onConfirm={() =>
                                          onDiscardItem(
                                            { kind: "ROUTE", routeId: item.routeId },
                                            `${item.method} ${item.pathPattern}`
                                          )
                                        }
                                      />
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
                                            Manage Consumer Applications &amp; Subscriptions
                                          </TooltipContent>
                                        </Tooltip>
                                      )}
                                      <ItemDiscardAction
                                        status={app.status}
                                        itemLabel={`application "${app.appName}"`}
                                        baselineVersion={review.baselineVersion}
                                        busy={busy}
                                        onConfirm={() =>
                                          onDiscardItem(
                                            { kind: "APPLICATION", appId: app.appId },
                                            `application "${app.appName}"`
                                          )
                                        }
                                      />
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
              <Label htmlFor="gw-release-note-input">Release Note (optional)</Label>
              <Input
                id="gw-release-note-input"
                type="text"
                maxLength={500}
                placeholder="e.g. Add 120 RPM rate limit for /v1/orders"
                value={releaseNote}
                onChange={(e) => setReleaseNote(e.target.value)}
              />
            </div>

            {env === "PROD" && (
              <Alert variant="destructive">
                <AlertTriangle className="size-4" aria-hidden="true" />
                <AlertDescription className="flex flex-col gap-2">
                  <span>
                    You are about to publish to the <strong>PROD</strong> environment. Type{" "}
                    <code className="rounded bg-red-100 px-1 py-0.5 font-mono">PROD</code> to enable
                    the Publish button.
                  </span>
                  <Input
                    type="text"
                    aria-label="Type PROD to confirm"
                    className="bg-background font-mono"
                    placeholder="Type PROD"
                    value={prodConfirmText}
                    onChange={(e) => setProdConfirmText(e.target.value)}
                  />
                </AlertDescription>
              </Alert>
            )}
          </div>
        )}

        <DialogFooter className="sm:justify-between">
          <div>
            {canDiscard ? (
              <ConfirmAlertDialog
                trigger={
                  <Button
                    type="button"
                    variant="outline"
                    disabled={busy}
                    className="border-destructive/40 text-destructive hover:bg-destructive/10 hover:text-destructive"
                  >
                    <RotateCcw className="size-3.5" aria-hidden="true" />
                    <span>Discard All Changes</span>
                  </Button>
                }
                title="Discard all unpublished changes?"
                description={`This will revert all unpublished API, route, policy, consumer, and alias draft changes back to published snapshot v${review.baselineVersion}. Previously published snapshots will not be affected.`}
                confirmLabel="Discard All Changes"
                cancelLabel="Cancel"
                destructive
                disabled={busy}
                onConfirm={onDiscardChanges}
              />
            ) : (
              <Tooltip>
                <TooltipTrigger asChild>
                  <span className="inline-flex">
                    <Button
                      type="button"
                      variant="outline"
                      disabled
                      className="border-destructive/30 text-destructive/60"
                    >
                      <RotateCcw className="size-3.5" aria-hidden="true" />
                      <span>Discard All Changes</span>
                    </Button>
                  </span>
                </TooltipTrigger>
                <TooltipContent>{discardDisabledReason}</TooltipContent>
              </Tooltip>
            )}
          </div>
          <div className="flex flex-col-reverse gap-2 sm:flex-row">
            <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
              Cancel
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
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
