"use client";

import { useState } from "react";
import { GitCompare, RotateCcw } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ConfirmAlertDialog } from "@/components/ui/confirm-dialog";
import { ScrollArea } from "@/components/ui/scroll-area";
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
import { cn } from "@/lib/utils";
import type { DiffLine } from "@/lib/policy-designer-helpers";
import type { EnvName, SnapshotRecord } from "../types";

export interface SnapshotDiffResponse {
  from: { label: string; version: number | null };
  to: { label: string; version: number | null };
  summary: { added: number; removed: number; hasChanges: boolean };
  lines: DiffLine[];
}

interface SnapshotsTabProps {
  env: EnvName;
  snapshots: SnapshotRecord[];
  busy: boolean;
  onRollbackSnapshot?: (version: number) => Promise<void>;
  onLoadSnapshotDiff?: (
    fromVer: number | null,
    toTarget: number | "draft"
  ) => Promise<SnapshotDiffResponse | null>;
}

export function SnapshotsTab({
  env,
  snapshots,
  busy,
  onRollbackSnapshot,
  onLoadSnapshotDiff,
}: SnapshotsTabProps) {
  const [selectedSnapshot, setSelectedSnapshot] = useState<SnapshotRecord | null>(
    snapshots[0] ?? null
  );
  const [snapshotMode, setSnapshotMode] = useState<"payload" | "diff">("payload");
  const [compareTarget, setCompareTarget] = useState<string>("draft");
  const [diffResult, setDiffResult] = useState<SnapshotDiffResponse | null>(null);
  const [diffLoading, setDiffLoading] = useState(false);

  async function handleInspectDiff(fromVer: number | null, nextTarget: string) {
    if (!onLoadSnapshotDiff) return;
    setDiffLoading(true);
    try {
      const targetArg: number | "draft" =
        nextTarget === "draft" ? "draft" : Number(nextTarget);
      const res = await onLoadSnapshotDiff(fromVer, targetArg);
      setDiffResult(res);
      setSnapshotMode("diff");
    } finally {
      setDiffLoading(false);
    }
  }

  return (
    <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
      <Card>
        <CardHeader>
          <CardTitle className="text-sm">Published Config Snapshots</CardTitle>
        </CardHeader>
        <CardContent>
          {snapshots.length === 0 ? (
            <div className="rounded-lg border border-dashed py-10 text-center text-xs text-muted-foreground">
              No snapshots published yet.
            </div>
          ) : (
            <div className="rounded-md border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Version</TableHead>
                    <TableHead>Published By</TableHead>
                    <TableHead>SHA-256 Checksum</TableHead>
                    <TableHead className="text-right">Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {snapshots.map((snap) => (
                    <TableRow
                      key={snap.version}
                      className={cn(
                        "cursor-pointer",
                        selectedSnapshot?.version === snap.version && "bg-muted/70"
                      )}
                      onClick={() => {
                        setSelectedSnapshot(snap);
                        if (snapshotMode === "diff") {
                          void handleInspectDiff(snap.version, compareTarget);
                        }
                      }}
                    >
                      <TableCell>
                        <Badge variant="success">v{snap.version}</Badge>
                      </TableCell>
                      <TableCell>{snap.publishedBy}</TableCell>
                      <TableCell className="font-mono text-muted-foreground">
                        {snap.checksumSha256.slice(0, 18)}...
                      </TableCell>
                      <TableCell
                        className="text-right"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <div className="inline-flex items-center gap-1.5">
                          {onLoadSnapshotDiff && (
                            <Button
                              type="button"
                              size="xs"
                              variant="outline"
                              disabled={busy || diffLoading}
                              onClick={() => {
                                setSelectedSnapshot(snap);
                                void handleInspectDiff(snap.version, compareTarget);
                              }}
                            >
                              <GitCompare className="size-3" aria-hidden="true" />
                              <span>Diff</span>
                            </Button>
                          )}
                          {onRollbackSnapshot && (
                            <ConfirmAlertDialog
                              trigger={
                                <Button
                                  type="button"
                                  size="xs"
                                  variant="outline"
                                  disabled={busy}
                                >
                                  <RotateCcw className="size-3" aria-hidden="true" />
                                  <span>Rollback</span>
                                </Button>
                              }
                              title={`Rollback to Snapshot v${snap.version}?`}
                              description={`This will re-publish snapshot v${snap.version} as a new active version and notify the Rust Data Plane via Redis Pub/Sub.`}
                              confirmLabel={`Rollback to v${snap.version}`}
                              destructive={false}
                              disabled={busy}
                              onConfirm={() => onRollbackSnapshot(snap.version)}
                            />
                          )}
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
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
          <CardTitle className="text-sm">
            {snapshotMode === "diff"
              ? `Snapshot Diff (${diffResult ? `${diffResult.from.label} -> ${diffResult.to.label}` : env})`
              : selectedSnapshot
                ? `Snapshot v${selectedSnapshot.version} Payload`
                : "Snapshot Payload"}
          </CardTitle>
          <div className="flex items-center gap-1.5">
            {onLoadSnapshotDiff && snapshots.length > 0 && (
              <Select
                value={compareTarget}
                onValueChange={(next) => {
                  setCompareTarget(next);
                  const fromVer = selectedSnapshot?.version ?? snapshots[0]?.version ?? null;
                  void handleInspectDiff(fromVer, next);
                }}
              >
                <SelectTrigger aria-label="Compare Target" size="sm" className="h-7 w-[124px] text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="draft">Draft ({env})</SelectItem>
                  {snapshots.map((s) => (
                    <SelectItem key={s.version} value={String(s.version)}>
                      v{s.version}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
            <Button
              type="button"
              size="xs"
              variant={snapshotMode === "payload" ? "default" : "outline"}
              onClick={() => setSnapshotMode("payload")}
            >
              Payload
            </Button>
            {onLoadSnapshotDiff && (
              <Button
                type="button"
                size="xs"
                variant={snapshotMode === "diff" ? "default" : "outline"}
                disabled={diffLoading}
                onClick={() => {
                  const fromVer = selectedSnapshot?.version ?? snapshots[0]?.version ?? null;
                  void handleInspectDiff(fromVer, compareTarget);
                }}
              >
                {diffLoading ? "Diffing..." : "Diff"}
              </Button>
            )}
          </div>
        </CardHeader>

        <CardContent>
          {snapshotMode === "diff" ? (
            diffResult ? (
              diffResult.summary.hasChanges ? (
                <div className="flex flex-col gap-2">
                  <div className="text-xs text-muted-foreground">
                    +{diffResult.summary.added} added / -{diffResult.summary.removed} removed
                  </div>
                  <ScrollArea className="max-h-[430px] rounded-lg border bg-zinc-950">
                    <div className="p-3 font-mono text-[11px] leading-5 text-zinc-100">
                      {diffResult.lines.map((entry, idx) => (
                        <div
                          key={idx}
                          className={cn(
                            "flex gap-2 px-1",
                            entry.kind === "add" && "bg-emerald-950/80 text-emerald-300",
                            entry.kind === "remove" && "bg-red-950/80 text-red-300"
                          )}
                        >
                          <span className="select-none opacity-70">
                            {entry.kind === "add" ? "+" : entry.kind === "remove" ? "-" : " "}
                          </span>
                          <span className="whitespace-pre">{entry.text}</span>
                        </div>
                      ))}
                    </div>
                  </ScrollArea>
                </div>
              ) : (
                <div className="rounded-lg border border-dashed py-10 text-center text-xs text-muted-foreground">
                  No differences between selected versions.
                </div>
              )
            ) : (
              <div className="rounded-lg border border-dashed py-10 text-center text-xs text-muted-foreground">
                Click Diff to compare versions or draft changes.
              </div>
            )
          ) : selectedSnapshot ? (
            <ScrollArea className="max-h-[430px] rounded-lg border bg-zinc-950">
              <pre className="p-3.5 font-mono text-[11px] leading-relaxed text-zinc-100">
                {JSON.stringify(selectedSnapshot.payloadJson, null, 2)}
              </pre>
            </ScrollArea>
          ) : (
            <div className="rounded-lg border border-dashed py-10 text-center text-xs text-muted-foreground">
              Select a snapshot version to inspect its compiled JSON.
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
