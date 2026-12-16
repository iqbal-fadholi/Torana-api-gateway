"use client";

import { useEffect, useRef, useState } from "react";
import { KeyRound, Plus, X } from "lucide-react";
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
import {
  getAuthMethodCapabilities,
  normalizeStage3Config,
  type AuthPreset,
} from "./utils";

interface StageStructuredFormProps {
  stage: number;
  config: Record<string, unknown>;
  apps: ApplicationRecord[];
  guidedMode: boolean;
  onUpdate: (patch: Record<string, unknown>) => void;
  onReplace?: (nextConfig: Record<string, unknown>) => void;
}

function parseCommaList(raw: string): string[] {
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

function CommaListInput({
  values,
  placeholder,
  ariaLabel,
  onChangeValues,
}: {
  values: string[];
  placeholder?: string;
  ariaLabel?: string;
  onChangeValues: (next: string[]) => void;
}) {
  const joined = values.join(", ");
  const [text, setText] = useState(joined);
  const [focused, setFocused] = useState(false);

  useEffect(() => {
    if (!focused) {
      setText(joined);
    }
  }, [focused, joined]);

  return (
    <Input
      aria-label={ariaLabel}
      className="font-mono text-xs"
      placeholder={placeholder}
      value={focused ? text : joined}
      onFocus={() => {
        setText(joined);
        setFocused(true);
      }}
      onBlur={() => {
        setFocused(false);
        setText(parseCommaList(text).join(", "));
      }}
      onChange={(e) => {
        const raw = e.target.value;
        setText(raw);
        onChangeValues(parseCommaList(raw));
      }}
    />
  );
}

async function sha256HexBrowser(raw: string): Promise<string | null> {
  if (typeof globalThis.crypto?.subtle?.digest !== "function") return null;
  const bytes = new TextEncoder().encode(raw);
  const hashBuffer = await globalThis.crypto.subtle.digest("SHA-256", bytes);
  const hex = Array.from(new Uint8Array(hashBuffer))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return `sha256:${hex}`;
}

function Stage3IdentifyAuthorizeForm({
  config,
  apps,
  guidedMode,
  onUpdate,
  onReplace,
}: {
  config: Record<string, unknown>;
  apps: ApplicationRecord[];
  guidedMode: boolean;
  onUpdate: (patch: Record<string, unknown>) => void;
  onReplace?: (nextConfig: Record<string, unknown>) => void;
}) {
  const caps = getAuthMethodCapabilities(config.methods);
  const lookupMode = String(config.lookup_mode ?? "REGISTERED_APPS");
  const allowedAppIds = Array.isArray(config.allowed_app_ids)
    ? config.allowed_app_ids.map(String).filter(Boolean)
    : [];
  const requiredScopes = Array.isArray(config.required_scopes)
    ? config.required_scopes.map(String).filter(Boolean)
    : [];
  const requiredClaimsObj =
    config.required_claims &&
    typeof config.required_claims === "object" &&
    !Array.isArray(config.required_claims)
      ? (config.required_claims as Record<string, unknown>)
      : {};
  const claimEntries = Object.entries(requiredClaimsObj);

  const basicUsersObj =
    config.basic_users &&
    typeof config.basic_users === "object" &&
    !Array.isArray(config.basic_users)
      ? (config.basic_users as Record<string, string>)
      : {};
  const basicUserEntries = Object.entries(basicUsersObj);

  const allowedIps = Array.isArray(config.allowed_ips)
    ? config.allowed_ips.map(String).filter(Boolean)
    : [];

  const [ipRestrictionEnabled, setIpRestrictionEnabled] = useState(allowedIps.length > 0);
  const prevPresetRef = useRef(caps.preset);
  useEffect(() => {
    if (prevPresetRef.current !== caps.preset) {
      prevPresetRef.current = caps.preset;
      setIpRestrictionEnabled(allowedIps.length > 0);
    } else if (allowedIps.length > 0) {
      setIpRestrictionEnabled(true);
    }
  }, [caps.preset, allowedIps.length]);

  const isOauthOnly = caps.hasOauth2 && !caps.hasJwt;
  const showOptionalIpSection = !caps.hasIp && (ipRestrictionEnabled || allowedIps.length > 0);

  function handlePresetChange(nextPreset: AuthPreset) {
    const nextConfig = normalizeStage3Config(config, nextPreset);
    const nextIps = Array.isArray(nextConfig.allowed_ips) ? nextConfig.allowed_ips : [];
    setIpRestrictionEnabled(nextIps.length > 0);
    if (onReplace) {
      onReplace(nextConfig);
    } else {
      onUpdate(nextConfig);
    }
  }

  function handleLookupModeChange(nextLookupMode: string) {
    if (nextLookupMode === "REGISTERED_APPS") {
      onUpdate({
        lookup_mode: nextLookupMode,
        allowed_app_ids: allowedAppIds,
      });
    } else {
      onUpdate({
        lookup_mode: nextLookupMode,
        allowed_app_ids: undefined,
      });
    }
  }

  function toggleAllowedAppId(appId: string) {
    const next = allowedAppIds.includes(appId)
      ? allowedAppIds.filter((id) => id !== appId)
      : [...allowedAppIds, appId];
    onUpdate({ allowed_app_ids: next });
  }

  return (
    <div className="flex flex-col gap-3.5">
      {/* Row 1: Authorization Type (+ Lookup Mode when applicable) */}
      <div
        className={
          caps.usesLookupMode ? "grid grid-cols-1 gap-3 sm:grid-cols-2" : "grid grid-cols-1 gap-3"
        }
      >
        <div className="grid gap-1.5">
          <Label>
            <span>Authorization Type</span>
            <HelpTooltip fieldKey="auth_methods" guidedMode={guidedMode} />
          </Label>
          <Select value={caps.preset} onValueChange={(v) => handlePresetChange(v as AuthPreset)}>
            <SelectTrigger aria-label="Authorization Type">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="JWT_API_KEY">JWT + API Key</SelectItem>
              <SelectItem value="API_KEY">API Key</SelectItem>
              <SelectItem value="JWT">JWT (JWKS)</SelectItem>
              <SelectItem value="OAUTH2">OAuth2 / OIDC</SelectItem>
              <SelectItem value="BASIC">HTTP Basic</SelectItem>
              <SelectItem value="IP">IP Allowlist (CIDR)</SelectItem>
            </SelectContent>
          </Select>
        </div>

        {caps.usesLookupMode && (
          <div className="grid gap-1.5">
            <Label>
              <span>Lookup Mode</span>
              <HelpTooltip fieldKey="lookup_mode" guidedMode={guidedMode} />
            </Label>
            <Select value={lookupMode} onValueChange={handleLookupModeChange}>
              <SelectTrigger aria-label="Lookup Mode">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="REGISTERED_APPS">REGISTERED_APPS</SelectItem>
                <SelectItem value="GLOBAL_APPS">GLOBAL_APPS</SelectItem>
                <SelectItem value="DEFAULT_APP">DEFAULT_APP</SelectItem>
              </SelectContent>
            </Select>
          </div>
        )}
      </div>

      {/* API Key Parameters */}
      {caps.hasApiKey && (
        <div className="grid gap-1.5">
          <Label>
            <span>API Key Header</span>
            <HelpTooltip fieldKey="api_key_header" guidedMode={guidedMode} />
          </Label>
          <Input
            aria-label="API Key Header"
            className="font-mono text-xs"
            placeholder="X-API-Key"
            value={String(config.api_key_header ?? "X-API-Key")}
            onChange={(e) => onUpdate({ api_key_header: e.target.value })}
          />
        </div>
      )}

      {/* JWT / OAuth2 (OIDC) Token Parameters */}
      {caps.hasTokenAuth && (
        <div className="flex flex-col gap-3 rounded-lg border bg-muted/20 p-3">
          <div className="text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">
            {isOauthOnly ? "OAuth2 / OIDC Token Validation" : "JWT Token Validation"}
          </div>

          <div className="grid gap-1.5">
            <Label>
              <span>{isOauthOnly ? "OIDC / OAuth2 JWKS URL" : "JWT JWKS URL"}</span>
              <HelpTooltip fieldKey="jwks_uri" guidedMode={guidedMode} />
            </Label>
            <Input
              aria-label={isOauthOnly ? "OIDC / OAuth2 JWKS URL" : "JWT JWKS URL"}
              className="font-mono text-xs"
              placeholder="https://auth.example.com/.well-known/jwks.json"
              value={String(config.jwks_uri ?? "")}
              onChange={(e) => onUpdate({ jwks_uri: e.target.value })}
            />
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="grid gap-1.5">
              <Label>
                <span>{isOauthOnly ? "OIDC Issuer (iss)" : "JWT Issuer (iss)"}</span>
                <HelpTooltip fieldKey="jwt_issuer" guidedMode={guidedMode} />
              </Label>
              <Input
                aria-label={isOauthOnly ? "OIDC Issuer" : "JWT Issuer"}
                className="font-mono text-xs"
                placeholder="https://auth.example.com/ (optional)"
                value={String(config.jwt_issuer ?? "")}
                onChange={(e) =>
                  onUpdate({
                    jwt_issuer: e.target.value.length > 0 ? e.target.value : undefined,
                  })
                }
              />
            </div>

            <div className="grid gap-1.5">
              <Label>
                <span>{isOauthOnly ? "Token Audience (aud)" : "JWT Audience (aud)"}</span>
                <HelpTooltip fieldKey="jwt_audience" guidedMode={guidedMode} />
              </Label>
              <Input
                aria-label={isOauthOnly ? "Token Audience" : "JWT Audience"}
                className="font-mono text-xs"
                placeholder="api://orders (optional)"
                value={String(config.jwt_audience ?? "")}
                onChange={(e) =>
                  onUpdate({
                    jwt_audience: e.target.value.length > 0 ? e.target.value : undefined,
                  })
                }
              />
            </div>
          </div>

          <div className="grid gap-1.5">
            <Label>
              <span>
                {isOauthOnly
                  ? "Required OAuth2 Scopes (optional, comma-separated)"
                  : "Required Scopes (optional, comma-separated)"}
              </span>
              <HelpTooltip fieldKey="required_scopes" guidedMode={guidedMode} />
            </Label>
            <CommaListInput
              ariaLabel="Required Scopes"
              values={requiredScopes}
              placeholder={isOauthOnly ? "openid, orders:read" : "orders:read, orders:write"}
              onChangeValues={(next) =>
                onUpdate({ required_scopes: next.length > 0 ? next : undefined })
              }
            />
          </div>

          <div className="flex flex-col gap-2">
            <Label>
              <span>Required Claims (optional)</span>
              <HelpTooltip fieldKey="required_claims" guidedMode={guidedMode} />
            </Label>
            {claimEntries.map(([claimKey, claimVal], idx) => (
              <div key={idx} className="grid grid-cols-[1fr_1fr_auto] gap-2">
                <Input
                  aria-label={`Claim key ${idx + 1}`}
                  className="font-mono text-xs"
                  placeholder="org.tier"
                  value={claimKey}
                  onChange={(e) => {
                    const nextEntries = [...claimEntries];
                    nextEntries[idx] = [e.target.value, claimVal];
                    onUpdate({ required_claims: Object.fromEntries(nextEntries) });
                  }}
                />
                <Input
                  aria-label={`Claim value ${idx + 1}`}
                  className="font-mono text-xs"
                  placeholder="enterprise"
                  value={
                    typeof claimVal === "string" ? claimVal : JSON.stringify(claimVal ?? "")
                  }
                  onChange={(e) => {
                    const nextEntries = [...claimEntries];
                    nextEntries[idx] = [claimKey, e.target.value];
                    onUpdate({ required_claims: Object.fromEntries(nextEntries) });
                  }}
                />
                <Button
                  type="button"
                  size="icon-sm"
                  variant="outline"
                  aria-label={`Remove claim ${claimKey || idx + 1}`}
                  onClick={() => {
                    const nextEntries = claimEntries.filter((_, i) => i !== idx);
                    onUpdate({
                      required_claims:
                        nextEntries.length > 0 ? Object.fromEntries(nextEntries) : undefined,
                    });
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
                  required_claims: {
                    ...requiredClaimsObj,
                    [`claim_${claimEntries.length + 1}`]: "",
                  },
                })
              }
            >
              <Plus className="size-3" aria-hidden="true" />
              <span>Add Required Claim</span>
            </Button>
          </div>

          <div className="grid grid-cols-1 gap-2.5 border-t pt-2.5 sm:grid-cols-2">
            <div className="grid gap-1">
              <Label className="text-[11px]">
                <span>OAuth2 Introspection URI (RFC 7662, optional)</span>
                <HelpTooltip fieldKey="introspection_uri" guidedMode={guidedMode} />
              </Label>
              <Input
                className="font-mono text-xs"
                placeholder="https://idp.internal/oauth2/introspect"
                value={String(config.introspection_uri ?? "")}
                onChange={(e) =>
                  onUpdate({ introspection_uri: e.target.value.trim() || undefined })
                }
              />
            </div>
            <div className="grid gap-1">
              <Label className="text-[11px]">Introspection Authorization Header</Label>
              <Input
                className="font-mono text-xs"
                placeholder="Basic ${alias.IDP_INTROSPECT_BASIC}"
                value={String(config.introspection_auth_header ?? "")}
                onChange={(e) =>
                  onUpdate({ introspection_auth_header: e.target.value.trim() || undefined })
                }
              />
            </div>
            <div className="grid gap-1">
              <Label className="text-[11px]">Invalid Token HTTP Status</Label>
              <Select
                value={String(config.invalid_token_status ?? 401)}
                onValueChange={(v) => onUpdate({ invalid_token_status: Number(v) })}
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="401">401 Unauthorized (Default)</SelectItem>
                  <SelectItem value="403">403 Forbidden (Strict)</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="grid gap-1">
              <Label className="text-[11px]">Introspection Cache TTL (secs)</Label>
              <Input
                type="number"
                min={1}
                className="font-mono text-xs"
                value={Number(config.introspection_cache_ttl_secs ?? 30)}
                onChange={(e) =>
                  onUpdate({
                    introspection_cache_ttl_secs: Number(e.target.value) || undefined,
                  })
                }
              />
            </div>
          </div>
        </div>
      )}

      {/* HTTP Basic Auth Credentials */}
      {caps.hasBasic && (
        <div className="flex flex-col gap-2.5 rounded-lg border bg-muted/20 p-3">
          <div className="flex items-center justify-between gap-2">
            <Label>
              <span>Basic Auth Credentials</span>
              <HelpTooltip fieldKey="basic_users" guidedMode={guidedMode} />
            </Label>
          </div>
          {basicUserEntries.length === 0 && (
            <p className="text-[11px] text-muted-foreground">
              No Basic Auth users configured yet. Add a username with a{" "}
              <code className="font-mono">sha256:...</code> password hash or{" "}
              <code className="font-mono">{"${alias.NAME}"}</code>.
            </p>
          )}
          {basicUserEntries.map(([username, secretVal], idx) => {
            const isAlreadyHashedOrAlias =
              secretVal.startsWith("sha256:") ||
              secretVal.startsWith("SHA256:") ||
              secretVal.startsWith("${alias.");
            return (
              <div key={idx} className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)_auto_auto] gap-2">
                <Input
                  aria-label={`Basic username ${idx + 1}`}
                  className="font-mono text-xs"
                  placeholder="svc_billing"
                  value={username}
                  onChange={(e) => {
                    const nextEntries = [...basicUserEntries];
                    nextEntries[idx] = [e.target.value, secretVal];
                    onUpdate({ basic_users: Object.fromEntries(nextEntries) });
                  }}
                />
                <Input
                  aria-label={`Basic password hash ${idx + 1}`}
                  className="font-mono text-xs"
                  placeholder="sha256:<hex> or ${alias.BASIC_HASH}"
                  value={String(secretVal ?? "")}
                  onChange={(e) => {
                    const nextEntries = [...basicUserEntries];
                    nextEntries[idx] = [username, e.target.value];
                    onUpdate({ basic_users: Object.fromEntries(nextEntries) });
                  }}
                />
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  className="h-9 px-2"
                  disabled={!secretVal.trim() || isAlreadyHashedOrAlias}
                  title="Compute SHA-256 digest of plaintext password locally"
                  onClick={() => {
                    void sha256HexBrowser(secretVal).then((digest) => {
                      if (!digest) return;
                      const nextEntries = [...basicUserEntries];
                      nextEntries[idx] = [username, digest];
                      onUpdate({ basic_users: Object.fromEntries(nextEntries) });
                    });
                  }}
                >
                  <KeyRound className="size-3" aria-hidden="true" />
                  <span>SHA-256</span>
                </Button>
                <Button
                  type="button"
                  size="icon-sm"
                  variant="outline"
                  className="size-9"
                  aria-label={`Remove basic user ${username || idx + 1}`}
                  onClick={() => {
                    const nextEntries = basicUserEntries.filter((_, i) => i !== idx);
                    onUpdate({ basic_users: Object.fromEntries(nextEntries) });
                  }}
                >
                  <X className="size-3.5" aria-hidden="true" />
                </Button>
              </div>
            );
          })}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Button
              type="button"
              size="xs"
              variant="outline"
              className="w-fit"
              onClick={() =>
                onUpdate({
                  basic_users: {
                    ...basicUsersObj,
                    [`service_${basicUserEntries.length + 1}`]: "",
                  },
                })
              }
            >
              <Plus className="size-3" aria-hidden="true" />
              <span>Add Basic User</span>
            </Button>
            <span className="text-[11px] text-muted-foreground">
              Type a plaintext password and click <strong>SHA-256</strong> to hash locally, or use{" "}
              <code className="font-mono">{"${alias.NAME}"}</code>.
            </span>
          </div>
        </div>
      )}

      {/* Primary IP Allowlist (CIDR) when IP auth method is active */}
      {caps.hasIp && (
        <div className="flex flex-col gap-1.5 rounded-lg border bg-muted/20 p-3">
          <Label>
            <span>Allowed Client IPs / CIDRs</span>
            <HelpTooltip fieldKey="allowed_ips" guidedMode={guidedMode} />
          </Label>
          <CommaListInput
            ariaLabel="Allowed Client IPs / CIDRs"
            values={allowedIps}
            placeholder="10.0.0.0/8, 192.168.1.50, 2001:db8::/32"
            onChangeValues={(next) => onUpdate({ allowed_ips: next })}
          />
          <p className="text-[11px] text-muted-foreground">
            Only matching IPv4/IPv6 addresses or CIDR blocks are authorized (others get HTTP 403).
            Enable <strong>Trust X-Forwarded-For</strong> in Stage 1 if behind a proxy/CDN.
          </p>
        </div>
      )}

      {/* Allowed App IDs (only when Lookup Mode is REGISTERED_APPS) */}
      {caps.usesLookupMode && lookupMode === "REGISTERED_APPS" && (
        <div className="grid gap-1.5">
          <Label>
            <span>Allowed App IDs</span>
            <HelpTooltip fieldKey="allowed_app_ids" guidedMode={guidedMode} />
          </Label>
          <CommaListInput
            ariaLabel="Allowed App IDs"
            values={allowedAppIds}
            placeholder={apps[0]?.id ? `e.g. ${apps[0].id}` : "app_1, app_2"}
            onChangeValues={(next) => onUpdate({ allowed_app_ids: next })}
          />
          {apps.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
              <span className="text-[11px] text-muted-foreground">Registered apps:</span>
              {apps.slice(0, 6).map((app) => {
                const selected = allowedAppIds.includes(app.id);
                return (
                  <button
                    key={app.id}
                    type="button"
                    onClick={() => toggleAllowedAppId(app.id)}
                    className={
                      selected
                        ? "rounded-md border border-indigo-300 bg-indigo-50 px-2 py-0.5 font-mono text-[11px] font-medium text-indigo-800 transition-colors hover:bg-indigo-100"
                        : "rounded-md border bg-background px-2 py-0.5 font-mono text-[11px] text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground"
                    }
                  >
                    {selected ? "✓ " : "+ "}
                    {app.name}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Optional extra IP CIDR restriction for non-IP auth methods */}
      {!caps.hasIp && (
        <div className="flex flex-col gap-2.5 rounded-lg border bg-muted/30 px-3 py-2.5">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
              <span>Restrict by Client IP / CIDR (optional)</span>
              <HelpTooltip fieldKey="allowed_ips" guidedMode={guidedMode} />
            </div>
            <Switch
              aria-label="Restrict by Client IP / CIDR"
              checked={showOptionalIpSection}
              onCheckedChange={(checked) => {
                setIpRestrictionEnabled(checked);
                if (!checked) {
                  onUpdate({ allowed_ips: undefined });
                }
              }}
            />
          </div>
          {showOptionalIpSection && (
            <CommaListInput
              ariaLabel="Optional Allowed Client IPs / CIDRs"
              values={allowedIps}
              placeholder="10.0.0.0/8, 203.0.113.25"
              onChangeValues={(next) =>
                onUpdate({ allowed_ips: next.length > 0 ? next : undefined })
              }
            />
          )}
        </div>
      )}
    </div>
  );
}

export function StageStructuredForm({
  stage,
  config,
  apps,
  guidedMode,
  onUpdate,
  onReplace,
}: StageStructuredFormProps) {
  if (stage === 1) {
    const denylist = Array.isArray(config.ip_denylist)
      ? config.ip_denylist.map(String).join(", ")
      : "";
    const allowlist = Array.isArray(config.ip_allowlist)
      ? config.ip_allowlist.map(String).join(", ")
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

        <div className="grid gap-1.5">
          <Label>
            <span>IP Whitelist / Allowlist (optional CIDR / IP — empty allows all)</span>
            <HelpTooltip fieldKey="ip_allowlist" guidedMode={guidedMode} />
          </Label>
          <Input
            className="font-mono text-xs"
            placeholder="10.0.0.0/8, 192.168.1.50"
            value={allowlist}
            onChange={(e) =>
              onUpdate({
                ip_allowlist: e.target.value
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
    return (
      <Stage3IdentifyAuthorizeForm
        config={config}
        apps={apps}
        guidedMode={guidedMode}
        onUpdate={onUpdate}
        onReplace={onReplace}
      />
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

        <div className="flex flex-col gap-2.5 rounded-lg border bg-muted/20 p-3">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
            <span>Parameter &amp; Payload Validation</span>
            <HelpTooltip fieldKey="request_validation" guidedMode={guidedMode} />
          </div>
          {(() => {
            const valObj =
              config.validation && typeof config.validation === "object" && !Array.isArray(config.validation)
                ? (config.validation as Record<string, unknown>)
                : {};
            const updateValidation = (patch: Record<string, unknown>) => {
              const next = { ...valObj, ...patch };
              const hasAny = Object.values(next).some((v) =>
                Array.isArray(v) ? v.length > 0 : v && typeof v === "object" ? Object.keys(v).length > 0 : Boolean(v)
              );
              onUpdate({ validation: hasAny ? next : undefined });
            };
            const toCsv = (v: unknown) => (Array.isArray(v) ? v.map(String).join(", ") : "");
            const fromCsv = (raw: string) =>
              raw
                .split(",")
                .map((s) => s.trim())
                .filter(Boolean);
            return (
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                <div className="grid gap-1">
                  <Label className="text-[11px]">Required Headers</Label>
                  <Input
                    className="font-mono text-xs"
                    placeholder="X-Tenant-Id, X-Idempotency-Key"
                    value={toCsv(valObj.required_headers)}
                    onChange={(e) => updateValidation({ required_headers: fromCsv(e.target.value) })}
                  />
                </div>
                <div className="grid gap-1">
                  <Label className="text-[11px]">Required Query Params</Label>
                  <Input
                    className="font-mono text-xs"
                    placeholder="limit, page"
                    value={toCsv(valObj.required_query)}
                    onChange={(e) => updateValidation({ required_query: fromCsv(e.target.value) })}
                  />
                </div>
                <div className="grid gap-1">
                  <Label className="text-[11px]">Allowed Content-Types</Label>
                  <Input
                    className="font-mono text-xs"
                    placeholder="application/json"
                    value={toCsv(valObj.body_allowed_content_types)}
                    onChange={(e) =>
                      updateValidation({ body_allowed_content_types: fromCsv(e.target.value) })
                    }
                  />
                </div>
                <div className="grid gap-1">
                  <Label className="text-[11px]">Required JSON Body Fields</Label>
                  <Input
                    className="font-mono text-xs"
                    placeholder="amount, customer.email"
                    value={toCsv(valObj.body_required_fields)}
                    onChange={(e) =>
                      updateValidation({ body_required_fields: fromCsv(e.target.value) })
                    }
                  />
                </div>
              </div>
            );
          })()}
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

        {(() => {
          const splitCfg =
            config.traffic_split && typeof config.traffic_split === "object"
              ? (config.traffic_split as {
                  sticky_by?: string;
                  sticky_header?: string;
                  splits?: Array<{
                    name: string;
                    weight: number;
                    upstreams: Array<{ url: string; weight: number }>;
                  }>;
                })
              : null;
          const sdCfg =
            config.service_discovery && typeof config.service_discovery === "object"
              ? (config.service_discovery as {
                  mode?: string;
                  service_host?: string;
                  service_port?: number;
                  health_check_path?: string;
                  refresh_interval_secs?: number;
                })
              : null;

          return (
            <div className="flex flex-col gap-3">
              <div className="flex flex-col gap-2.5 rounded-lg border bg-muted/20 p-3">
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                    <span>Weighted Traffic Splitting (Versions / Canary)</span>
                    <HelpTooltip fieldKey="traffic_split" guidedMode={guidedMode} />
                  </div>
                  <Switch
                    checked={Boolean(splitCfg)}
                    onCheckedChange={(checked) =>
                      onUpdate({
                        traffic_split: checked
                          ? {
                              sticky_by: "HEADER",
                              sticky_header: "X-Canary-Key",
                              splits: [
                                { name: "v1", weight: 80, upstreams: [{ url: DEFAULT_UPSTREAM_URL, weight: 1 }] },
                                { name: "v2", weight: 20, upstreams: [{ url: DEFAULT_UPSTREAM_URL, weight: 1 }] },
                              ],
                            }
                          : undefined,
                      })
                    }
                  />
                </div>
                {splitCfg && (
                  <div className="flex flex-col gap-2">
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      <div className="grid gap-1">
                        <Label className="text-[11px]">Sticky Key</Label>
                        <Select
                          value={String(splitCfg.sticky_by ?? "NONE")}
                          onValueChange={(v) =>
                            onUpdate({ traffic_split: { ...splitCfg, sticky_by: v } })
                          }
                        >
                          <SelectTrigger>
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="NONE">NONE (Round-Robin Weighted)</SelectItem>
                            <SelectItem value="HEADER">HEADER</SelectItem>
                            <SelectItem value="CONSUMER">CONSUMER</SelectItem>
                            <SelectItem value="IP">IP</SelectItem>
                          </SelectContent>
                        </Select>
                      </div>
                      {String(splitCfg.sticky_by ?? "NONE") === "HEADER" && (
                        <div className="grid gap-1">
                          <Label className="text-[11px]">Sticky Header Name</Label>
                          <Input
                            className="font-mono text-xs"
                            placeholder="X-Canary-Key"
                            value={String(splitCfg.sticky_header ?? "")}
                            onChange={(e) =>
                              onUpdate({
                                traffic_split: { ...splitCfg, sticky_header: e.target.value },
                              })
                            }
                          />
                        </div>
                      )}
                    </div>
                    {(splitCfg.splits ?? []).map((variant, idx) => (
                      <div key={idx} className="grid grid-cols-[84px_64px_1fr_auto] gap-2">
                        <Input
                          className="font-mono text-xs"
                          placeholder="v1"
                          value={variant.name}
                          onChange={(e) => {
                            const next = (splitCfg.splits ?? []).map((item, i) =>
                              i === idx ? { ...item, name: e.target.value } : item
                            );
                            onUpdate({ traffic_split: { ...splitCfg, splits: next } });
                          }}
                        />
                        <Input
                          type="number"
                          min={1}
                          className="font-mono text-xs"
                          value={variant.weight}
                          onChange={(e) => {
                            const next = (splitCfg.splits ?? []).map((item, i) =>
                              i === idx ? { ...item, weight: Number(e.target.value) } : item
                            );
                            onUpdate({ traffic_split: { ...splitCfg, splits: next } });
                          }}
                        />
                        <Input
                          className="font-mono text-xs"
                          placeholder={DEFAULT_UPSTREAM_URL}
                          value={variant.upstreams?.[0]?.url ?? ""}
                          onChange={(e) => {
                            const next = (splitCfg.splits ?? []).map((item, i) =>
                              i === idx
                                ? { ...item, upstreams: [{ url: e.target.value, weight: 1 }] }
                                : item
                            );
                            onUpdate({ traffic_split: { ...splitCfg, splits: next } });
                          }}
                        />
                        <Button
                          type="button"
                          size="icon-sm"
                          variant="outline"
                          disabled={(splitCfg.splits ?? []).length <= 1}
                          onClick={() =>
                            onUpdate({
                              traffic_split: {
                                ...splitCfg,
                                splits: (splitCfg.splits ?? []).filter((_, i) => i !== idx),
                              },
                            })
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
                          traffic_split: {
                            ...splitCfg,
                            splits: [
                              ...(splitCfg.splits ?? []),
                              {
                                name: `v${(splitCfg.splits ?? []).length + 1}`,
                                weight: 10,
                                upstreams: [{ url: DEFAULT_UPSTREAM_URL, weight: 1 }],
                              },
                            ],
                          },
                        })
                      }
                    >
                      <Plus className="size-3" aria-hidden="true" />
                      <span>Add Split Variant</span>
                    </Button>
                  </div>
                )}
              </div>

              <div className="flex flex-col gap-2.5 rounded-lg border bg-muted/20 p-3">
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                    <span>Service Discovery &amp; Active Health Check</span>
                    <HelpTooltip fieldKey="service_discovery" guidedMode={guidedMode} />
                  </div>
                  <Switch
                    checked={Boolean(sdCfg)}
                    onCheckedChange={(checked) =>
                      onUpdate({
                        service_discovery: checked
                          ? {
                              mode: "ACTIVE_HEALTH",
                              health_check_path: "/health",
                              refresh_interval_secs: 10,
                            }
                          : undefined,
                      })
                    }
                  />
                </div>
                {sdCfg && (
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                    <div className="grid gap-1">
                      <Label className="text-[11px]">Mode</Label>
                      <Select
                        value={String(sdCfg.mode ?? "ACTIVE_HEALTH")}
                        onValueChange={(v) =>
                          onUpdate({ service_discovery: { ...sdCfg, mode: v } })
                        }
                      >
                        <SelectTrigger>
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="ACTIVE_HEALTH">ACTIVE_HEALTH</SelectItem>
                          <SelectItem value="DNS_A">DNS_A</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                    {String(sdCfg.mode) === "DNS_A" && (
                      <>
                        <div className="grid gap-1">
                          <Label className="text-[11px]">Service Host</Label>
                          <Input
                            className="font-mono text-xs"
                            placeholder="orders.internal"
                            value={String(sdCfg.service_host ?? "")}
                            onChange={(e) =>
                              onUpdate({
                                service_discovery: { ...sdCfg, service_host: e.target.value },
                              })
                            }
                          />
                        </div>
                        <div className="grid gap-1">
                          <Label className="text-[11px]">Service Port</Label>
                          <Input
                            type="number"
                            className="font-mono text-xs"
                            value={Number(sdCfg.service_port ?? 8080)}
                            onChange={(e) =>
                              onUpdate({
                                service_discovery: {
                                  ...sdCfg,
                                  service_port: Number(e.target.value),
                                },
                              })
                            }
                          />
                        </div>
                      </>
                    )}
                    <div className="grid gap-1">
                      <Label className="text-[11px]">Health Path</Label>
                      <Input
                        className="font-mono text-xs"
                        placeholder="/health"
                        value={String(sdCfg.health_check_path ?? "/health")}
                        onChange={(e) =>
                          onUpdate({
                            service_discovery: { ...sdCfg, health_check_path: e.target.value },
                          })
                        }
                      />
                    </div>
                    <div className="grid gap-1">
                      <Label className="text-[11px]">Refresh (secs)</Label>
                      <Input
                        type="number"
                        min={1}
                        className="font-mono text-xs"
                        value={Number(sdCfg.refresh_interval_secs ?? 10)}
                        onChange={(e) =>
                          onUpdate({
                            service_discovery: {
                              ...sdCfg,
                              refresh_interval_secs: Number(e.target.value),
                            },
                          })
                        }
                      />
                    </div>
                  </div>
                )}
              </div>
            </div>
          );
        })()}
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
        ? (config.cache as {
            enabled?: boolean;
            ttl_secs?: number;
            vary_headers?: string[];
            respect_cache_control?: boolean;
          })
        : { enabled: false, ttl_secs: 30 };
    const throttleCfg =
      config.throttling && typeof config.throttling === "object"
        ? (config.throttling as {
            key_by?: string;
            soft_limit?: number;
            window_secs?: number;
            delay_ms?: number;
            max_delay_ms?: number;
          })
        : null;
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

        <div className="flex flex-col gap-2.5 rounded-lg border bg-muted/20 p-3">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
              <span>Adaptive Throttling (Slow Heavy Users)</span>
              <HelpTooltip fieldKey="throttling" guidedMode={guidedMode} />
            </div>
            <Switch
              checked={Boolean(throttleCfg)}
              onCheckedChange={(checked) =>
                onUpdate({
                  throttling: checked
                    ? {
                        key_by: "IP",
                        soft_limit: 60,
                        window_secs: 60,
                        delay_ms: 100,
                        max_delay_ms: 2000,
                      }
                    : undefined,
                })
              }
            />
          </div>
          {throttleCfg && (
            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-5">
              <div className="grid gap-1">
                <Label className="text-[11px]">Key By</Label>
                <Select
                  value={String(throttleCfg.key_by ?? "IP")}
                  onValueChange={(v) =>
                    onUpdate({ throttling: { ...throttleCfg, key_by: v } })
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
              <div className="grid gap-1">
                <Label className="text-[11px]">Soft Limit</Label>
                <Input
                  type="number"
                  min={1}
                  className="font-mono text-xs"
                  value={Number(throttleCfg.soft_limit ?? 60)}
                  onChange={(e) =>
                    onUpdate({
                      throttling: { ...throttleCfg, soft_limit: Number(e.target.value) },
                    })
                  }
                />
              </div>
              <div className="grid gap-1">
                <Label className="text-[11px]">Window (s)</Label>
                <Input
                  type="number"
                  min={1}
                  className="font-mono text-xs"
                  value={Number(throttleCfg.window_secs ?? 60)}
                  onChange={(e) =>
                    onUpdate({
                      throttling: { ...throttleCfg, window_secs: Number(e.target.value) },
                    })
                  }
                />
              </div>
              <div className="grid gap-1">
                <Label className="text-[11px]">Step Delay (ms)</Label>
                <Input
                  type="number"
                  min={1}
                  className="font-mono text-xs"
                  value={Number(throttleCfg.delay_ms ?? 100)}
                  onChange={(e) =>
                    onUpdate({
                      throttling: { ...throttleCfg, delay_ms: Number(e.target.value) },
                    })
                  }
                />
              </div>
              <div className="grid gap-1">
                <Label className="text-[11px]">Max Delay (ms)</Label>
                <Input
                  type="number"
                  min={1}
                  className="font-mono text-xs"
                  value={Number(throttleCfg.max_delay_ms ?? 2000)}
                  onChange={(e) =>
                    onUpdate({
                      throttling: { ...throttleCfg, max_delay_ms: Number(e.target.value) },
                    })
                  }
                />
              </div>
            </div>
          )}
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
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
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
            <div className="grid gap-1.5">
              <Label>Vary Headers (comma-separated)</Label>
              <Input
                className="font-mono text-xs"
                placeholder="Accept-Language, Accept-Encoding"
                value={Array.isArray(cacheCfg.vary_headers) ? cacheCfg.vary_headers.join(", ") : ""}
                onChange={(e) =>
                  onUpdate({
                    cache: {
                      ...cacheCfg,
                      vary_headers: e.target.value
                        .split(",")
                        .map((s) => s.trim())
                        .filter(Boolean),
                    },
                  })
                }
              />
            </div>
            <div className="flex items-center justify-between gap-3 rounded-lg border bg-muted/20 px-3 py-2 sm:col-span-2">
              <span className="text-xs text-foreground">
                Respect Cache-Control (bypass on no-cache / no-store)
              </span>
              <Switch
                checked={Boolean(cacheCfg.respect_cache_control)}
                onCheckedChange={(checked) =>
                  onUpdate({ cache: { ...cacheCfg, respect_cache_control: checked } })
                }
              />
            </div>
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
