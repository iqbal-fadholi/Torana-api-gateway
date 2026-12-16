export type PolicyScope = "GLOBAL" | "API" | "RESOURCE" | "METHOD";
export type HttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "OPTIONS" | "HEAD";
export type ApiProtocol = "REST" | "WEBSOCKET" | "GRAPHQL" | "GRPC";
export type PlainHttpAction = "REJECT_403" | "REDIRECT_308";
export type ConditionSource = "HEADER" | "QUERY" | "JWT_CLAIM";
export type ConditionOperator = "EQUALS" | "PREFIX" | "REGEX" | "EXISTS";
export type OutboundAuthType = "BEARER" | "API_KEY" | "BASIC" | "HEADER";

export interface RoutingConditionMatch {
  source: ConditionSource;
  key: string;
  operator?: ConditionOperator;
  value?: string;
}

export interface RoutingCondition {
  match?: RoutingConditionMatch;
  canary_percent?: number;
  upstreams: Array<{ url: string; weight: number }>;
}

export interface PathRewriteConfig {
  pattern: string;
  replacement: string;
}

export interface OutboundAuthConfig {
  auth_type?: OutboundAuthType;
  header_name?: string;
  value?: string;
  username?: string;
  password?: string;
}

export interface RetryPolicy {
  max_retries?: number;
  backoff_ms?: number;
  max_backoff_ms?: number;
  retry_on_statuses?: number[];
  retry_non_idempotent_with_header?: string;
}

export interface CircuitBreakerPolicy {
  failure_threshold: number;
  open_duration_ms: number;
  half_open_max_requests?: number;
}

export interface TrafficSplitVariant {
  name: string;
  weight: number;
  upstreams: Array<{ url: string; weight: number }>;
}

export interface TrafficSplitPolicy {
  sticky_by?: "NONE" | "HEADER" | "CONSUMER" | "IP";
  sticky_header?: string;
  splits: TrafficSplitVariant[];
}

export interface ServiceDiscoveryPolicy {
  mode: "DNS_A" | "ACTIVE_HEALTH";
  service_host?: string;
  service_port?: number;
  scheme?: "http" | "https";
  base_path?: string;
  health_check_path?: string;
  refresh_interval_secs?: number;
  health_timeout_ms?: number;
}

export interface MockRuleMatch {
  source: "HEADER" | "QUERY" | "JWT_CLAIM";
  key: string;
  operator?: "EQUALS" | "PREFIX" | "REGEX" | "EXISTS";
  value?: string;
}

export interface MockRule {
  match?: MockRuleMatch;
  status_code?: number;
  headers?: Record<string, string>;
  body?: unknown;
}

export interface CustomErrorTemplate {
  type?: string;
  title?: string;
  detail?: string;
}

export interface ParameterRule {
  param_type?: "string" | "integer" | "number" | "boolean";
  pattern?: string;
  enum_values?: string[];
  min?: number;
  max?: number;
}

export interface RequestValidationConfig {
  required_headers?: string[];
  required_query?: string[];
  header_params?: Record<string, ParameterRule>;
  query_params?: Record<string, ParameterRule>;
  path_params?: Record<string, ParameterRule>;
  body_allowed_content_types?: string[];
  body_required_fields?: string[];
}

export interface ThreatProtectionConfig {
  trust_x_forwarded_for: boolean;
  max_body_bytes: number;
  max_json_depth: number;
  global_rps_limit: number;
  ip_denylist: string[];
  ip_allowlist?: string[];
}

export interface ConfigSnapshot {
  version: number;
  checksum: string;
  generated_at: string;
  global_threat_protection: ThreatProtectionConfig;
  routes: RouteSpec[];
  applications: Record<
    string,
    {
      api_key_hashes: string[];
      api_key_entries?: Array<{
        hash: string;
        expires_at?: string | null;
      }>;
      plan_rate_limit_rpm?: number;
      plan_monthly_quota?: number;
    }
  >;
}

export interface RouteSpec {
  route_id: string;
  api_id: string;
  protocol?: ApiProtocol;
  method: HttpMethod;
  path_pattern: string;
  mock: {
    enabled: boolean;
    status_code?: number;
    headers?: Record<string, string>;
    body?: unknown;
    rules?: MockRule[];
  };
  effective_policy: {
    threat_protection?: ThreatProtectionConfig;
    transport: {
      require_https: boolean;
      on_plain_http?: PlainHttpAction;
    };
    identify_and_authorize?: {
      methods: Array<"API_KEY" | "JWT" | "OAUTH2" | "BASIC" | "IP">;
      lookup_mode: "REGISTERED_APPS" | "GLOBAL_APPS" | "DEFAULT_APP";
      api_key_header?: string;
      jwks_uri?: string;
      jwt_issuer?: string;
      jwt_audience?: string;
      introspection_uri?: string;
      introspection_auth_header?: string;
      introspection_cache_ttl_secs?: number;
      invalid_token_status?: 401 | 403;
      allowed_app_ids: string[];
      basic_users?: Record<string, string>;
      allowed_ips?: string[];
      required_scopes?: string[];
      required_claims?: Record<string, unknown>;
    };
    request_processing?: {
      set_headers?: Record<string, string>;
      strip_headers?: string[];
      set_query?: Record<string, string>;
      strip_query?: string[];
      validation?: RequestValidationConfig;
    };
    routing: {
      strategy: "STRAIGHT_THROUGH" | "LOAD_BALANCER" | "CONDITIONAL" | "DYNAMIC";
      algorithm?: "ROUND_ROBIN" | "WEIGHTED_ROUND_ROBIN" | "LEAST_CONN";
      connect_timeout_ms: number;
      read_timeout_ms: number;
      strip_prefix?: string;
      path_rewrite?: PathRewriteConfig;
      conditions?: RoutingCondition[];
      outbound_auth?: OutboundAuthConfig;
      retry?: RetryPolicy;
      circuit_breaker?: CircuitBreakerPolicy;
      traffic_split?: TrafficSplitPolicy;
      service_discovery?: ServiceDiscoveryPolicy;
      upstreams: Array<{ url: string; weight: number }>;
    };
    traffic_monitoring?: {
      rate_limits?: Array<{ key_by: "APPLICATION" | "IP" | "GLOBAL"; limit: number; window_secs: number }>;
      throttling?: {
        key_by: "APPLICATION" | "IP" | "GLOBAL";
        soft_limit: number;
        window_secs: number;
        delay_ms: number;
        max_delay_ms?: number;
      };
      cache?: {
        enabled: boolean;
        ttl_secs: number;
        vary_headers?: string[];
        respect_cache_control?: boolean;
      };
      log_invocation?: { enabled: boolean; mask_fields?: string[] };
    };
    response_processing?: {
      cors?: {
        allow_origins: string[];
        allow_methods: string[];
        allow_headers?: string[];
        max_age_secs?: number;
      };
      strip_headers?: string[];
      set_headers?: Record<string, string>;
      mask_response_body?: boolean;
      mask_fields?: string[];
    };
    error_handling: {
      format: "RFC7807";
      hide_upstream_details: boolean;
      custom_responses?: Record<string, CustomErrorTemplate>;
    };
  };
}

export type DiscardDraftTarget =
  | { kind: "GLOBAL_SECURITY" }
  | { kind: "ROUTE"; routeId: string }
  | { kind: "APPLICATION"; appId: string };
