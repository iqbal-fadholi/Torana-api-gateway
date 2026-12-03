pub mod state;
pub mod sync;

use serde::{Deserialize, Serialize};
use std::collections::HashMap;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ConfigSnapshot {
    pub version: u64,
    pub checksum: String,
    pub generated_at: String,
    pub global_threat_protection: GlobalThreatProtection,
    pub routes: Vec<RouteSpec>,
    pub applications: HashMap<String, ApplicationConfig>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GlobalThreatProtection {
    pub trust_x_forwarded_for: bool,
    pub max_body_bytes: usize,
    pub max_json_depth: usize,
    pub global_rps_limit: u64,
    pub ip_denylist: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RouteSpec {
    pub route_id: String,
    pub api_id: String,
    pub method: String,
    pub path_pattern: String,
    pub mock: MockConfig,
    pub effective_policy: EffectivePolicy,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MockConfig {
    pub enabled: bool,
    pub status_code: Option<u16>,
    pub headers: Option<HashMap<String, String>>,
    pub body: Option<serde_json::Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EffectivePolicy {
    pub transport: TransportPolicy,
    pub identify_and_authorize: Option<IdentifyAndAuthorizePolicy>,
    pub request_processing: Option<RequestProcessingPolicy>,
    pub routing: RoutingPolicy,
    pub traffic_monitoring: Option<TrafficMonitoringPolicy>,
    pub response_processing: Option<ResponseProcessingPolicy>,
    pub error_handling: ErrorHandlingPolicy,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TransportPolicy {
    pub require_https: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct IdentifyAndAuthorizePolicy {
    pub methods: Vec<String>,
    pub lookup_mode: String,
    pub api_key_header: Option<String>,
    pub jwks_uri: Option<String>,
    pub allowed_app_ids: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RequestProcessingPolicy {
    pub set_headers: Option<HashMap<String, String>>,
    pub strip_headers: Option<Vec<String>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RoutingPolicy {
    pub strategy: String,
    pub algorithm: Option<String>,
    pub connect_timeout_ms: u64,
    pub read_timeout_ms: u64,
    pub strip_prefix: Option<String>,
    pub upstreams: Vec<UpstreamTarget>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpstreamTarget {
    pub url: String,
    pub weight: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TrafficMonitoringPolicy {
    pub rate_limits: Option<Vec<RateLimitRule>>,
    pub cache: Option<CachePolicy>,
    pub log_invocation: Option<LogInvocationPolicy>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RateLimitRule {
    pub key_by: String,
    pub limit: u64,
    pub window_secs: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CachePolicy {
    pub enabled: bool,
    pub ttl_secs: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LogInvocationPolicy {
    pub enabled: bool,
    pub mask_fields: Option<Vec<String>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ResponseProcessingPolicy {
    pub cors: Option<CorsPolicy>,
    pub strip_headers: Option<Vec<String>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CorsPolicy {
    pub allow_origins: Vec<String>,
    pub allow_methods: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ErrorHandlingPolicy {
    pub format: String,
    pub hide_upstream_details: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ApplicationConfig {
    pub api_key_hashes: Vec<String>,
    pub plan_rate_limit_rpm: Option<u64>,
    pub plan_monthly_quota: Option<u64>,
}
