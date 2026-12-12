"use client";

import { useEffect, useState } from "react";
import { AlertCircle, ArrowRight, Play, Send, Terminal } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import type { ApplicationRecord, RouteRecord } from "./types";

export interface PlaygroundResult {
  targetUrl: string;
  method: string;
  status: number;
  statusText: string;
  latencyMs: number;
  headers: Record<string, string>;
  gatewayMeta: {
    requestId: string | null;
    cacheStatus: string | null;
    rateLimitRemaining: string | null;
    contentType: string | null;
  };
  body: string;
  parsedJson?: unknown;
}

interface TryItPlaygroundProps {
  open: boolean;
  routes: RouteRecord[];
  apps: ApplicationRecord[];
  initialRoute: RouteRecord | null;
  activeActor: string;
  onClose: () => void;
  onViewTraceInAnalytics?: (requestId?: string | null) => void;
}

export default function TryItPlayground({
  open,
  routes,
  apps,
  initialRoute,
  activeActor,
  onClose,
  onViewTraceInAnalytics,
}: TryItPlaygroundProps) {
  const [selectedRouteId, setSelectedRouteId] = useState<string>(initialRoute?.id ?? "");
  const [method, setMethod] = useState<string>(initialRoute?.method ?? "GET");
  const [path, setPath] = useState<string>(
    initialRoute ? initialRoute.pathPattern.replace(/\{([^}]+)\}/g, "1") : "/"
  );
  const [apiKey, setApiKey] = useState<string>("");
  const [bearerToken, setBearerToken] = useState<string>("");
  const [headersJson, setHeadersJson] = useState<string>("{}");
  const [bodyText, setBodyText] = useState<string>("");
  const [sending, setSending] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [result, setResult] = useState<PlaygroundResult | null>(null);

  useEffect(() => {
    if (initialRoute) {
      setSelectedRouteId(initialRoute.id);
      setMethod(initialRoute.method);
      setPath(initialRoute.pathPattern.replace(/\{([^}]+)\}/g, "1"));
    } else if (routes[0]) {
      setSelectedRouteId(routes[0].id);
      setMethod(routes[0].method);
      setPath(routes[0].pathPattern.replace(/\{([^}]+)\}/g, "1"));
    }
  }, [initialRoute, routes]);

  async function handleExecute(e: React.FormEvent) {
    e.preventDefault();
    setSending(true);
    setErrorMsg(null);

    try {
      const parsedHeaders: Record<string, string> = {};
      if (headersJson.trim().length > 0) {
        const raw = JSON.parse(headersJson) as Record<string, unknown>;
        for (const [k, v] of Object.entries(raw)) {
          parsedHeaders[k] = String(v);
        }
      }

      const res = await fetch("/api/v1/playground/execute", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-actor-id": activeActor || "admin",
        },
        body: JSON.stringify({
          method,
          path,
          headers: parsedHeaders,
          apiKey: apiKey || undefined,
          bearerToken: bearerToken || undefined,
          body: bodyText.length > 0 ? bodyText : undefined,
        }),
      });
      const json = (await res.json()) as Record<string, unknown>;
      if (!res.ok) {
        throw new Error(
          typeof json.error === "string" ? json.error : `HTTP ${res.status}`
        );
      }
      setResult(json as unknown as PlaygroundResult);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setSending(false);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) onClose();
      }}
    >
      <DialogContent
        className="sm:max-w-3xl"
        aria-label="Gateway Try It Playground"
      >
        <DialogHeader>
          <div className="flex items-center gap-2.5">
            <span className="inline-flex size-8 items-center justify-center rounded-lg bg-secondary text-foreground">
              <Terminal className="size-4" aria-hidden="true" />
            </span>
            <div>
              <DialogTitle>Built-in &quot;Try It&quot; Gateway Playground</DialogTitle>
              <DialogDescription>
                Send live requests to Rust Data Plane and inspect status, latency, and gateway headers.
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>

        <form className="flex flex-col gap-4" onSubmit={(e) => void handleExecute(e)}>
          {routes.length > 0 && (
            <div className="grid gap-1.5">
              <Label>Route Preset</Label>
              <Select
                value={selectedRouteId || undefined}
                onValueChange={(nextId) => {
                  setSelectedRouteId(nextId);
                  const found = routes.find((r) => r.id === nextId);
                  if (found) {
                    setMethod(found.method);
                    setPath(found.pathPattern.replace(/\{([^}]+)\}/g, "1"));
                  }
                }}
              >
                <SelectTrigger>
                  <SelectValue placeholder="Choose a route" />
                </SelectTrigger>
                <SelectContent>
                  {routes.map((r) => (
                    <SelectItem key={r.id} value={r.id}>
                      {r.method} {r.pathPattern}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2 sm:flex-nowrap">
            <Select value={method} onValueChange={setMethod}>
              <SelectTrigger aria-label="HTTP Method" className="w-[115px] shrink-0 font-mono">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS", "HEAD"].map((m) => (
                  <SelectItem key={m} value={m} className="font-mono">
                    {m}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            <Input
              aria-label="Request Path"
              className="flex-1 font-mono"
              value={path}
              onChange={(e) => setPath(e.target.value)}
              placeholder="/v1/orders/1?mode=fast"
              required
            />

            <Button type="submit" disabled={sending}>
              {sending ? (
                <Play className="size-3.5" aria-hidden="true" />
              ) : (
                <Send className="size-3.5" aria-hidden="true" />
              )}
              <span>{sending ? "Sending..." : "Send"}</span>
            </Button>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="grid gap-1.5">
              <Label htmlFor="pg-api-key">
                <span>
                  API Key (<code className="font-mono">X-API-Key</code>)
                  {apps.length > 0 ? ` · ${apps.length} consumer apps registered` : ""}
                </span>
              </Label>
              <Input
                id="pg-api-key"
                className="font-mono text-xs"
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                placeholder="gw_live_..."
              />
            </div>

            <div className="grid gap-1.5">
              <Label htmlFor="pg-bearer">
                <span>
                  Bearer Token / Mock JWT (<code className="font-mono">Authorization</code>)
                </span>
              </Label>
              <Input
                id="pg-bearer"
                className="font-mono text-xs"
                value={bearerToken}
                onChange={(e) => setBearerToken(e.target.value)}
                placeholder="eyJhbGciOi..."
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="grid gap-1.5">
              <Label htmlFor="pg-headers">Custom Headers (JSON)</Label>
              <Textarea
                id="pg-headers"
                className="min-h-[84px] font-mono text-xs"
                value={headersJson}
                onChange={(e) => setHeadersJson(e.target.value)}
              />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="pg-body">Request Body</Label>
              <Textarea
                id="pg-body"
                className="min-h-[84px] font-mono text-xs"
                value={bodyText}
                onChange={(e) => setBodyText(e.target.value)}
                placeholder='{"amount": 4200}'
              />
            </div>
          </div>
        </form>

        {errorMsg && (
          <Alert variant="destructive">
            <AlertCircle className="size-4" aria-hidden="true" />
            <AlertDescription>{errorMsg}</AlertDescription>
          </Alert>
        )}

        {result && (
          <div className="flex flex-col gap-3 rounded-lg border bg-muted/40 p-3.5">
            <div className="flex flex-wrap items-center gap-1.5">
              <Badge variant={result.status < 400 ? "success" : "destructive"}>
                Status: {result.status} {result.statusText}
              </Badge>
              <Badge variant="secondary">Latency: {result.latencyMs}ms</Badge>
              <Badge variant="outline" className="font-mono text-[11px]">
                X-Request-ID: {result.gatewayMeta.requestId ?? "-"}
              </Badge>
              <Badge variant="outline" className="font-mono text-[11px]">
                X-Cache: {result.gatewayMeta.cacheStatus ?? "-"}
              </Badge>
              <Badge variant="outline" className="font-mono text-[11px]">
                X-RateLimit-Remaining: {result.gatewayMeta.rateLimitRemaining ?? "-"}
              </Badge>
            </div>

            <ScrollArea className="max-h-[220px] rounded-md border bg-zinc-950">
              <pre className="p-3 font-mono text-xs text-zinc-100">
                {result.parsedJson !== undefined
                  ? JSON.stringify(result.parsedJson, null, 2)
                  : result.body || "(empty response body)"}
              </pre>
            </ScrollArea>

            {onViewTraceInAnalytics && (
              <div className="flex justify-end">
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  onClick={() => onViewTraceInAnalytics(result.gatewayMeta.requestId)}
                >
                  <span>Open Live Request Trace Viewer</span>
                  <ArrowRight className="size-3" aria-hidden="true" />
                </Button>
              </div>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
