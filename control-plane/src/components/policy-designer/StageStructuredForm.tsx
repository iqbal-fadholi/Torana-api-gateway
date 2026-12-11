"use client";

import { Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import HelpTooltip from "../HelpTooltip";
import { DEFAULT_UPSTREAM_URL, type ApplicationRecord } from "../types";
import { methodsToPreset, presetToMethods, type AuthPreset } from "./utils";

interface StageStructuredFormProps {
  stage: number;
  config: Record<string, unknown>;
  apps: ApplicationRecord[];
  guidedMode: boolean;
  onUpdate: (patch: Record<string, unknown>) => void;
}

export function StageStructuredForm({
  stage,
  config,
  apps,
  guidedMode,
  onUpdate,
}: StageStructuredFormProps) {
  if (stage === 1) {
    const denylist = Array.isArray(config.ip_denylist)
      ? config.ip_denylist.map(String).join(", ")
      : "";
    return (
      <div className="flex flex-col gap-3.5">
        <div className="flex items-center justify-between gap-3 rounded-lg border bg-muted/30 px-3 py-2.5">
          <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
            <span>Trust X-Forwarded-For</span>
            <HelpTooltip fieldKey="trust_x_forwarded_for" guidedMode={guidedMode} />
          </div>
          <Switch
            checked={Boolean(config.trust_x_forwarded_for)}
            onCheckedChange={(checked) => onUpdate({ trust_x_forwarded_for: checked })}
          />
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="grid gap-1.5">
            <Label>
              <span>Max Body Bytes</span>
              <HelpTooltip fieldKey="max_body_bytes" guidedMode={guidedMode} />
            </Label>
            <Input
              type="number"
              className="font-mono"
              value={Number(config.max_body_bytes ?? 1048576)}
              onChange={(e) => onUpdate({ max_body_bytes: Number(e.target.value) })}
            />
          </div>
          <div className="grid gap-1.5">
            <Label>
              <span>Max JSON Depth</span>
              <HelpTooltip fieldKey="max_json_depth" guidedMode={guidedMode} />
            </Label>
            <Input
              type="number"
              className="font-mono"
              value={Number(config.max_json_depth ?? 16)}
              onChange={(e) => onUpdate({ max_json_depth: Number(e.target.value) })}
            />
          </div>
          <div className="grid gap-1.5">
            <Label>
              <span>Global RPS Limit</span>
              <HelpTooltip fieldKey="global_rps_limit" guidedMode={guidedMode} />
            </Label>
            <Input
              type="number"
              className="font-mono"
              value={Number(config.global_rps_limit ?? 5000)}
              onChange={(e) => onUpdate({ global_rps_limit: Number(e.target.value) })}
            />
          </div>
        </div>

        <div className="grid gap-1.5">
          <Label>
            <span>IP Denylist (comma-separated CIDR / IP)</span>
            <HelpTooltip fieldKey="ip_denylist" guidedMode={guidedMode} />
          </Label>
          <Input
            className="font-mono text-xs"
            placeholder="203.0.113.10, 198.51.100.0/24"
            value={denylist}
            onChange={(e) =>
              onUpdate({
                ip_denylist: e.target.value
                  .split(",")
                  .map((s) => s.trim())
                  .filter(Boolean),
              })
            }
          />
        </div>
      </div>
    );
  }

  if (stage === 2) {
    return (
      <div className="flex flex-col gap-3.5">
        <div className="flex items-center justify-between gap-3 rounded-lg border bg-muted/30 px-3 py-2.5">
          <div className="flex flex-col gap-0.5">
            <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
              <span>Require HTTPS / TLS</span>
              <HelpTooltip fieldKey="require_https" guidedMode={guidedMode} />
            </div>
            <span className="text-[11px] text-muted-foreground">
              Enforce TLS or trusted X-Forwarded-Proto: https
            </span>
          </div>
          <Switch
            checked={Boolean(config.require_https)}
            onCheckedChange={(checked) => onUpdate({ require_https: checked })}
          />
        </div>

        <div className="grid gap-1.5">
          <Label>
            <span>Plain HTTP Action</span>
            <HelpTooltip fieldKey="on_plain_http" guidedMode={guidedMode} />
          </Label>
          <Select
            value={String(config.on_plain_http ?? "REJECT_403")}
            onValueChange={(v) => onUpdate({ on_plain_http: v })}
          >
            <SelectTrigger>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="REJECT_403">Reject with HTTP 403 (RFC 7807)</SelectItem>
              <SelectItem value="REDIRECT_308">Redirect to HTTPS (HTTP 308)</SelectItem>
            </SelectContent>
          </Select>
        </div>
      </div>
    );
  }

  if (stage === 3) {
    const preset = methodsToPreset(config.methods);
    const allowedAppIds = Array.isArray(config.allowed_app_ids)
      ? config.allowed_app_ids.map(String).join(", ")
      : "";
    return (
      <div className="flex flex-col gap-3.5">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="grid gap-1.5">
            <Label>
              <span>Authorization Type</span>
              <HelpTooltip fieldKey="auth_methods" guidedMode={guidedMode} />
            </Label>
            <Select
              value={preset}
              onValueChange={(v) => onUpdate({ methods: presetToMethods(v as AuthPreset) })}
            >
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="JWT_API_KEY">JWT + API Key</SelectItem>
                <SelectItem value="API_KEY">API Key</SelectItem>
                <SelectItem value="JWT">JWT (JWKS)</SelectItem>
                <SelectItem value="OAUTH2">OAuth2 / OIDC</SelectItem>
                <SelectItem value="BASIC">HTTP Basic</SelectItem>
                <SelectItem value="IP">IP / Hostname</SelectItem>
              </SelectContent>
            </Select>
          </div>

          <div className="grid gap-1.5">
            <Label>
              <span>Lookup Mode</span>
              <HelpTooltip fieldKey="lookup_mode" guidedMode={guidedMode} />
            </Label>
            <Select
              value={String(config.lookup_mode ?? "REGISTERED_APPS")}
              onValueChange={(v) => onUpdate({ lookup_mode: v })}
            >
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="REGISTERED_APPS">REGISTERED_APPS</SelectItem>
                <SelectItem value="GLOBAL_APPS">GLOBAL_APPS</SelectItem>
                <SelectItem value="DEFAULT_APP">DEFAULT_APP</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="grid gap-1.5">
            <Label>
              <span>API Key Header</span>
              <HelpTooltip fieldKey="api_key_header" guidedMode={guidedMode} />
            </Label>
            <Input
              className="font-mono text-xs"
              placeholder="x-api-key"
              value={String(config.api_key_header ?? "x-api-key")}
              onChange={(e) => onUpdate({ api_key_header: e.target.value })}
            />
          </div>

          <div className="grid gap-1.5">
            <Label>
              <span>JWT JWKS URL</span>
              <HelpTooltip fieldKey="jwks_uri" guidedMode={guidedMode} />
            </Label>
            <Input
              className="font-mono text-xs"
              placeholder="https://auth.api.v1/keys"
              value={String(config.jwks_uri ?? "")}
              onChange={(e) => onUpdate({ jwks_uri: e.target.value })}
            />
          </div>
        </div>

        {String(config.lookup_mode ?? "REGISTERED_APPS") === "REGISTERED_APPS" && (
          <div className="grid gap-1.5">
            <Label>
              <span>Allowed App IDs</span>
              <HelpTooltip fieldKey="allowed_app_ids" guidedMode={guidedMode} />
            </Label>
            <Input
              className="font-mono text-xs"
              placeholder={apps[0]?.id ? `e.g. ${apps[0].id}` : "app_1, app_2"}
              value={allowedAppIds}
              onChange={(e) =>
                onUpdate({
                  allowed_app_ids: e.target.value
                    .split(",")
                    .map((s) => s.trim())
                    .filter(Boolean),
                })
              }
            />
          </div>
        )}

        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <div className="flex items-center justify-between gap-2 rounded-lg border bg-muted/30 px-3 py-2">
            <span className="text-xs font-medium text-foreground">
              Enforce rate limits on failure
            </span>
            <Switch
              checked={Boolean(config.enforce_rate_limits_on_failure)}
              onCheckedChange={(checked) =>
                onUpdate({ enforce_rate_limits_on_failure: checked })
              }
            />
          </div>
          <div className="flex items-center justify-between gap-2 rounded-lg border bg-muted/30 px-3 py-2">
            <span className="text-xs font-medium text-foreground">Cache verified tokens</span>
            <Switch
              checked={config.cache_verified_tokens !== false}
              onCheckedChange={(checked) => onUpdate({ cache_verified_tokens: checked })}
            />
          </div>
        </div>
      </div>
    );
  }

  if (stage === 4) {
    const setHeadersObj =
      config.set_headers && typeof config.set_headers === "object"
        ? (config.set_headers as Record<string, string>)
        : {};
    const entries = Object.entries(setHeadersObj);
    const stripList = Array.isArray(config.strip_headers)
      ? config.strip_headers.map(String).join(", ")
      : "";

    return (
      <div className="flex flex-col gap-3.5">
        <div className="flex flex-col gap-2">
          <Label>
            <span>Set Request Headers</span>
            <HelpTooltip fieldKey="set_headers" guidedMode={guidedMode} />
          </Label>
          {entries.map(([k, v], idx) => (
            <div key={idx} className="grid grid-cols-[1fr_1fr_auto] gap-2">
              <Input
                className="font-mono text-xs"
                placeholder="Header-Name"
                value={k}
                onChange={(e) => {
                  const nextEntries = [...entries];
                  nextEntries[idx] = [e.target.value, v];
                  onUpdate({ set_headers: Object.fromEntries(nextEntries) });
                }}
              />
              <Input
                className="font-mono text-xs"
                placeholder="${auth.application_id}"
                value={String(v)}
                onChange={(e) => {
                  const nextEntries = [...entries];
                  nextEntries[idx] = [k, e.target.value];
                  onUpdate({ set_headers: Object.fromEntries(nextEntries) });
                }}
              />
              <Button
                type="button"
                size="icon-sm"
                variant="outline"
                onClick={() => {
                  const nextEntries = entries.filter((_, i) => i !== idx);
                  onUpdate({ set_headers: Object.fromEntries(nextEntries) });
                }}
              >
                <X className="size-3.5" aria-hidden="true" />
              </Button>
            </div>
          ))}
          <Button
            type="button"
            size="xs"
            variant="outline"
            className="w-fit"
            onClick={() =>
              onUpdate({
                set_headers: { ...setHeadersObj, [`X-Custom-${entries.length + 1}`]: "" },
              })
            }
          >
            <Plus className="size-3" aria-hidden="true" />
            <span>Add Header</span>
          </Button>
        </div>

        <div className="grid gap-1.5">
          <Label>
            <span>Strip Request Headers (comma-separated)</span>
            <HelpTooltip fieldKey="strip_headers" guidedMode={guidedMode} />
          </Label>
          <Input
            className="font-mono text-xs"
            placeholder="X-Internal-Secret, Cookie"
            value={stripList}
            onChange={(e) =>
              onUpdate({
                strip_headers: e.target.value
                  .split(",")
                  .map((s) => s.trim())
                  .filter(Boolean),
              })
            }
          />
        </div>
      </div>
    );
  }

  if (stage === 5) {
    const upstreams = Array.isArray(config.upstreams)
      ? (config.upstreams as Array<{ url: string; weight?: number }>)
      : [{ url: String(config.upstream_url ?? DEFAULT_UPSTREAM_URL), weight: 1 }];

    return (
      <div className="flex flex-col gap-3.5">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="grid gap-1.5">
            <Label>
              <span>Routing Strategy</span>
              <HelpTooltip fieldKey="routing_strategy" guidedMode={guidedMode} />
            </Label>
            <Select
              value={String(config.strategy ?? "STRAIGHT_THROUGH")}
              onValueChange={(v) => onUpdate({ strategy: v })}
            >
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="STRAIGHT_THROUGH">STRAIGHT_THROUGH</SelectItem>
                <SelectItem value="LOAD_BALANCER">LOAD_BALANCER</SelectItem>
                <SelectItem value="CONDITIONAL">CONDITIONAL</SelectItem>
                <SelectItem value="DYNAMIC">DYNAMIC</SelectItem>
              </SelectContent>
            </Select>
          </div>

          {String(config.strategy ?? "STRAIGHT_THROUGH") === "LOAD_BALANCER" && (
            <div className="grid gap-1.5">
              <Label>Load Balancer Algorithm</Label>
              <Select
                value={String(config.algorithm ?? "WEIGHTED_ROUND_ROBIN")}
                onValueChange={(v) => onUpdate({ algorithm: v })}
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="ROUND_ROBIN">ROUND_ROBIN</SelectItem>
                  <SelectItem value="WEIGHTED_ROUND_ROBIN">WEIGHTED_ROUND_ROBIN</SelectItem>
                  <SelectItem value="LEAST_CONN">LEAST_CONN</SelectItem>
                </SelectContent>
              </Select>
            </div>
          )}
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="grid gap-1.5">
            <Label>Connect Timeout (ms)</Label>
            <Input
              type="number"
              className="font-mono"
              value={Number(config.connect_timeout_ms ?? 2000)}
              onChange={(e) => onUpdate({ connect_timeout_ms: Number(e.target.value) })}
            />
          </div>
          <div className="grid gap-1.5">
            <Label>Read Timeout (ms)</Label>
            <Input
              type="number"
              className="font-mono"
              value={Number(config.read_timeout_ms ?? 5000)}
              onChange={(e) => onUpdate({ read_timeout_ms: Number(e.target.value) })}
            />
          </div>
          <div className="grid gap-1.5">
            <Label>
              <span>Strip Prefix</span>
              <HelpTooltip fieldKey="strip_prefix" guidedMode={guidedMode} />
            </Label>
            <Input
              className="font-mono text-xs"
              placeholder="/v1"
              value={String(config.strip_prefix ?? "")}
              onChange={(e) => onUpdate({ strip_prefix: e.target.value })}
            />
          </div>
        </div>

        <div className="flex flex-col gap-2">
          <Label>
            <span>Upstreams (URL &amp; Weight; supports {"${alias.NAME}"})</span>
            <HelpTooltip fieldKey="upstreams" guidedMode={guidedMode} />
          </Label>
          {upstreams.map((u, idx) => (
            <div key={idx} className="grid grid-cols-[1fr_72px_auto] gap-2">
              <Input
                className="font-mono text-xs"
                placeholder={DEFAULT_UPSTREAM_URL}
                value={u.url ?? ""}
                onChange={(e) => {
                  const next = upstreams.map((item, i) =>
                    i === idx ? { ...item, url: e.target.value } : item
                  );
                  onUpdate({ upstreams: next });
                }}
              />
              <Input
                type="number"
                min={1}
                className="font-mono text-xs"
                value={u.weight ?? 1}
                onChange={(e) => {
                  const next = upstreams.map((item, i) =>
                    i === idx ? { ...item, weight: Number(e.target.value) } : item
                  );
                  onUpdate({ upstreams: next });
                }}
              />
              <Button
                type="button"
                size="icon-sm"
                variant="outline"
                disabled={upstreams.length <= 1}
                onClick={() =>
                  onUpdate({ upstreams: upstreams.filter((_, i) => i !== idx) })
                }
              >
                <X className="size-3.5" aria-hidden="true" />
              </Button>
            </div>
          ))}
          <Button
            type="button"
            size="xs"
            variant="outline"
            className="w-fit"
            onClick={() =>
              onUpdate({
                upstreams: [...upstreams, { url: DEFAULT_UPSTREAM_URL, weight: 1 }],
              })
            }
          >
            <Plus className="size-3" aria-hidden="true" />
            <span>Add Upstream</span>
          </Button>
        </div>
      </div>
    );
  }

  if (stage === 6) {
    const rateLimits = Array.isArray(config.rate_limits)
      ? (config.rate_limits as Array<{ key_by: string; limit: number; window_secs: number }>)
      : [];
    const primaryLimit = rateLimits[0] ?? { key_by: "APPLICATION", limit: 120, window_secs: 60 };
    const cacheCfg =
      config.cache && typeof config.cache === "object"
        ? (config.cache as { enabled?: boolean; ttl_secs?: number })
        : { enabled: false, ttl_secs: 30 };
    const logCfg =
      config.log_invocation && typeof config.log_invocation === "object"
        ? (config.log_invocation as { enabled?: boolean; mask_fields?: string[] })
        : { enabled: true, mask_fields: [] };

    return (
      <div className="flex flex-col gap-3.5">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="grid gap-1.5">
            <Label>
              <span>Rate Limit Key By</span>
              <HelpTooltip fieldKey="rate_limits" guidedMode={guidedMode} />
            </Label>
            <Select
              value={primaryLimit.key_by}
              onValueChange={(v) =>
                onUpdate({
                  rate_limits: [{ ...primaryLimit, key_by: v }],
                })
              }
            >
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="APPLICATION">APPLICATION</SelectItem>
                <SelectItem value="IP">IP</SelectItem>
                <SelectItem value="GLOBAL">GLOBAL</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="grid gap-1.5">
            <Label>Limit (Requests)</Label>
            <Input
              type="number"
              className="font-mono"
              value={primaryLimit.limit}
              onChange={(e) =>
                onUpdate({
                  rate_limits: [{ ...primaryLimit, limit: Number(e.target.value) }],
                })
              }
            />
          </div>
          <div className="grid gap-1.5">
            <Label>Window (secs)</Label>
            <Input
              type="number"
              className="font-mono"
              value={primaryLimit.window_secs}
              onChange={(e) =>
                onUpdate({
                  rate_limits: [{ ...primaryLimit, window_secs: Number(e.target.value) }],
                })
              }
            />
          </div>
        </div>

        <div className="flex items-center justify-between gap-3 rounded-lg border bg-muted/30 px-3 py-2.5">
          <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
            <span>Service Result Cache (GET)</span>
            <HelpTooltip fieldKey="cache" guidedMode={guidedMode} />
          </div>
          <Switch
            checked={Boolean(cacheCfg.enabled)}
            onCheckedChange={(checked) =>
              onUpdate({ cache: { ...cacheCfg, enabled: checked } })
            }
          />
        </div>

        {cacheCfg.enabled && (
          <div className="grid gap-1.5">
            <Label>Cache TTL (seconds)</Label>
            <Input
              type="number"
              className="font-mono"
              value={Number(cacheCfg.ttl_secs ?? 30)}
              onChange={(e) =>
                onUpdate({ cache: { ...cacheCfg, ttl_secs: Number(e.target.value) } })
              }
            />
          </div>
        )}

        <div className="flex items-center justify-between gap-3 rounded-lg border bg-muted/30 px-3 py-2.5">
          <span className="text-xs font-medium text-foreground">Log Invocation</span>
          <Switch
            checked={logCfg.enabled !== false}
            onCheckedChange={(checked) =>
              onUpdate({ log_invocation: { ...logCfg, enabled: checked } })
            }
          />
        </div>
      </div>
    );
  }

  if (stage === 7) {
    const corsCfg =
      config.cors && typeof config.cors === "object"
        ? (config.cors as { allow_origins?: string[]; allow_methods?: string[] })
        : { allow_origins: ["*"], allow_methods: ["GET", "POST"] };
    const stripHeaders = Array.isArray(config.strip_headers)
      ? config.strip_headers.map(String).join(", ")
      : "Server, X-Powered-By";
    return (
      <div className="flex flex-col gap-3.5">
        <div className="grid gap-1.5">
          <Label>
            <span>CORS Allow Origins (comma-separated)</span>
            <HelpTooltip fieldKey="cors" guidedMode={guidedMode} />
          </Label>
          <Input
            className="font-mono text-xs"
            value={(corsCfg.allow_origins ?? ["*"]).join(", ")}
            onChange={(e) =>
              onUpdate({
                cors: {
                  ...corsCfg,
                  allow_origins: e.target.value
                    .split(",")
                    .map((s) => s.trim())
                    .filter(Boolean),
                },
              })
            }
          />
        </div>

        <div className="grid gap-1.5">
          <Label>CORS Allow Methods (comma-separated)</Label>
          <Input
            className="font-mono text-xs"
            value={(corsCfg.allow_methods ?? ["GET", "POST"]).join(", ")}
            onChange={(e) =>
              onUpdate({
                cors: {
                  ...corsCfg,
                  allow_methods: e.target.value
                    .split(",")
                    .map((s) => s.trim().toUpperCase())
                    .filter(Boolean),
                },
              })
            }
          />
        </div>

        <div className="grid gap-1.5">
          <Label>Strip Response Headers</Label>
          <Input
            className="font-mono text-xs"
            value={stripHeaders}
            onChange={(e) =>
              onUpdate({
                strip_headers: e.target.value
                  .split(",")
                  .map((s) => s.trim())
                  .filter(Boolean),
              })
            }
          />
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3.5">
      <div className="grid gap-1.5">
        <Label>Error Payload Format</Label>
        <Input
          className="font-mono text-xs"
          value="RFC7807 (application/problem+json)"
          disabled
        />
      </div>
      <div className="flex items-center justify-between gap-3 rounded-lg border bg-muted/30 px-3 py-2.5">
        <div className="flex flex-col gap-0.5">
          <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
            <span>Hide Upstream Details</span>
            <HelpTooltip fieldKey="hide_upstream_details" guidedMode={guidedMode} />
          </div>
          <span className="text-[11px] text-muted-foreground">
            Strip stack traces and internal upstream host/IPs from error responses
          </span>
        </div>
        <Switch
          checked={config.hide_upstream_details !== false}
          onCheckedChange={(checked) => onUpdate({ hide_upstream_details: checked })}
        />
      </div>
    </div>
  );
}
