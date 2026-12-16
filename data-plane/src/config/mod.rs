pub mod state;
pub mod sync;

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fmt;
use std::path::Path;
use std::str::FromStr;

/// Errors returned while loading, validating, or building runtime routing state
/// from a compiled [`ConfigSnapshot`].
#[derive(Debug, thiserror::Error)]
pub enum ConfigError {
    #[error("failed to read config snapshot file: {0}")]
    Io(#[from] std::io::Error),

    #[error("failed to parse config snapshot JSON: {0}")]
    Json(#[from] serde_json::Error),

    #[error("invalid config snapshot: {0}")]
    Validation(String),

    #[error(
        "failed to register route '{route_id}' ({method} {path_pattern}) in radix router: {source}"
    )]
    RouteInsert {
        route_id: String,
        method: HttpMethod,
        path_pattern: String,
        #[source]
        source: matchit::InsertError,
    },
}

/// Supported API protocol types in compiled route definitions.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
pub enum ApiProtocol {
    #[default]
    #[serde(rename = "REST")]
    Rest,
    #[serde(rename = "WEBSOCKET")]
    WebSocket,
    #[serde(rename = "GRAPHQL")]
    GraphQl,
    #[serde(rename = "GRPC")]
    Grpc,
}

/// Supported HTTP methods in compiled route definitions.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "UPPERCASE")]
pub enum HttpMethod {
    Get,
    Post,
    Put,
    Patch,
    Delete,
    Options,
    Head,
}

impl HttpMethod {
    /// Returns the canonical uppercase HTTP method name.
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Get => "GET",
            Self::Post => "POST",
            Self::Put => "PUT",
            Self::Patch => "PATCH",
            Self::Delete => "DELETE",
            Self::Options => "OPTIONS",
            Self::Head => "HEAD",
        }
    }

    /// Converts an [`http::Method`] into a supported [`HttpMethod`], if valid.
    pub fn from_http_method(method: &http::Method) -> Option<Self> {
        match *method {
            http::Method::GET => Some(Self::Get),
            http::Method::POST => Some(Self::Post),
            http::Method::PUT => Some(Self::Put),
            http::Method::PATCH => Some(Self::Patch),
            http::Method::DELETE => Some(Self::Delete),
            http::Method::OPTIONS => Some(Self::Options),
            http::Method::HEAD => Some(Self::Head),
            _ => None,
        }
    }
}

impl fmt::Display for HttpMethod {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

impl FromStr for HttpMethod {
    type Err = ConfigError;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        if s.eq_ignore_ascii_case("GET") {
            Ok(Self::Get)
        } else if s.eq_ignore_ascii_case("POST") {
            Ok(Self::Post)
        } else if s.eq_ignore_ascii_case("PUT") {
            Ok(Self::Put)
        } else if s.eq_ignore_ascii_case("PATCH") {
            Ok(Self::Patch)
        } else if s.eq_ignore_ascii_case("DELETE") {
            Ok(Self::Delete)
        } else if s.eq_ignore_ascii_case("OPTIONS") {
            Ok(Self::Options)
        } else if s.eq_ignore_ascii_case("HEAD") {
            Ok(Self::Head)
        } else {
            Err(ConfigError::Validation(format!(
                "unsupported HTTP method '{s}'"
            )))
        }
    }
}

/// Authentication methods supported by Stage 3 Identify & Authorize.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum AuthMethod {
    #[serde(rename = "API_KEY")]
    ApiKey,
    #[serde(rename = "JWT")]
    Jwt,
    #[serde(rename = "OAUTH2")]
    Oauth2,
    #[serde(rename = "BASIC")]
    Basic,
    #[serde(rename = "IP")]
    Ip,
}

/// Application lookup modes for Stage 3 Identify & Authorize.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
pub enum LookupMode {
    #[default]
    #[serde(rename = "REGISTERED_APPS")]
    RegisteredApps,
    #[serde(rename = "GLOBAL_APPS")]
    GlobalApps,
    #[serde(rename = "DEFAULT_APP")]
    DefaultApp,
}

/// Routing strategies supported by Stage 5 Routing.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum RoutingStrategy {
    #[serde(rename = "STRAIGHT_THROUGH")]
    StraightThrough,
    #[serde(rename = "LOAD_BALANCER")]
    LoadBalancer,
    #[serde(rename = "CONDITIONAL")]
    Conditional,
    #[serde(rename = "DYNAMIC")]
    Dynamic,
}

/// Load-balancing algorithms supported by Stage 5 Routing.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum LoadBalancerAlgorithm {
    #[serde(rename = "ROUND_ROBIN")]
    RoundRobin,
    #[serde(rename = "WEIGHTED_ROUND_ROBIN")]
    WeightedRoundRobin,
    #[serde(rename = "LEAST_CONN")]
    LeastConn,
}

/// Keying dimensions for distributed rate limiting.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum RateLimitKeyBy {
    #[serde(rename = "APPLICATION")]
    Application,
    #[serde(rename = "IP")]
    Ip,
    #[serde(rename = "GLOBAL")]
    Global,
}

/// Error response format supported by Stage 8 Error Handling.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
pub enum ErrorFormat {
    #[default]
    #[serde(rename = "RFC7807")]
    Rfc7807,
}

/// Compiled Control Plane -> Data Plane configuration snapshot matching
/// `shared/schemas/config-snapshot.schema.json`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ConfigSnapshot {
    pub version: u64,
    pub checksum: String,
    pub generated_at: String,
    pub global_threat_protection: GlobalThreatProtection,
    pub routes: Vec<RouteSpec>,
    pub applications: HashMap<String, ApplicationConfig>,
}

impl ConfigSnapshot {
    /// Parses and validates a [`ConfigSnapshot`] from a JSON string.
    pub fn from_json_str(raw: &str) -> Result<Self, ConfigError> {
        let snapshot: Self = serde_json::from_str(raw)?;
        snapshot.validate()?;
        Ok(snapshot)
    }

    /// Loads, parses, and validates a [`ConfigSnapshot`] from a JSON file on disk.
    pub fn from_file(path: impl AsRef<Path>) -> Result<Self, ConfigError> {
        let raw = std::fs::read_to_string(path)?;
        Self::from_json_str(&raw)
    }

    /// Validates schema invariants that serde types alone cannot enforce.
    pub fn validate(&self) -> Result<(), ConfigError> {
        if self.version < 1 {
            return Err(ConfigError::Validation(
                "snapshot version must be >= 1".to_string(),
            ));
        }

        if !is_valid_sha256_checksum(&self.checksum) {
            return Err(ConfigError::Validation(format!(
                "invalid checksum format '{}'; expected sha256:<64 hex chars>",
                self.checksum
            )));
        }

        if self.generated_at.trim().is_empty() {
            return Err(ConfigError::Validation(
                "generated_at must not be empty".to_string(),
            ));
        }

        self.global_threat_protection.validate()?;

        for route in &self.routes {
            route.validate()?;
        }

        for (app_id, app) in &self.applications {
            if app_id.trim().is_empty() {
                return Err(ConfigError::Validation(
                    "application id must not be empty".to_string(),
                ));
            }
            app.validate(app_id)?;
        }

        Ok(())
    }
}

fn is_valid_sha256_checksum(checksum: &str) -> bool {
    let Some(hex_part) = checksum.strip_prefix("sha256:") else {
        return false;
    };
    hex_part.len() == 64
        && hex_part
            .bytes()
            .all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct GlobalThreatProtection {
    pub trust_x_forwarded_for: bool,
    pub max_body_bytes: usize,
    pub max_json_depth: usize,
    pub global_rps_limit: u64,
    pub ip_denylist: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub ip_allowlist: Vec<String>,
}

impl GlobalThreatProtection {
    fn validate(&self) -> Result<(), ConfigError> {
        if self.max_body_bytes < 1024 {
            return Err(ConfigError::Validation(
                "global_threat_protection.max_body_bytes must be >= 1024".to_string(),
            ));
        }
        if self.max_json_depth < 1 {
            return Err(ConfigError::Validation(
                "global_threat_protection.max_json_depth must be >= 1".to_string(),
            ));
        }
        if self.global_rps_limit < 1 {
            return Err(ConfigError::Validation(
                "global_threat_protection.global_rps_limit must be >= 1".to_string(),
            ));
        }
        Ok(())
    }
}

impl Default for GlobalThreatProtection {
    fn default() -> Self {
        Self {
            trust_x_forwarded_for: false,
            max_body_bytes: 1_048_576,
            max_json_depth: 16,
            global_rps_limit: 5000,
            ip_denylist: Vec::new(),
            ip_allowlist: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RouteSpec {
    pub route_id: String,
    pub api_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub protocol: Option<ApiProtocol>,
    pub method: HttpMethod,
    pub path_pattern: String,
    pub mock: MockConfig,
    pub effective_policy: EffectivePolicy,
}

impl RouteSpec {
    /// Returns `true` when this route is configured for `WEBSOCKET` protocol.
    pub fn is_websocket(&self) -> bool {
        self.protocol == Some(ApiProtocol::WebSocket)
    }

    fn validate(&self) -> Result<(), ConfigError> {
        if self.route_id.trim().is_empty() {
            return Err(ConfigError::Validation(
                "route.route_id must not be empty".to_string(),
            ));
        }
        if self.api_id.trim().is_empty() {
            return Err(ConfigError::Validation(format!(
                "route '{}' api_id must not be empty",
                self.route_id
            )));
        }
        if !self.path_pattern.starts_with('/') {
            return Err(ConfigError::Validation(format!(
                "route '{}' path_pattern '{}' must start with '/'",
                self.route_id, self.path_pattern
            )));
        }
        if let Some(status_code) = self.mock.status_code {
            if !(100..=599).contains(&status_code) {
                return Err(ConfigError::Validation(format!(
                    "route '{}' mock.status_code {} must be in 100..=599",
                    self.route_id, status_code
                )));
            }
        }
        if let Some(rules) = &self.mock.rules {
            for (idx, rule) in rules.iter().enumerate() {
                if let Some(status_code) = rule.status_code {
                    if !(100..=599).contains(&status_code) {
                        return Err(ConfigError::Validation(format!(
                            "route '{}' mock.rules[{idx}].status_code {} must be in 100..=599",
                            self.route_id, status_code
                        )));
                    }
                }
                if let Some(m) = &rule.r#match {
                    validate_condition_match(
                        &self.route_id,
                        &format!("mock.rules[{idx}].match"),
                        m,
                    )?;
                }
            }
        }
        self.effective_policy.validate(&self.route_id)?;
        Ok(())
    }
}

/// Conditional API mocking rule evaluated in order against request headers,
/// query parameters, or JWT claims before falling back to top-level `mock`.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct MockRule {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub r#match: Option<RoutingConditionMatch>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub status_code: Option<u16>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub headers: Option<HashMap<String, String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub body: Option<serde_json::Value>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct MockConfig {
    pub enabled: bool,
    pub status_code: Option<u16>,
    pub headers: Option<HashMap<String, String>>,
    pub body: Option<serde_json::Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rules: Option<Vec<MockRule>>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct EffectivePolicy {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub threat_protection: Option<GlobalThreatProtection>,
    pub transport: TransportPolicy,
    pub identify_and_authorize: Option<IdentifyAndAuthorizePolicy>,
    pub request_processing: Option<RequestProcessingPolicy>,
    pub routing: RoutingPolicy,
    pub traffic_monitoring: Option<TrafficMonitoringPolicy>,
    pub response_processing: Option<ResponseProcessingPolicy>,
    pub error_handling: ErrorHandlingPolicy,
}

impl EffectivePolicy {
    fn validate(&self, route_id: &str) -> Result<(), ConfigError> {
        if let Some(tp) = &self.threat_protection {
            tp.validate().map_err(|err| {
                ConfigError::Validation(format!("route '{route_id}' threat_protection: {err}"))
            })?;
        }
        if let Some(auth) = &self.identify_and_authorize {
            auth.validate(route_id)?;
        }
        if let Some(rp) = &self.request_processing {
            rp.validate(route_id)?;
        }
        self.routing.validate(route_id)?;
        if let Some(tm) = &self.traffic_monitoring {
            tm.validate(route_id)?;
        }
        Ok(())
    }
}

/// Action taken by Stage 2 Transport when `require_https` is `true` and an
/// incoming request arrives over plain HTTP.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
pub enum PlainHttpAction {
    #[default]
    #[serde(rename = "REJECT_403")]
    Reject403,
    #[serde(rename = "REDIRECT_308")]
    Redirect308,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct TransportPolicy {
    pub require_https: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub on_plain_http: Option<PlainHttpAction>,
}

impl TransportPolicy {
    /// Returns the configured plain-HTTP enforcement action, defaulting to
    /// [`PlainHttpAction::Reject403`].
    pub fn plain_http_action(&self) -> PlainHttpAction {
        self.on_plain_http.unwrap_or_default()
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct IdentifyAndAuthorizePolicy {
    #[serde(default)]
    pub methods: Vec<AuthMethod>,
    #[serde(default)]
    pub lookup_mode: LookupMode,
    pub api_key_header: Option<String>,
    pub jwks_uri: Option<String>,
    #[serde(default)]
    pub jwt_issuer: Option<String>,
    #[serde(default)]
    pub jwt_audience: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub introspection_uri: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub introspection_auth_header: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub introspection_cache_ttl_secs: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub invalid_token_status: Option<u16>,
    #[serde(default)]
    pub allowed_app_ids: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub basic_users: Option<HashMap<String, String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub allowed_ips: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub required_scopes: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub required_claims: Option<HashMap<String, serde_json::Value>>,
}

impl IdentifyAndAuthorizePolicy {
    fn validate(&self, route_id: &str) -> Result<(), ConfigError> {
        if let Some(ttl) = self.introspection_cache_ttl_secs {
            if ttl < 1 {
                return Err(ConfigError::Validation(format!(
                    "route '{route_id}' identify_and_authorize.introspection_cache_ttl_secs must be >= 1"
                )));
            }
        }
        if let Some(status) = self.invalid_token_status {
            if status != 401 && status != 403 {
                return Err(ConfigError::Validation(format!(
                    "route '{route_id}' identify_and_authorize.invalid_token_status must be 401 or 403"
                )));
            }
        }
        Ok(())
    }
}

/// Allowed primitive value types for Stage 4 Parameter Validation.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ParamType {
    String,
    Integer,
    Number,
    Boolean,
}

/// Validation constraint applied to a header, query, or path parameter.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct ParameterRule {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub param_type: Option<ParamType>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pattern: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub enum_values: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub min: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max: Option<f64>,
}

impl ParameterRule {
    fn validate(&self, route_id: &str, scope: &str, name: &str) -> Result<(), ConfigError> {
        if let Some(pattern) = self.pattern.as_deref() {
            if !pattern.is_empty() {
                regex::Regex::new(pattern).map_err(|err| {
                    ConfigError::Validation(format!(
                        "route '{route_id}' request_processing.validation.{scope}.{name} invalid regex '{pattern}': {err}"
                    ))
                })?;
            }
        }
        if let (Some(min), Some(max)) = (self.min, self.max) {
            if min > max {
                return Err(ConfigError::Validation(format!(
                    "route '{route_id}' request_processing.validation.{scope}.{name} has min ({min}) > max ({max})"
                )));
            }
        }
        Ok(())
    }
}

/// Stage 4 Parameter & Payload Validation configuration.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct RequestValidationConfig {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub required_headers: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub required_query: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub header_params: Option<HashMap<String, ParameterRule>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub query_params: Option<HashMap<String, ParameterRule>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub path_params: Option<HashMap<String, ParameterRule>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub body_allowed_content_types: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub body_required_fields: Option<Vec<String>>,
}

impl RequestValidationConfig {
    fn validate(&self, route_id: &str) -> Result<(), ConfigError> {
        if let Some(map) = &self.header_params {
            for (name, rule) in map {
                rule.validate(route_id, "header_params", name)?;
            }
        }
        if let Some(map) = &self.query_params {
            for (name, rule) in map {
                rule.validate(route_id, "query_params", name)?;
            }
        }
        if let Some(map) = &self.path_params {
            for (name, rule) in map {
                rule.validate(route_id, "path_params", name)?;
            }
        }
        Ok(())
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct RequestProcessingPolicy {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub set_headers: Option<HashMap<String, String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub strip_headers: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub set_query: Option<HashMap<String, String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub strip_query: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub validation: Option<RequestValidationConfig>,
}

impl RequestProcessingPolicy {
    /// Returns `true` when any `set_query` or `strip_query` rule is configured.
    pub fn has_query_rules(&self) -> bool {
        self.set_query.as_ref().is_some_and(|m| !m.is_empty())
            || self.strip_query.as_ref().is_some_and(|v| !v.is_empty())
    }

    fn validate(&self, route_id: &str) -> Result<(), ConfigError> {
        if let Some(validation) = &self.validation {
            validation.validate(route_id)?;
        }
        Ok(())
    }
}

/// Matching source for Stage 5 Conditional Routing rules.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum ConditionSource {
    #[serde(rename = "HEADER")]
    Header,
    #[serde(rename = "QUERY")]
    Query,
    #[serde(rename = "JWT_CLAIM")]
    JwtClaim,
}

/// Matching operator for Stage 5 Conditional Routing rules.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
pub enum ConditionOperator {
    #[default]
    #[serde(rename = "EQUALS")]
    Equals,
    #[serde(rename = "PREFIX")]
    Prefix,
    #[serde(rename = "REGEX")]
    Regex,
    #[serde(rename = "EXISTS")]
    Exists,
}

/// Predicate matching a request header, query parameter, or JWT claim.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RoutingConditionMatch {
    pub source: ConditionSource,
    pub key: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub operator: Option<ConditionOperator>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub value: Option<String>,
}

/// Conditional / Canary routing rule targeting an alternate upstream pool.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RoutingCondition {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub r#match: Option<RoutingConditionMatch>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub canary_percent: Option<u8>,
    pub upstreams: Vec<UpstreamTarget>,
}

/// Regex path rewrite rule for Stage 5 Routing.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PathRewriteConfig {
    pub pattern: String,
    pub replacement: String,
}

/// Outbound upstream authentication type.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
pub enum OutboundAuthType {
    #[serde(rename = "BEARER")]
    Bearer,
    #[serde(rename = "API_KEY")]
    ApiKey,
    #[serde(rename = "BASIC")]
    Basic,
    #[default]
    #[serde(rename = "HEADER")]
    Header,
}

/// Outbound upstream credential injection config (resolved from `${alias.*}`).
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct OutboundAuthConfig {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub auth_type: Option<OutboundAuthType>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub header_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub value: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub username: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub password: Option<String>,
}

impl OutboundAuthConfig {
    /// Returns the effective outbound header name injected toward upstream.
    pub fn effective_header_name(&self) -> &str {
        if let Some(name) = self.header_name.as_deref() {
            let trimmed = name.trim();
            if !trimmed.is_empty() {
                return trimmed;
            }
        }
        match self.auth_type.unwrap_or_default() {
            OutboundAuthType::ApiKey => "X-API-Key",
            OutboundAuthType::Bearer | OutboundAuthType::Basic | OutboundAuthType::Header => {
                "Authorization"
            }
        }
    }
}

impl fmt::Debug for OutboundAuthConfig {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("OutboundAuthConfig")
            .field("auth_type", &self.auth_type)
            .field("header_name", &self.header_name)
            .field("value", &self.value.as_ref().map(|_| "[REDACTED]"))
            .field("username", &self.username)
            .field("password", &self.password.as_ref().map(|_| "[REDACTED]"))
            .finish()
    }
}

/// Automatic retry policy for idempotent requests on upstream failures.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct RetryPolicy {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_retries: Option<u8>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub backoff_ms: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_backoff_ms: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub retry_on_statuses: Option<Vec<u16>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub retry_non_idempotent_with_header: Option<String>,
}

impl RetryPolicy {
    /// Effective maximum retry attempts (`0..=15`, default `2`).
    pub fn effective_max_retries(&self) -> u8 {
        self.max_retries.unwrap_or(2).min(15)
    }

    /// Initial exponential backoff delay in milliseconds (default `50ms`).
    pub fn effective_backoff_ms(&self) -> u64 {
        self.backoff_ms.unwrap_or(50).max(1)
    }

    /// Maximum backoff cap in milliseconds (default `2000ms`).
    pub fn effective_max_backoff_ms(&self) -> u64 {
        self.max_backoff_ms
            .unwrap_or(2000)
            .max(self.effective_backoff_ms())
    }

    /// Returns `true` if `status` should trigger an automatic retry (defaults
    /// to `502`, `503`, `504`).
    pub fn matches_status(&self, status: u16) -> bool {
        match &self.retry_on_statuses {
            Some(list) if !list.is_empty() => list.contains(&status),
            _ => matches!(status, 502..=504),
        }
    }
}

/// Passive health-check & circuit-breaker configuration per upstream target.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CircuitBreakerPolicy {
    pub failure_threshold: u32,
    pub open_duration_ms: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub half_open_max_requests: Option<u32>,
}

impl CircuitBreakerPolicy {
    /// Maximum concurrent probe requests allowed in `HALF_OPEN` state.
    pub fn effective_half_open_max(&self) -> u32 {
        self.half_open_max_requests.unwrap_or(1).max(1)
    }
}

/// Stickiness key selector for Stage 5 Weighted Traffic Splitting.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
pub enum StickyKeyBy {
    #[default]
    #[serde(rename = "NONE")]
    None,
    #[serde(rename = "HEADER")]
    Header,
    #[serde(rename = "CONSUMER")]
    Consumer,
    #[serde(rename = "IP")]
    Ip,
}

/// One named version/variant target inside Stage 5 `routing.traffic_split`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TrafficSplitVariant {
    pub name: String,
    pub weight: u32,
    pub upstreams: Vec<UpstreamTarget>,
}

/// Stage 5 multi-version weighted Traffic Splitting configuration.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TrafficSplitPolicy {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sticky_by: Option<StickyKeyBy>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sticky_header: Option<String>,
    pub splits: Vec<TrafficSplitVariant>,
}

/// Mode for Stage 5 active Service Discovery.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum ServiceDiscoveryMode {
    #[serde(rename = "DNS_A")]
    DnsA,
    #[serde(rename = "ACTIVE_HEALTH")]
    ActiveHealth,
}

/// Stage 5 Service Discovery & Active HTTP Health Check configuration.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ServiceDiscoveryPolicy {
    pub mode: ServiceDiscoveryMode,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub service_host: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub service_port: Option<u16>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scheme: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub health_check_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub refresh_interval_secs: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub health_timeout_ms: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RoutingPolicy {
    pub strategy: RoutingStrategy,
    pub algorithm: Option<LoadBalancerAlgorithm>,
    pub connect_timeout_ms: u64,
    pub read_timeout_ms: u64,
    pub strip_prefix: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub path_rewrite: Option<PathRewriteConfig>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub conditions: Option<Vec<RoutingCondition>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub outbound_auth: Option<OutboundAuthConfig>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub retry: Option<RetryPolicy>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub circuit_breaker: Option<CircuitBreakerPolicy>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub traffic_split: Option<TrafficSplitPolicy>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub service_discovery: Option<ServiceDiscoveryPolicy>,
    pub upstreams: Vec<UpstreamTarget>,
}

impl Default for RoutingPolicy {
    fn default() -> Self {
        Self {
            strategy: RoutingStrategy::StraightThrough,
            algorithm: None,
            connect_timeout_ms: 2000,
            read_timeout_ms: 5000,
            strip_prefix: None,
            path_rewrite: None,
            conditions: None,
            outbound_auth: None,
            retry: None,
            circuit_breaker: None,
            traffic_split: None,
            service_discovery: None,
            upstreams: Vec::new(),
        }
    }
}

impl RoutingPolicy {
    fn validate(&self, route_id: &str) -> Result<(), ConfigError> {
        if self.connect_timeout_ms < 100 {
            return Err(ConfigError::Validation(format!(
                "route '{route_id}' routing.connect_timeout_ms must be >= 100"
            )));
        }
        if self.read_timeout_ms < 100 {
            return Err(ConfigError::Validation(format!(
                "route '{route_id}' routing.read_timeout_ms must be >= 100"
            )));
        }
        if self.upstreams.is_empty() {
            return Err(ConfigError::Validation(format!(
                "route '{route_id}' routing.upstreams must have at least 1 upstream"
            )));
        }
        for upstream in &self.upstreams {
            validate_upstream_target(route_id, upstream)?;
        }
        if let Some(pr) = &self.path_rewrite {
            if pr.pattern.trim().is_empty() {
                return Err(ConfigError::Validation(format!(
                    "route '{route_id}' routing.path_rewrite.pattern must not be empty"
                )));
            }
            if let Err(err) = regex::Regex::new(&pr.pattern) {
                return Err(ConfigError::Validation(format!(
                    "route '{route_id}' routing.path_rewrite.pattern is invalid regex: {err}"
                )));
            }
        }
        if let Some(conditions) = &self.conditions {
            for (idx, cond) in conditions.iter().enumerate() {
                if cond.upstreams.is_empty() {
                    return Err(ConfigError::Validation(format!(
                        "route '{route_id}' routing.conditions[{idx}].upstreams must not be empty"
                    )));
                }
                for upstream in &cond.upstreams {
                    validate_upstream_target(route_id, upstream)?;
                }
                if let Some(pct) = cond.canary_percent {
                    if !(1..=100).contains(&pct) {
                        return Err(ConfigError::Validation(format!(
                            "route '{route_id}' routing.conditions[{idx}].canary_percent must be in 1..=100"
                        )));
                    }
                }
                if let Some(m) = &cond.r#match {
                    validate_condition_match(
                        route_id,
                        &format!("routing.conditions[{idx}].match"),
                        m,
                    )?;
                }
            }
        }
        if let Some(retry) = &self.retry {
            if let Some(max) = retry.max_retries {
                if max > 15 {
                    return Err(ConfigError::Validation(format!(
                        "route '{route_id}' routing.retry.max_retries must be <= 15"
                    )));
                }
            }
            if let Some(backoff) = retry.backoff_ms {
                if backoff < 1 {
                    return Err(ConfigError::Validation(format!(
                        "route '{route_id}' routing.retry.backoff_ms must be >= 1"
                    )));
                }
            }
            if let Some(max_backoff) = retry.max_backoff_ms {
                if max_backoff < 1 {
                    return Err(ConfigError::Validation(format!(
                        "route '{route_id}' routing.retry.max_backoff_ms must be >= 1"
                    )));
                }
            }
            if let Some(statuses) = &retry.retry_on_statuses {
                for &status in statuses {
                    if !(500..=599).contains(&status) {
                        return Err(ConfigError::Validation(format!(
                            "route '{route_id}' routing.retry.retry_on_statuses entry {status} must be 500..=599"
                        )));
                    }
                }
            }
        }
        if let Some(cb) = &self.circuit_breaker {
            if cb.failure_threshold < 1 {
                return Err(ConfigError::Validation(format!(
                    "route '{route_id}' routing.circuit_breaker.failure_threshold must be >= 1"
                )));
            }
            if cb.open_duration_ms < 100 {
                return Err(ConfigError::Validation(format!(
                    "route '{route_id}' routing.circuit_breaker.open_duration_ms must be >= 100"
                )));
            }
            if let Some(half_open) = cb.half_open_max_requests {
                if half_open < 1 {
                    return Err(ConfigError::Validation(format!(
                        "route '{route_id}' routing.circuit_breaker.half_open_max_requests must be >= 1"
                    )));
                }
            }
        }
        if let Some(split) = &self.traffic_split {
            if split.splits.is_empty() {
                return Err(ConfigError::Validation(format!(
                    "route '{route_id}' routing.traffic_split.splits must not be empty"
                )));
            }
            for (idx, variant) in split.splits.iter().enumerate() {
                if variant.name.trim().is_empty() {
                    return Err(ConfigError::Validation(format!(
                        "route '{route_id}' routing.traffic_split.splits[{idx}].name must not be empty"
                    )));
                }
                if variant.weight < 1 {
                    return Err(ConfigError::Validation(format!(
                        "route '{route_id}' routing.traffic_split.splits[{idx}].weight must be >= 1"
                    )));
                }
                if variant.upstreams.is_empty() {
                    return Err(ConfigError::Validation(format!(
                        "route '{route_id}' routing.traffic_split.splits[{idx}].upstreams must not be empty"
                    )));
                }
                for upstream in &variant.upstreams {
                    validate_upstream_target(route_id, upstream)?;
                }
            }
        }
        if let Some(sd) = &self.service_discovery {
            if sd.mode == ServiceDiscoveryMode::DnsA
                && sd
                    .service_host
                    .as_deref()
                    .is_none_or(|h| h.trim().is_empty())
            {
                return Err(ConfigError::Validation(format!(
                    "route '{route_id}' routing.service_discovery.service_host is required for DNS_A mode"
                )));
            }
            if let Some(interval) = sd.refresh_interval_secs {
                if interval < 1 {
                    return Err(ConfigError::Validation(format!(
                        "route '{route_id}' routing.service_discovery.refresh_interval_secs must be >= 1"
                    )));
                }
            }
            if let Some(timeout) = sd.health_timeout_ms {
                if timeout < 100 {
                    return Err(ConfigError::Validation(format!(
                        "route '{route_id}' routing.service_discovery.health_timeout_ms must be >= 100"
                    )));
                }
            }
        }
        Ok(())
    }
}

fn validate_upstream_target(route_id: &str, upstream: &UpstreamTarget) -> Result<(), ConfigError> {
    if upstream.url.trim().is_empty() {
        return Err(ConfigError::Validation(format!(
            "route '{route_id}' upstream url must not be empty"
        )));
    }
    if upstream.weight < 1 {
        return Err(ConfigError::Validation(format!(
            "route '{route_id}' upstream '{}' weight must be >= 1",
            upstream.url
        )));
    }
    Ok(())
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct UpstreamTarget {
    pub url: String,
    pub weight: u32,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct TrafficMonitoringPolicy {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rate_limits: Option<Vec<RateLimitRule>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub throttling: Option<ThrottlingPolicy>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cache: Option<CachePolicy>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub log_invocation: Option<LogInvocationPolicy>,
}

impl TrafficMonitoringPolicy {
    fn validate(&self, route_id: &str) -> Result<(), ConfigError> {
        if let Some(rules) = &self.rate_limits {
            for rule in rules {
                if rule.limit < 1 {
                    return Err(ConfigError::Validation(format!(
                        "route '{route_id}' rate_limit.limit must be >= 1"
                    )));
                }
                if rule.window_secs < 1 {
                    return Err(ConfigError::Validation(format!(
                        "route '{route_id}' rate_limit.window_secs must be >= 1"
                    )));
                }
            }
        }
        if let Some(throttle) = &self.throttling {
            if throttle.soft_limit < 1 {
                return Err(ConfigError::Validation(format!(
                    "route '{route_id}' throttling.soft_limit must be >= 1"
                )));
            }
            if throttle.window_secs < 1 {
                return Err(ConfigError::Validation(format!(
                    "route '{route_id}' throttling.window_secs must be >= 1"
                )));
            }
            if throttle.delay_ms < 1 {
                return Err(ConfigError::Validation(format!(
                    "route '{route_id}' throttling.delay_ms must be >= 1"
                )));
            }
            if let Some(max_delay) = throttle.max_delay_ms {
                if max_delay < throttle.delay_ms {
                    return Err(ConfigError::Validation(format!(
                        "route '{route_id}' throttling.max_delay_ms ({max_delay}) must be >= delay_ms ({})",
                        throttle.delay_ms
                    )));
                }
            }
        }
        Ok(())
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RateLimitRule {
    pub key_by: RateLimitKeyBy,
    pub limit: u64,
    pub window_secs: u64,
}

/// Stage 6 Adaptive Throttling policy that progressively delays heavy callers
/// rather than immediately rejecting them.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ThrottlingPolicy {
    pub key_by: RateLimitKeyBy,
    pub soft_limit: u64,
    pub window_secs: u64,
    pub delay_ms: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_delay_ms: Option<u64>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct CachePolicy {
    pub enabled: bool,
    pub ttl_secs: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub vary_headers: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub respect_cache_control: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LogInvocationPolicy {
    pub enabled: bool,
    pub mask_fields: Option<Vec<String>>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct ResponseProcessingPolicy {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cors: Option<CorsPolicy>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub strip_headers: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub set_headers: Option<HashMap<String, String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mask_response_body: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mask_fields: Option<Vec<String>>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct CorsPolicy {
    #[serde(default)]
    pub allow_origins: Vec<String>,
    #[serde(default)]
    pub allow_methods: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub allow_headers: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_age_secs: Option<u64>,
}

/// Custom Stage 8 RFC 7807 error template per status code (or `"default"`).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct CustomErrorTemplate {
    #[serde(rename = "type", default, skip_serializing_if = "Option::is_none")]
    pub problem_type: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ErrorHandlingPolicy {
    pub format: ErrorFormat,
    pub hide_upstream_details: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub custom_responses: Option<HashMap<String, CustomErrorTemplate>>,
}

impl Default for ErrorHandlingPolicy {
    fn default() -> Self {
        Self {
            format: ErrorFormat::Rfc7807,
            hide_upstream_details: true,
            custom_responses: None,
        }
    }
}

fn validate_condition_match(
    route_id: &str,
    field_prefix: &str,
    m: &RoutingConditionMatch,
) -> Result<(), ConfigError> {
    if m.key.trim().is_empty() {
        return Err(ConfigError::Validation(format!(
            "route '{route_id}' {field_prefix}.key must not be empty"
        )));
    }
    if m.operator == Some(ConditionOperator::Regex) {
        let pattern = m.value.as_deref().ok_or_else(|| {
            ConfigError::Validation(format!(
                "route '{route_id}' {field_prefix}.value is required for REGEX operator"
            ))
        })?;
        if let Err(err) = regex::Regex::new(pattern) {
            return Err(ConfigError::Validation(format!(
                "route '{route_id}' {field_prefix}.value is invalid regex: {err}"
            )));
        }
    }
    Ok(())
}

/// Individual hashed API key entry supporting optional grace-period expiration.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct ApiKeyEntry {
    pub hash: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expires_at: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct ApplicationConfig {
    pub api_key_hashes: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub api_key_entries: Option<Vec<ApiKeyEntry>>,
    pub plan_rate_limit_rpm: Option<u64>,
    pub plan_monthly_quota: Option<u64>,
}

impl ApplicationConfig {
    fn validate(&self, app_id: &str) -> Result<(), ConfigError> {
        if let Some(rpm) = self.plan_rate_limit_rpm {
            if rpm < 1 {
                return Err(ConfigError::Validation(format!(
                    "application '{app_id}' plan_rate_limit_rpm must be >= 1"
                )));
            }
        }
        if let Some(quota) = self.plan_monthly_quota {
            if quota < 1 {
                return Err(ConfigError::Validation(format!(
                    "application '{app_id}' plan_monthly_quota must be >= 1"
                )));
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SAMPLE_SNAPSHOT: &str = include_str!("../../../shared/schemas/sample-snapshot.json");

    #[test]
    fn parses_and_validates_sample_snapshot() {
        let snapshot =
            ConfigSnapshot::from_json_str(SAMPLE_SNAPSHOT).expect("sample snapshot should parse");
        assert_eq!(snapshot.version, 1);
        assert_eq!(snapshot.routes.len(), 1);
        assert_eq!(snapshot.routes[0].route_id, "rt_echo_get");
        assert_eq!(snapshot.routes[0].method, HttpMethod::Get);
        assert_eq!(snapshot.routes[0].path_pattern, "/v1/echo/{item_id}");
        assert_eq!(
            snapshot.routes[0].effective_policy.routing.strategy,
            RoutingStrategy::StraightThrough
        );
        assert_eq!(
            snapshot.routes[0].effective_policy.error_handling.format,
            ErrorFormat::Rfc7807
        );
    }

    #[test]
    fn parses_full_knowledge_base_snapshot_with_all_stages() {
        let raw = r#"{
          "version": 42,
          "checksum": "sha256:9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08",
          "generated_at": "2026-12-03T08:00:00Z",
          "global_threat_protection": {
            "trust_x_forwarded_for": true,
            "max_body_bytes": 1048576,
            "max_json_depth": 16,
            "global_rps_limit": 5000,
            "ip_denylist": ["203.0.113.45"]
          },
          "routes": [
            {
              "route_id": "rt_orders_create",
              "api_id": "api_orders_v1",
              "method": "POST",
              "path_pattern": "/v1/orders/{order_id}",
              "mock": { "enabled": false },
              "effective_policy": {
                "transport": { "require_https": true },
                "identify_and_authorize": {
                  "methods": ["API_KEY", "JWT"],
                  "lookup_mode": "REGISTERED_APPS",
                  "api_key_header": "X-API-Key",
                  "jwks_uri": "https://auth.internal/.well-known/jwks.json",
                  "allowed_app_ids": ["app_mobile_id"]
                },
                "request_processing": {
                  "set_headers": { "X-Consumer-Id": "${auth.application_id}" },
                  "strip_headers": ["X-Internal-Debug"]
                },
                "routing": {
                  "strategy": "LOAD_BALANCER",
                  "algorithm": "ROUND_ROBIN",
                  "connect_timeout_ms": 2000,
                  "read_timeout_ms": 10000,
                  "upstreams": [
                    { "url": "http://orders-svc-1:8080", "weight": 1 },
                    { "url": "http://orders-svc-2:8080", "weight": 2 }
                  ],
                  "strip_prefix": "/v1"
                },
                "traffic_monitoring": {
                  "rate_limits": [
                    { "key_by": "APPLICATION", "limit": 120, "window_secs": 60 }
                  ],
                  "cache": { "enabled": false, "ttl_secs": 0 },
                  "log_invocation": { "enabled": true, "mask_fields": ["card_number"] }
                },
                "response_processing": {
                  "cors": {
                    "allow_origins": ["https://app.example.com"],
                    "allow_methods": ["GET", "POST", "OPTIONS"]
                  },
                  "strip_headers": ["Server", "X-Powered-By"]
                },
                "error_handling": {
                  "format": "RFC7807",
                  "hide_upstream_details": true
                }
              }
            }
          ],
          "applications": {
            "app_mobile_id": {
              "api_key_hashes": ["sha256:abc"],
              "plan_rate_limit_rpm": 300,
              "plan_monthly_quota": 100000
            }
          }
        }"#;

        let snapshot = ConfigSnapshot::from_json_str(raw).expect("full snapshot should parse");
        assert_eq!(snapshot.version, 42);
        let route = &snapshot.routes[0];
        let auth = route
            .effective_policy
            .identify_and_authorize
            .as_ref()
            .expect("auth policy present");
        assert_eq!(auth.methods, vec![AuthMethod::ApiKey, AuthMethod::Jwt]);
        assert_eq!(auth.lookup_mode, LookupMode::RegisteredApps);
        assert_eq!(
            route.effective_policy.routing.algorithm,
            Some(LoadBalancerAlgorithm::RoundRobin)
        );
    }

    #[test]
    fn rejects_invalid_checksum_and_empty_upstreams() {
        let bad_checksum = SAMPLE_SNAPSHOT.replace(
            "sha256:0000000000000000000000000000000000000000000000000000000000000000",
            "sha256:not-hex",
        );
        assert!(matches!(
            ConfigSnapshot::from_json_str(&bad_checksum),
            Err(ConfigError::Validation(_))
        ));

        let empty_upstreams =
            SAMPLE_SNAPSHOT.replace(r#"[{ "url": "http://127.0.0.1:9000", "weight": 1 }]"#, "[]");
        assert!(matches!(
            ConfigSnapshot::from_json_str(&empty_upstreams),
            Err(ConfigError::Validation(_))
        ));
    }

    #[test]
    fn rejects_unknown_top_level_field_and_invalid_method() {
        let extra_field = SAMPLE_SNAPSHOT.replacen(
            r#""version": 1,"#,
            r#""version": 1, "unexpected": true,"#,
            1,
        );
        assert!(matches!(
            ConfigSnapshot::from_json_str(&extra_field),
            Err(ConfigError::Json(_))
        ));

        let bad_method = SAMPLE_SNAPSHOT.replacen(r#""method": "GET""#, r#""method": "TRACE""#, 1);
        assert!(matches!(
            ConfigSnapshot::from_json_str(&bad_method),
            Err(ConfigError::Json(_))
        ));
    }

    #[test]
    fn transport_on_plain_http_defaults_safely_and_parses_redirect_308() {
        let m1_snapshot = ConfigSnapshot::from_json_str(SAMPLE_SNAPSHOT).expect("M1 snapshot");
        assert_eq!(
            m1_snapshot.routes[0]
                .effective_policy
                .transport
                .on_plain_http,
            None
        );
        assert_eq!(
            m1_snapshot.routes[0]
                .effective_policy
                .transport
                .plain_http_action(),
            PlainHttpAction::Reject403
        );

        let with_redirect = SAMPLE_SNAPSHOT.replacen(
            r#""transport": { "require_https": false }"#,
            r#""transport": { "require_https": true, "on_plain_http": "REDIRECT_308" }"#,
            1,
        );
        let parsed = ConfigSnapshot::from_json_str(&with_redirect).expect("Phase 2 transport");
        assert!(parsed.routes[0].effective_policy.transport.require_https);
        assert_eq!(
            parsed.routes[0].effective_policy.transport.on_plain_http,
            Some(PlainHttpAction::Redirect308)
        );
        assert_eq!(
            parsed.routes[0]
                .effective_policy
                .transport
                .plain_http_action(),
            PlainHttpAction::Redirect308
        );
    }
}
