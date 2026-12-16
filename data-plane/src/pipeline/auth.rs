use crate::config::{ApplicationConfig, AuthMethod, IdentifyAndAuthorizePolicy, LookupMode};
use crate::pipeline::error_handler::ProblemSpec;
use crate::pipeline::threat_guard::is_ip_in_cidrs;
use arc_swap::ArcSwap;
use base64::Engine;
use jsonwebtoken::jwk::JwkSet;
use jsonwebtoken::{decode, decode_header, Algorithm, DecodingKey, Validation};
use pingora::http::RequestHeader;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::borrow::Cow;
use std::collections::{HashMap, HashSet};
use std::fmt::Write as _;
use std::net::IpAddr;
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use subtle::ConstantTimeEq;
use tokio::sync::Mutex;

const DEFAULT_API_KEY_HEADER: &str = "X-API-Key";
const DEFAULT_JWKS_TTL_SECS: u64 = 300;
const DEFAULT_JWKS_TIMEOUT_SECS: u64 = 5;

/// Authenticated consumer identity resolved by Stage 3 Identify & Authorize.
#[derive(Debug, Clone, PartialEq)]
pub struct AuthIdentity {
    pub application_id: String,
    pub consumer_name: String,
    pub method: AuthMethod,
    pub jwt_claims: HashMap<String, serde_json::Value>,
}

/// Errors returned by Stage 3 Identify & Authorize.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AuthError {
    MissingCredentials,
    InvalidCredentials,
    ForbiddenApp,
    IpNotAllowed,
    InsufficientScope,
    JwksUnavailable,
}

impl AuthError {
    /// Maps this Stage 3 error to a sanitized Stage 8 [`ProblemSpec`].
    pub fn problem_spec(&self) -> ProblemSpec {
        match self {
            Self::MissingCredentials => ProblemSpec::for_status(401),
            Self::InvalidCredentials => ProblemSpec {
                status: 401,
                problem_type: Cow::Borrowed(
                    "https://custom-api-gateway.internal/errors/invalid-credentials",
                ),
                title: Cow::Borrowed("Unauthorized"),
                detail: Cow::Borrowed("Provided authentication credentials are invalid or expired"),
            },
            Self::ForbiddenApp => ProblemSpec {
                status: 403,
                problem_type: Cow::Borrowed(
                    "https://custom-api-gateway.internal/errors/forbidden-application",
                ),
                title: Cow::Borrowed("Forbidden"),
                detail: Cow::Borrowed("Application is not authorized to access this API route"),
            },
            Self::IpNotAllowed => ProblemSpec {
                status: 403,
                problem_type: Cow::Borrowed(
                    "https://custom-api-gateway.internal/errors/ip-not-allowed",
                ),
                title: Cow::Borrowed("Forbidden"),
                detail: Cow::Borrowed("Client IP address is not in the route allowlist"),
            },
            Self::InsufficientScope => ProblemSpec {
                status: 403,
                problem_type: Cow::Borrowed(
                    "https://custom-api-gateway.internal/errors/insufficient-scope",
                ),
                title: Cow::Borrowed("Forbidden"),
                detail: Cow::Borrowed("Token lacks required scopes or claims for this route"),
            },
            Self::JwksUnavailable => ProblemSpec {
                status: 502,
                problem_type: Cow::Borrowed(
                    "https://custom-api-gateway.internal/errors/jwks-unavailable",
                ),
                title: Cow::Borrowed("Bad Gateway"),
                detail: Cow::Borrowed("Unable to retrieve identity provider signing keys"),
            },
        }
    }

    /// Maps this Stage 3 error to a sanitized [`ProblemSpec`], honoring
    /// `policy.invalid_token_status` (e.g. `403` when configured for invalid tokens).
    pub fn problem_spec_for_policy(&self, policy: &IdentifyAndAuthorizePolicy) -> ProblemSpec {
        if matches!(self, Self::InvalidCredentials) && policy.invalid_token_status == Some(403) {
            return ProblemSpec {
                status: 403,
                problem_type: Cow::Borrowed(
                    "https://custom-api-gateway.internal/errors/invalid-credentials",
                ),
                title: Cow::Borrowed("Forbidden"),
                detail: Cow::Borrowed("Provided authentication credentials are invalid or expired"),
            };
        }
        self.problem_spec()
    }
}

#[derive(Debug, Clone)]
struct CachedJwks {
    jwk_set: JwkSet,
    fetched_at: Instant,
}

#[derive(Debug, Clone)]
struct CachedIntrospection {
    active: bool,
    claims: HashMap<String, serde_json::Value>,
    expires_at: Instant,
}

const DEFAULT_INTROSPECTION_TTL_SECS: u64 = 30;
const MAX_INTROSPECTION_CACHE_ENTRIES: usize = 2048;

/// Lock-free in-memory JWKS & OAuth2 Token Introspection cache backed by `ArcSwap`,
/// with single-flight refresh coordination on cache miss, expiry, or key rotation.
pub struct JwksCache {
    entries: ArcSwap<HashMap<String, CachedJwks>>,
    introspections: ArcSwap<HashMap<String, CachedIntrospection>>,
    refresh_lock: Mutex<()>,
    client: Client,
    ttl: Duration,
}

impl Default for JwksCache {
    fn default() -> Self {
        Self::new(Duration::from_secs(DEFAULT_JWKS_TTL_SECS))
    }
}

impl JwksCache {
    /// Creates a new [`JwksCache`] with the given entry TTL.
    pub fn new(ttl: Duration) -> Self {
        let client = Client::builder()
            .timeout(Duration::from_secs(DEFAULT_JWKS_TIMEOUT_SECS))
            .build()
            .unwrap_or_else(|_| Client::new());
        Self {
            entries: ArcSwap::from_pointee(HashMap::new()),
            introspections: ArcSwap::from_pointee(HashMap::new()),
            refresh_lock: Mutex::new(()),
            client,
            ttl,
        }
    }

    /// Introspects an OAuth2 token against RFC 7662 `introspection_uri` with a
    /// lock-free in-memory TTL cache.
    pub async fn introspect_token(
        &self,
        introspection_uri: &str,
        auth_header: Option<&str>,
        token: &str,
        cache_ttl_secs: u64,
    ) -> Result<(bool, HashMap<String, serde_json::Value>), AuthError> {
        let cache_key = hash_api_key(&format!("{introspection_uri}:{token}"));
        let now = Instant::now();
        {
            let guard = self.introspections.load();
            if let Some(entry) = guard.get(&cache_key) {
                if now < entry.expires_at {
                    return Ok((entry.active, entry.claims.clone()));
                }
            }
        }

        let mut req = self
            .client
            .post(introspection_uri)
            .form(&[("token", token)]);
        if let Some(hdr) = auth_header.map(str::trim).filter(|s| !s.is_empty()) {
            req = req.header("Authorization", hdr);
        }

        let response = req.send().await.map_err(|_| AuthError::JwksUnavailable)?;
        if !response.status().is_success() {
            return Err(AuthError::JwksUnavailable);
        }

        let body = response
            .bytes()
            .await
            .map_err(|_| AuthError::JwksUnavailable)?;
        let parsed: serde_json::Value =
            serde_json::from_slice(&body).map_err(|_| AuthError::JwksUnavailable)?;
        let Some(obj) = parsed.as_object() else {
            return Err(AuthError::InvalidCredentials);
        };

        let active = obj
            .get("active")
            .and_then(serde_json::Value::as_bool)
            .unwrap_or(false);
        let mut claims: HashMap<String, serde_json::Value> =
            obj.iter().map(|(k, v)| (k.clone(), v.clone())).collect();

        // Enforce exp claim if provided by the introspection server.
        let now_epoch = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        let mut effective_ttl = cache_ttl_secs.max(1);
        let is_active = if active {
            if let Some(exp) = claims.get("exp").and_then(serde_json::Value::as_u64) {
                if exp <= now_epoch {
                    false
                } else {
                    effective_ttl = effective_ttl.min(exp - now_epoch);
                    true
                }
            } else {
                true
            }
        } else {
            false
        };

        if !is_active {
            claims.clear();
        }

        let mut next = (**self.introspections.load()).clone();
        if next.len() >= MAX_INTROSPECTION_CACHE_ENTRIES {
            next.retain(|_, v| now < v.expires_at);
            if next.len() >= MAX_INTROSPECTION_CACHE_ENTRIES {
                next.clear();
            }
        }
        next.insert(
            cache_key,
            CachedIntrospection {
                active: is_active,
                claims: claims.clone(),
                expires_at: now + Duration::from_secs(effective_ttl),
            },
        );
        self.introspections.store(Arc::new(next));

        Ok((is_active, claims))
    }

    /// Returns cached JWKS for `jwks_uri`, fetching via HTTP when missing,
    /// expired, or `force_refresh` is requested (e.g. unknown `kid`).
    pub async fn get_jwk_set(
        &self,
        jwks_uri: &str,
        force_refresh: bool,
    ) -> Result<JwkSet, AuthError> {
        if !force_refresh {
            let guard = self.entries.load();
            if let Some(cached) = guard.get(jwks_uri) {
                if cached.fetched_at.elapsed() < self.ttl {
                    return Ok(cached.jwk_set.clone());
                }
            }
        }

        let _lock = self.refresh_lock.lock().await;
        if !force_refresh {
            let guard = self.entries.load();
            if let Some(cached) = guard.get(jwks_uri) {
                if cached.fetched_at.elapsed() < self.ttl {
                    return Ok(cached.jwk_set.clone());
                }
            }
        }

        let response = self
            .client
            .get(jwks_uri)
            .send()
            .await
            .map_err(|_| AuthError::JwksUnavailable)?;
        if !response.status().is_success() {
            return Err(AuthError::JwksUnavailable);
        }

        let body = response
            .bytes()
            .await
            .map_err(|_| AuthError::JwksUnavailable)?;
        let jwk_set: JwkSet =
            serde_json::from_slice(&body).map_err(|_| AuthError::JwksUnavailable)?;

        let mut next_map = (**self.entries.load()).clone();
        next_map.insert(
            jwks_uri.to_string(),
            CachedJwks {
                jwk_set: jwk_set.clone(),
                fetched_at: Instant::now(),
            },
        );
        self.entries.store(Arc::new(next_map));

        Ok(jwk_set)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct JwtClaims {
    #[serde(default)]
    sub: Option<String>,
    #[serde(default)]
    iss: Option<String>,
    #[serde(default)]
    aud: Option<serde_json::Value>,
    #[serde(default)]
    exp: Option<u64>,
    #[serde(default)]
    azp: Option<String>,
    #[serde(default)]
    client_id: Option<String>,
    #[serde(default)]
    name: Option<String>,
    #[serde(flatten)]
    extra: HashMap<String, serde_json::Value>,
}

/// Computes the SHA-256 hex digest formatted as `sha256:<64 lowercase hex>`.
pub fn hash_api_key(raw_key: &str) -> String {
    let digest = Sha256::digest(raw_key.as_bytes());
    let mut out = String::with_capacity("sha256:".len() + 64);
    out.push_str("sha256:");
    for byte in digest {
        let _ = write!(&mut out, "{byte:02x}");
    }
    out
}

/// Compares a candidate hashed API key (`sha256:<64 hex>`) against a stored
/// hash in constant time using [`subtle::ConstantTimeEq`].
pub fn constant_time_hash_matches(candidate_hash: &str, stored_hash: &str) -> bool {
    let trimmed = stored_hash.trim();
    let normalized_stored = if trimmed.starts_with("sha256:") || trimmed.starts_with("SHA256:") {
        trimmed.to_ascii_lowercase()
    } else if trimmed.len() == 64 && trimmed.bytes().all(|b| b.is_ascii_hexdigit()) {
        format!("sha256:{}", trimmed.to_ascii_lowercase())
    } else {
        return false;
    };

    let candidate_bytes = candidate_hash.as_bytes();
    let stored_bytes = normalized_stored.as_bytes();
    if candidate_bytes.len() != stored_bytes.len() {
        return false;
    }
    candidate_bytes.ct_eq(stored_bytes).into()
}

fn extract_api_key<'a>(req: &'a RequestHeader, header_name: &str) -> Option<&'a str> {
    if let Some(val) = req.headers.get(header_name).and_then(|v| v.to_str().ok()) {
        let trimmed = val.trim();
        if !trimmed.is_empty() {
            return Some(trimmed);
        }
    }

    if let Some(query) = req.uri.query() {
        for pair in query.split('&') {
            if let Some((k, v)) = pair.split_once('=') {
                if k == "api_key" && !v.trim().is_empty() {
                    return Some(v.trim());
                }
            }
        }
    }

    None
}

fn extract_bearer_token(req: &RequestHeader) -> Option<&str> {
    let raw = req.headers.get("authorization")?.to_str().ok()?;
    let mut parts = raw.trim().splitn(2, char::is_whitespace);
    let scheme = parts.next()?;
    let token = parts.next()?.trim();
    if scheme.eq_ignore_ascii_case("bearer") && !token.is_empty() {
        Some(token)
    } else {
        None
    }
}

fn extract_basic_credentials(req: &RequestHeader) -> Option<Result<(String, String), AuthError>> {
    let raw = req.headers.get("authorization")?.to_str().ok()?;
    let mut parts = raw.trim().splitn(2, char::is_whitespace);
    let scheme = parts.next()?;
    if !scheme.eq_ignore_ascii_case("basic") {
        return None;
    }
    let encoded = parts.next()?.trim();
    if encoded.is_empty() {
        return Some(Err(AuthError::InvalidCredentials));
    }
    let Ok(decoded_bytes) = base64::engine::general_purpose::STANDARD.decode(encoded) else {
        return Some(Err(AuthError::InvalidCredentials));
    };
    let Ok(decoded) = String::from_utf8(decoded_bytes) else {
        return Some(Err(AuthError::InvalidCredentials));
    };
    let Some((user, pass)) = decoded.split_once(':') else {
        return Some(Err(AuthError::InvalidCredentials));
    };
    if user.is_empty() {
        return Some(Err(AuthError::InvalidCredentials));
    }
    Some(Ok((user.to_string(), pass.to_string())))
}

/// Evaluates Stage 3 Identify & Authorize against an incoming HTTP request
/// without a client IP (convenience wrapper).
pub async fn authenticate_request(
    policy: &IdentifyAndAuthorizePolicy,
    applications: &HashMap<String, ApplicationConfig>,
    req: &RequestHeader,
    jwks_cache: &JwksCache,
) -> Result<AuthIdentity, AuthError> {
    authenticate_request_with_ip(policy, applications, req, jwks_cache, None).await
}

/// Evaluates Stage 3 Identify & Authorize against an incoming HTTP request,
/// supporting `API_KEY`, `JWT`, `BASIC`, `IP` CIDR allowlist, and JWT
/// `required_scopes` / `required_claims` authorization.
pub async fn authenticate_request_with_ip(
    policy: &IdentifyAndAuthorizePolicy,
    applications: &HashMap<String, ApplicationConfig>,
    req: &RequestHeader,
    jwks_cache: &JwksCache,
    client_ip: Option<IpAddr>,
) -> Result<AuthIdentity, AuthError> {
    let supports_api_key = policy.methods.contains(&AuthMethod::ApiKey);
    let supports_jwt =
        policy.methods.contains(&AuthMethod::Jwt) || policy.methods.contains(&AuthMethod::Oauth2);
    let supports_basic = policy.methods.contains(&AuthMethod::Basic);
    let supports_ip = policy.methods.contains(&AuthMethod::Ip);

    // If allowed_ips is configured and IP is not merely an optional fallback method,
    // enforce the per-route IP CIDR allowlist upfront.
    if !supports_ip {
        if let Some(allowlist) = policy.allowed_ips.as_deref() {
            if !allowlist.is_empty() {
                let allowed = client_ip.is_some_and(|ip| is_ip_in_cidrs(ip, allowlist));
                if !allowed {
                    return Err(AuthError::IpNotAllowed);
                }
            }
        }
    }

    let api_key_header = policy
        .api_key_header
        .as_deref()
        .filter(|h| !h.trim().is_empty())
        .unwrap_or(DEFAULT_API_KEY_HEADER);

    let api_key = if supports_api_key {
        extract_api_key(req, api_key_header)
    } else {
        None
    };

    let bearer_token = if supports_jwt {
        extract_bearer_token(req)
    } else {
        None
    };

    let basic_creds = if supports_basic {
        match extract_basic_credentials(req) {
            Some(Ok(pair)) => Some(pair),
            Some(Err(err)) => return Err(err),
            None => None,
        }
    } else {
        None
    };

    if let Some(raw_key) = api_key {
        let identity = authenticate_api_key(policy, applications, raw_key)?;
        verify_ip_allowlist_if_present(policy, client_ip)?;
        return Ok(identity);
    }

    if let Some(token) = bearer_token {
        let has_jwks = policy
            .jwks_uri
            .as_deref()
            .is_some_and(|u| !u.trim().is_empty());
        let has_introspection = policy
            .introspection_uri
            .as_deref()
            .is_some_and(|u| !u.trim().is_empty());

        let identity = if has_introspection && (!has_jwks || decode_header(token).is_err()) {
            authenticate_oauth2_introspection(policy, applications, token, jwks_cache).await?
        } else {
            match authenticate_jwt(policy, applications, token, jwks_cache).await {
                Ok(id) => id,
                Err(_) if has_introspection => {
                    authenticate_oauth2_introspection(policy, applications, token, jwks_cache)
                        .await?
                }
                Err(err) => return Err(err),
            }
        };
        verify_ip_allowlist_if_present(policy, client_ip)?;
        verify_required_scopes_and_claims(policy, &identity.jwt_claims)?;
        return Ok(identity);
    }

    if let Some((username, password)) = basic_creds {
        let identity = authenticate_basic(policy, &username, &password)?;
        verify_ip_allowlist_if_present(policy, client_ip)?;
        return Ok(identity);
    }

    if supports_ip {
        let allowlist = policy.allowed_ips.as_deref().unwrap_or(&[]);
        if let Some(ip) = client_ip {
            if !allowlist.is_empty() && is_ip_in_cidrs(ip, allowlist) {
                return Ok(AuthIdentity {
                    application_id: format!("ip:{ip}"),
                    consumer_name: ip.to_string(),
                    method: AuthMethod::Ip,
                    jwt_claims: HashMap::new(),
                });
            }
        }
        return Err(AuthError::IpNotAllowed);
    }

    if policy.lookup_mode == LookupMode::DefaultApp {
        verify_required_scopes_and_claims(policy, &HashMap::new())?;
        return Ok(AuthIdentity {
            application_id: "default".to_string(),
            consumer_name: "default".to_string(),
            method: policy
                .methods
                .first()
                .copied()
                .unwrap_or(AuthMethod::ApiKey),
            jwt_claims: HashMap::new(),
        });
    }

    Err(AuthError::MissingCredentials)
}

async fn authenticate_oauth2_introspection(
    policy: &IdentifyAndAuthorizePolicy,
    applications: &HashMap<String, ApplicationConfig>,
    token: &str,
    jwks_cache: &JwksCache,
) -> Result<AuthIdentity, AuthError> {
    let introspection_uri = policy
        .introspection_uri
        .as_deref()
        .map(str::trim)
        .filter(|u| !u.is_empty())
        .ok_or(AuthError::InvalidCredentials)?;

    let ttl_secs = policy
        .introspection_cache_ttl_secs
        .unwrap_or(DEFAULT_INTROSPECTION_TTL_SECS);
    let (active, claims) = jwks_cache
        .introspect_token(
            introspection_uri,
            policy.introspection_auth_header.as_deref(),
            token,
            ttl_secs,
        )
        .await?;

    if !active {
        return Err(AuthError::InvalidCredentials);
    }

    if let Some(expected_iss) = policy
        .jwt_issuer
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let actual_iss = claims.get("iss").and_then(serde_json::Value::as_str);
        if actual_iss != Some(expected_iss) {
            return Err(AuthError::InvalidCredentials);
        }
    }

    if let Some(expected_aud) = policy
        .jwt_audience
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let aud_ok = match claims.get("aud") {
            Some(serde_json::Value::String(s)) => s == expected_aud,
            Some(serde_json::Value::Array(arr)) => arr
                .iter()
                .any(|v| v.as_str().is_some_and(|s| s == expected_aud)),
            _ => false,
        };
        if !aud_ok {
            return Err(AuthError::InvalidCredentials);
        }
    }

    let app_id = claims
        .get("client_id")
        .or_else(|| claims.get("azp"))
        .or_else(|| claims.get("sub"))
        .and_then(serde_json::Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("oauth2-client")
        .to_string();

    match policy.lookup_mode {
        LookupMode::RegisteredApps => {
            if !policy.allowed_app_ids.is_empty()
                && !policy.allowed_app_ids.iter().any(|id| id == &app_id)
            {
                return Err(AuthError::ForbiddenApp);
            }
        }
        LookupMode::GlobalApps => {
            if !applications.is_empty() && !applications.contains_key(&app_id) {
                return Err(AuthError::ForbiddenApp);
            }
        }
        LookupMode::DefaultApp => {}
    }

    let consumer_name = claims
        .get("username")
        .or_else(|| claims.get("sub"))
        .and_then(serde_json::Value::as_str)
        .unwrap_or(&app_id)
        .to_string();

    Ok(AuthIdentity {
        application_id: app_id,
        consumer_name,
        method: AuthMethod::Oauth2,
        jwt_claims: claims,
    })
}

fn verify_ip_allowlist_if_present(
    policy: &IdentifyAndAuthorizePolicy,
    client_ip: Option<IpAddr>,
) -> Result<(), AuthError> {
    if let Some(allowlist) = policy.allowed_ips.as_deref() {
        if !allowlist.is_empty() && !client_ip.is_some_and(|ip| is_ip_in_cidrs(ip, allowlist)) {
            return Err(AuthError::IpNotAllowed);
        }
    }
    Ok(())
}

fn authenticate_basic(
    policy: &IdentifyAndAuthorizePolicy,
    username: &str,
    password: &str,
) -> Result<AuthIdentity, AuthError> {
    let candidate_hash = hash_api_key(password);
    let mut matched_user: Option<&str> = None;

    if let Some(users) = &policy.basic_users {
        for (expected_user, stored_hash) in users {
            let hash_ok = constant_time_hash_matches(&candidate_hash, stored_hash);
            if expected_user == username && hash_ok && matched_user.is_none() {
                matched_user = Some(expected_user.as_str());
            }
        }
    }

    let Some(user) = matched_user else {
        return Err(AuthError::InvalidCredentials);
    };

    if policy.lookup_mode == LookupMode::RegisteredApps
        && !policy.allowed_app_ids.is_empty()
        && !policy.allowed_app_ids.iter().any(|id| id == user)
    {
        return Err(AuthError::ForbiddenApp);
    }

    Ok(AuthIdentity {
        application_id: user.to_string(),
        consumer_name: user.to_string(),
        method: AuthMethod::Basic,
        jwt_claims: HashMap::new(),
    })
}

/// Verifies `required_scopes` (against `scope` / `scp` claims) and
/// `required_claims` (including nested dot-paths) on resolved JWT claims.
pub fn verify_required_scopes_and_claims(
    policy: &IdentifyAndAuthorizePolicy,
    jwt_claims: &HashMap<String, serde_json::Value>,
) -> Result<(), AuthError> {
    if let Some(required_scopes) = policy.required_scopes.as_deref() {
        if !required_scopes.is_empty() {
            let token_scopes = extract_jwt_scopes(jwt_claims);
            for scope in required_scopes {
                if !token_scopes.contains(scope.as_str()) {
                    return Err(AuthError::InsufficientScope);
                }
            }
        }
    }

    if let Some(required_claims) = &policy.required_claims {
        for (claim_path, expected) in required_claims {
            let Some(actual) = lookup_claim_value(jwt_claims, claim_path) else {
                return Err(AuthError::InsufficientScope);
            };
            if !claim_value_matches(actual, expected) {
                return Err(AuthError::InsufficientScope);
            }
        }
    }

    Ok(())
}

fn extract_jwt_scopes(jwt_claims: &HashMap<String, serde_json::Value>) -> HashSet<&str> {
    let mut scopes = HashSet::new();
    for key in ["scope", "scp"] {
        if let Some(val) = jwt_claims.get(key) {
            match val {
                serde_json::Value::String(s) => {
                    for token in s.split_whitespace() {
                        if !token.is_empty() {
                            scopes.insert(token);
                        }
                    }
                }
                serde_json::Value::Array(arr) => {
                    for item in arr {
                        if let Some(s) = item.as_str() {
                            for token in s.split_whitespace() {
                                if !token.is_empty() {
                                    scopes.insert(token);
                                }
                            }
                        }
                    }
                }
                _ => {}
            }
        }
    }
    scopes
}

fn lookup_claim_value<'a>(
    claims: &'a HashMap<String, serde_json::Value>,
    path: &str,
) -> Option<&'a serde_json::Value> {
    if let Some(direct) = claims.get(path) {
        return Some(direct);
    }
    let mut segments = path.split('.');
    let first = segments.next()?;
    let mut current = claims.get(first)?;
    for segment in segments {
        current = current.get(segment)?;
    }
    Some(current)
}

fn claim_value_matches(actual: &serde_json::Value, expected: &serde_json::Value) -> bool {
    if actual == expected {
        return true;
    }
    match (actual, expected) {
        (serde_json::Value::Array(arr), serde_json::Value::String(_)) => arr.contains(expected),
        (serde_json::Value::Array(actual_arr), serde_json::Value::Array(expected_arr)) => {
            expected_arr.iter().all(|item| actual_arr.contains(item))
        }
        _ => false,
    }
}

fn parse_rfc3339_utc_secs(raw: &str) -> Option<u64> {
    let trimmed = raw.trim();
    let body = trimmed
        .strip_suffix('Z')
        .or_else(|| trimmed.strip_suffix("+00:00"))?;
    let (date_part, time_part) = body.split_once('T')?;
    let mut date_it = date_part.split('-');
    let year: i64 = date_it.next()?.parse().ok()?;
    let month: u32 = date_it.next()?.parse().ok()?;
    let day: u32 = date_it.next()?.parse().ok()?;
    if date_it.next().is_some() || !(1..=12).contains(&month) || !(1..=31).contains(&day) {
        return None;
    }

    let time_hms = time_part.split('.').next()?;
    let mut time_it = time_hms.split(':');
    let hour: u64 = time_it.next()?.parse().ok()?;
    let min: u64 = time_it.next()?.parse().ok()?;
    let sec: u64 = time_it.next()?.parse().ok()?;
    if time_it.next().is_some() || hour > 23 || min > 59 || sec > 59 {
        return None;
    }

    let y = if month <= 2 { year - 1 } else { year };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let m = i64::from(month);
    let doy = (153 * (m + if m > 2 { -3 } else { 9 }) + 2) / 5 + i64::from(day) - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146_097 + doe - 719_468;
    if days < 0 {
        return None;
    }
    Some((days as u64) * 86_400 + hour * 3_600 + min * 60 + sec)
}

fn is_api_key_entry_active(expires_at: Option<&str>, now_secs: u64) -> bool {
    match expires_at {
        None => true,
        Some(ts) => parse_rfc3339_utc_secs(ts).is_some_and(|exp| exp > now_secs),
    }
}

fn current_unix_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_secs())
}

fn authenticate_api_key(
    policy: &IdentifyAndAuthorizePolicy,
    applications: &HashMap<String, ApplicationConfig>,
    raw_key: &str,
) -> Result<AuthIdentity, AuthError> {
    let candidate_hash = hash_api_key(raw_key);
    let now_secs = current_unix_secs();
    let mut matched_app_id: Option<&str> = None;

    for (app_id, app_cfg) in applications {
        let mut app_matched = false;
        if let Some(entries) = &app_cfg.api_key_entries {
            for entry in entries {
                if constant_time_hash_matches(&candidate_hash, &entry.hash)
                    && is_api_key_entry_active(entry.expires_at.as_deref(), now_secs)
                {
                    app_matched = true;
                }
            }
        } else {
            for stored_hash in &app_cfg.api_key_hashes {
                if constant_time_hash_matches(&candidate_hash, stored_hash) {
                    app_matched = true;
                }
            }
        }
        if app_matched && matched_app_id.is_none() {
            matched_app_id = Some(app_id.as_str());
        }
    }

    let Some(app_id) = matched_app_id else {
        return Err(AuthError::InvalidCredentials);
    };

    if policy.lookup_mode == LookupMode::RegisteredApps
        && !policy.allowed_app_ids.iter().any(|id| id == app_id)
    {
        return Err(AuthError::ForbiddenApp);
    }

    Ok(AuthIdentity {
        application_id: app_id.to_string(),
        consumer_name: app_id.to_string(),
        method: AuthMethod::ApiKey,
        jwt_claims: HashMap::new(),
    })
}

async fn authenticate_jwt(
    policy: &IdentifyAndAuthorizePolicy,
    applications: &HashMap<String, ApplicationConfig>,
    token: &str,
    jwks_cache: &JwksCache,
) -> Result<AuthIdentity, AuthError> {
    let header = decode_header(token).map_err(|_| AuthError::InvalidCredentials)?;
    if !matches!(header.alg, Algorithm::RS256 | Algorithm::ES256) {
        return Err(AuthError::InvalidCredentials);
    }

    let jwks_uri = policy
        .jwks_uri
        .as_deref()
        .map(str::trim)
        .filter(|u| !u.is_empty())
        .ok_or(AuthError::JwksUnavailable)?;

    let mut jwk_set = jwks_cache.get_jwk_set(jwks_uri, false).await?;
    if let Some(ref kid) = header.kid {
        if jwk_set.find(kid).is_none() {
            // Refresh once in case the identity provider rotated keys.
            jwk_set = jwks_cache.get_jwk_set(jwks_uri, true).await?;
        }
    }

    let candidate_jwks: Vec<&jsonwebtoken::jwk::Jwk> = if let Some(ref kid) = header.kid {
        match jwk_set.find(kid) {
            Some(jwk) => vec![jwk],
            None => return Err(AuthError::InvalidCredentials),
        }
    } else {
        jwk_set.keys.iter().collect()
    };

    if candidate_jwks.is_empty() {
        return Err(AuthError::InvalidCredentials);
    }

    let mut validation = Validation::new(header.alg);
    validation.validate_exp = true;
    validation.leeway = 0;
    if let Some(iss) = policy
        .jwt_issuer
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        validation.set_issuer(&[iss]);
    }
    if let Some(aud) = policy
        .jwt_audience
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        validation.set_audience(&[aud]);
    } else {
        validation.validate_aud = false;
    }

    let mut decoded_claims: Option<JwtClaims> = None;
    for jwk in candidate_jwks {
        let Ok(key) = DecodingKey::from_jwk(jwk) else {
            continue;
        };
        if let Ok(token_data) = decode::<JwtClaims>(token, &key, &validation) {
            decoded_claims = Some(token_data.claims);
            break;
        }
    }

    let claims = decoded_claims.ok_or(AuthError::InvalidCredentials)?;
    let candidate_app = claims
        .client_id
        .as_deref()
        .or(claims.azp.as_deref())
        .or(claims.sub.as_deref());

    let resolved_app_id = match policy.lookup_mode {
        LookupMode::RegisteredApps => {
            let Some(app) = candidate_app else {
                return Err(AuthError::ForbiddenApp);
            };
            if !policy.allowed_app_ids.iter().any(|id| id == app) {
                return Err(AuthError::ForbiddenApp);
            }
            app.to_string()
        }
        LookupMode::GlobalApps => {
            if let Some(app) = candidate_app {
                if applications.contains_key(app) || applications.is_empty() {
                    app.to_string()
                } else if let Some(sub) = &claims.sub {
                    sub.clone()
                } else {
                    return Err(AuthError::ForbiddenApp);
                }
            } else {
                "global-jwt".to_string()
            }
        }
        LookupMode::DefaultApp => candidate_app.unwrap_or("default").to_string(),
    };

    let consumer_name = claims
        .name
        .clone()
        .or_else(|| claims.sub.clone())
        .unwrap_or_else(|| resolved_app_id.clone());

    let mut jwt_claims = claims.extra;
    if let Some(sub) = claims.sub {
        jwt_claims.insert("sub".to_string(), serde_json::Value::String(sub));
    }
    if let Some(iss) = claims.iss {
        jwt_claims.insert("iss".to_string(), serde_json::Value::String(iss));
    }
    if let Some(aud) = claims.aud {
        jwt_claims.insert("aud".to_string(), aud);
    }
    if let Some(exp) = claims.exp {
        jwt_claims.insert("exp".to_string(), serde_json::Value::Number(exp.into()));
    }
    if let Some(azp) = claims.azp {
        jwt_claims.insert("azp".to_string(), serde_json::Value::String(azp));
    }
    if let Some(client_id) = claims.client_id {
        jwt_claims.insert(
            "client_id".to_string(),
            serde_json::Value::String(client_id),
        );
    }

    let resolved_method = if policy.methods.contains(&AuthMethod::Jwt) {
        AuthMethod::Jwt
    } else {
        AuthMethod::Oauth2
    };

    Ok(AuthIdentity {
        application_id: resolved_app_id,
        consumer_name,
        method: resolved_method,
        jwt_claims,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::state::{new_shared_state, GatewayRuntimeState};
    use crate::config::{
        ConfigSnapshot, EffectivePolicy, ErrorFormat, ErrorHandlingPolicy, GlobalThreatProtection,
        HttpMethod, MockConfig, RouteSpec, RoutingPolicy, RoutingStrategy, TransportPolicy,
        UpstreamTarget,
    };
    use crate::pipeline::GatewayProxy;
    use jsonwebtoken::{encode, EncodingKey, Header};
    use pingora::protocols::http::ServerSession;
    use pingora::protocols::l4::stream::Stream as L4Stream;
    use pingora::proxy::http_proxy;
    use pingora::server::configuration::ServerConf;
    use serde_json::json;
    use std::net::SocketAddr;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::time::{SystemTime, UNIX_EPOCH};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;
    use tokio::sync::watch;

    const TEST_RSA_PRIV_PEM: &str = "-----BEGIN PRIVATE KEY-----\nMIIEvgIBADANBgkqhkiG9w0BAQEFAASCBKgwggSkAgEAAoIBAQC4tAIvmwDCWZem\nkEMMyEWMCJwKKYwa5UkZ/lpMvVtZnDIgX/WdHTVTA2E3+cp8NNDGEQbBKZ0g4+yW\nnXPCvqrUiTN6grSOSB+DhTUaHBMj+IDLT8bQyyNaPlLfq3bAtNKK23679VJvHKo3\nqVrIz3NW0g/A6znAEU/X5jHvusums0pxK/+fBbtp1/yOC5hBdZ4EEO3qM/jHGJUO\n3vj9c2rCwouuncSgWG8c2zICjU5955jD2brfHln5psKXHvVKROeCYmZhuoe4ECYY\nQXQxqaRU966Iw0ljpYFp/ZmMX6uDYnkdc2hcj6L6zZUU4Ao6NKSEziG6ywCMU0EU\nacITbrWjAgMBAAECggEAMTOyiV/vGdan8TTox5TqAd2hQ4vByMBfcs8w2tRuazaS\nm9E0KoBHXi++TBz8dY3UN479j6M4OjS9J3oWBkCoXSmXTwFWe7h2vKBVfvkPmDtw\ng7hiq+gRKM8FYJPadIc2tsq1vfgh13t5VI6Goouwm+YlUCzZG3MBI/AsSUInUeZo\n/xcIlgMtqYUyR6Sdpglh+0aWvVfl/tlJ70YRWJnuW55m9i2BBUyOSbARUJO0WLUO\nbKKIazpPImzEPJx2RORgZm59W/qffbhJ0BoDBNHKReNN52FOK9691FeiSGVQQXzE\nArrvf17xkOckh6nYd/RBaNEX5hlHmmMHiKmu7AM9QQKBgQDfe+Rvp230FbsHPJUZ\nWH2Mu91M8gbwwZ6VgGc8u/21IMuAUb8NlI5YHzihgIqoYhh11GvV0QDT/UYlWQEo\nHNPg+fKzCsYyZp8fyRsXrWsV/dRjAHOLoyhX7SjDIfD+OpEIrOwYCWXKoqve7k7y\njUYaSSTQPu4uGRB27Tqa3m0dswKBgQDTk6XTZ7cp8mGWbmzi/s2K1cHd+MDLCdta\nqzzssemChXoSPwl8fxyJGcFBdfEY8v50Wl9ruwyRFxiigFtn3EDhTfG2aYTd+rkl\n3CE98fJgXAqxOvUCJ+JntGo5CzY2O3WIuusrsLY45Iqf2ZOVWM9Qw8NZxBu75vph\nk1sIgW5wUQKBgQCpnZJG28Ar3MJSP7y5u9uuEHdpiteRqqH9vbKc+eEYs4dAIMrs\nN6/BWhDVIoYaPjlqVIpzgWkre7LdbavfEeINgiadlLPQVOq4aR3S3p/D1R549UK8\n3FwmP60MTJpnmXOyLewSYi+Ll+LyE9R/apGmKZVzKBAFlKhWWr58BAy02QKBgQCX\nZ0b5O3T1TX/MGIVPAyuvODwdTg8YvJr+DR/x+XaycjXirL1rG8Md0RJcd7vqMKkq\nNimmfBoIEdENKHFAp3q+P/rCoEv2VZ78msQnAeaCUhtMrHX77vKzZ4XEAGPw9yeq\niqgTgcdEezdAIIDeFMl2cEBxEkcOdcGi5cH1GjofoQKBgB6PDRRX2QvAKWdOApr6\ngQIiLxBg1g4auTeM3LulA4Fz/4okKINJLIkvFU/ogGCelSKSY8WDwVn/LA1mmO7u\nuTiJtBIpORiFiEj6yu42cNM9lrShpQ4cmBjlA8PDQG15k/DnkprrIJJDZB7Gw0YN\nq16nVBpRYLb/V+ILlaWMZRdL\n-----END PRIVATE KEY-----\n";
    const TEST_RSA_N: &str = "uLQCL5sAwlmXppBDDMhFjAicCimMGuVJGf5aTL1bWZwyIF_1nR01UwNhN_nKfDTQxhEGwSmdIOPslp1zwr6q1IkzeoK0jkgfg4U1GhwTI_iAy0_G0MsjWj5S36t2wLTSitt-u_VSbxyqN6layM9zVtIPwOs5wBFP1-Yx77rLprNKcSv_nwW7adf8jguYQXWeBBDt6jP4xxiVDt74_XNqwsKLrp3EoFhvHNsyAo1OfeeYw9m63x5Z-abClx71SkTngmJmYbqHuBAmGEF0MamkVPeuiMNJY6WBaf2ZjF-rg2J5HXNoXI-i-s2VFOAKOjSkhM4hussAjFNBFGnCE261ow";
    const TEST_RSA_E: &str = "AQAB";

    const TEST_EC_PRIV_PEM: &str = "-----BEGIN PRIVATE KEY-----\nMIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgRNfE9NZ4+eRSZjEt\nYP044lewJlwZv/2yqrId7B4oa/2hRANCAASBXYQylPeuOa1LmHK8VTgpNxZfPSiV\nXfJXSXCOQ0foyjuzaTbSZanaQ4TpiPU+2TqRil50o8ut2692koMUL0ER\n-----END PRIVATE KEY-----\n";
    const TEST_EC_X: &str = "gV2EMpT3rjmtS5hyvFU4KTcWXz0olV3yV0lwjkNH6Mo";
    const TEST_EC_Y: &str = "O7NpNtJlqdpDhOmI9T7ZOpGKXnSjy63br3aSgxQvQRE";

    fn now_epoch() -> u64 {
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("system time")
            .as_secs()
    }

    fn sign_rs256(kid: &str, iss: &str, aud: &str, sub: &str, exp: u64) -> String {
        let mut header = Header::new(Algorithm::RS256);
        header.kid = Some(kid.to_string());
        let claims = json!({
            "sub": sub,
            "iss": iss,
            "aud": aud,
            "exp": exp,
            "name": "Mobile Consumer"
        });
        let key = EncodingKey::from_rsa_pem(TEST_RSA_PRIV_PEM.as_bytes()).expect("rsa pem");
        encode(&header, &claims, &key).expect("encode rs256")
    }

    fn sign_es256(kid: &str, iss: &str, aud: &str, sub: &str, exp: u64) -> String {
        let mut header = Header::new(Algorithm::ES256);
        header.kid = Some(kid.to_string());
        let claims = json!({
            "sub": sub,
            "iss": iss,
            "aud": aud,
            "exp": exp,
            "client_id": sub
        });
        let key = EncodingKey::from_ec_pem(TEST_EC_PRIV_PEM.as_bytes()).expect("ec pem");
        encode(&header, &claims, &key).expect("encode es256")
    }

    async fn spawn_jwks_server(
        include_ec_key: Arc<std::sync::atomic::AtomicBool>,
    ) -> (SocketAddr, Arc<AtomicUsize>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind jwks");
        let addr = listener.local_addr().expect("jwks addr");
        let hits = Arc::new(AtomicUsize::new(0));
        let hits_clone = Arc::clone(&hits);

        tokio::spawn(async move {
            loop {
                let Ok((mut socket, _)) = listener.accept().await else {
                    break;
                };
                let hits_req = Arc::clone(&hits_clone);
                let include_ec = Arc::clone(&include_ec_key);
                tokio::spawn(async move {
                    let mut buf = [0_u8; 2048];
                    let _ = socket.read(&mut buf).await;
                    hits_req.fetch_add(1, Ordering::SeqCst);

                    let mut keys = vec![json!({
                        "kty": "RSA",
                        "kid": "rsa-key-1",
                        "alg": "RS256",
                        "use": "sig",
                        "n": TEST_RSA_N,
                        "e": TEST_RSA_E
                    })];
                    if include_ec.load(Ordering::SeqCst) {
                        keys.push(json!({
                            "kty": "EC",
                            "kid": "ec-key-1",
                            "alg": "ES256",
                            "use": "sig",
                            "crv": "P-256",
                            "x": TEST_EC_X,
                            "y": TEST_EC_Y
                        }));
                    }

                    let body = serde_json::to_string(&json!({ "keys": keys })).expect("jwks json");
                    let resp = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                        body.len(),
                        body
                    );
                    let _ = socket.write_all(resp.as_bytes()).await;
                    let _ = socket.shutdown().await;
                });
            }
        });

        (addr, hits)
    }

    async fn spawn_ok_upstream() -> (SocketAddr, Arc<AtomicUsize>) {
        let listener = TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind upstream");
        let addr = listener.local_addr().expect("upstream addr");
        let hits = Arc::new(AtomicUsize::new(0));
        let hits_clone = Arc::clone(&hits);

        tokio::spawn(async move {
            loop {
                let Ok((mut socket, _)) = listener.accept().await else {
                    break;
                };
                let hits_req = Arc::clone(&hits_clone);
                tokio::spawn(async move {
                    let mut buf = [0_u8; 4096];
                    let _ = socket.read(&mut buf).await;
                    hits_req.fetch_add(1, Ordering::SeqCst);
                    let body = r#"{"ok":true}"#;
                    let resp = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                        body.len(),
                        body
                    );
                    let _ = socket.write_all(resp.as_bytes()).await;
                    let _ = socket.shutdown().await;
                });
            }
        });

        (addr, hits)
    }

    async fn spawn_proxy(snapshot: ConfigSnapshot) -> (SocketAddr, watch::Sender<bool>) {
        let state = GatewayRuntimeState::from_snapshot(snapshot).expect("valid snapshot");
        let shared = new_shared_state(state);
        let conf = Arc::new(ServerConf::default());
        let proxy = Arc::new(http_proxy(&conf, GatewayProxy::new(shared)));
        let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind proxy");
        let addr = listener.local_addr().expect("proxy addr");
        let (shutdown_tx, shutdown_rx) = watch::channel(false);

        tokio::spawn(async move {
            use pingora::apps::HttpServerApp;
            loop {
                let Ok((stream, _)) = listener.accept().await else {
                    break;
                };
                let proxy = Arc::clone(&proxy);
                let shutdown = shutdown_rx.clone();
                tokio::spawn(async move {
                    let l4 = L4Stream::from(stream);
                    let session = ServerSession::new_http1(Box::new(l4));
                    let _ = proxy.process_new_http(session, &shutdown).await;
                });
            }
        });

        (addr, shutdown_tx)
    }

    async fn send_raw(addr: SocketAddr, raw_req: &str) -> (u16, String, String) {
        let mut stream = tokio::net::TcpStream::connect(addr)
            .await
            .expect("connect proxy");
        stream.write_all(raw_req.as_bytes()).await.expect("write");
        let mut raw_resp = Vec::new();
        stream.read_to_end(&mut raw_resp).await.expect("read");
        let text = String::from_utf8_lossy(&raw_resp).into_owned();
        let (head, body) = text.split_once("\r\n\r\n").expect("http separator");
        let status = head
            .lines()
            .next()
            .and_then(|l| l.split_whitespace().nth(1))
            .and_then(|c| c.parse::<u16>().ok())
            .expect("status");
        (status, head.to_string(), body.to_string())
    }

    fn build_route(
        route_id: &str,
        path: &str,
        upstream_url: &str,
        auth: IdentifyAndAuthorizePolicy,
    ) -> RouteSpec {
        RouteSpec {
            route_id: route_id.to_string(),
            api_id: "api_auth_v1".to_string(),
            protocol: None,
            method: HttpMethod::Get,
            path_pattern: path.to_string(),
            mock: MockConfig {
                enabled: false,
                status_code: None,
                headers: None,
                body: None,
                rules: None,
            },
            effective_policy: EffectivePolicy {
                threat_protection: None,
                transport: TransportPolicy {
                    require_https: false,
                    on_plain_http: None,
                },
                identify_and_authorize: Some(auth),
                request_processing: None,
                routing: RoutingPolicy {
                    strategy: RoutingStrategy::StraightThrough,
                    algorithm: None,
                    connect_timeout_ms: 1000,
                    read_timeout_ms: 2000,
                    strip_prefix: None,
                    path_rewrite: None,
                    conditions: None,
                    outbound_auth: None,
                    retry: None,
                    circuit_breaker: None,
                    traffic_split: None,
                    service_discovery: None,
                    upstreams: vec![UpstreamTarget {
                        url: upstream_url.to_string(),
                        weight: 1,
                    }],
                },
                traffic_monitoring: None,
                response_processing: None,
                error_handling: ErrorHandlingPolicy {
                    format: ErrorFormat::Rfc7807,
                    hide_upstream_details: true,
                    custom_responses: None,
                },
            },
        }
    }

    #[tokio::test]
    async fn api_key_constant_time_and_lookup_modes() {
        let mut apps = HashMap::new();
        apps.insert(
            "app_allowed".to_string(),
            ApplicationConfig {
                api_key_hashes: vec![hash_api_key("secret-key-1")],
                ..Default::default()
            },
        );
        apps.insert(
            "app_other".to_string(),
            ApplicationConfig {
                api_key_hashes: vec![hash_api_key("other-key-2")],
                ..Default::default()
            },
        );

        let jwks = JwksCache::default();

        // 1) REGISTERED_APPS: allowed_app succeeds, other registered app returns 403, wrong/missing returns 401
        let reg_policy = IdentifyAndAuthorizePolicy {
            methods: vec![AuthMethod::ApiKey],
            lookup_mode: LookupMode::RegisteredApps,
            api_key_header: Some("X-API-Key".to_string()),
            jwks_uri: None,
            jwt_issuer: None,
            jwt_audience: None,
            allowed_app_ids: vec!["app_allowed".to_string()],
            ..Default::default()
        };

        let mut req_ok = RequestHeader::build("GET", b"/v1/orders", None).expect("req");
        req_ok
            .insert_header("X-API-Key", "secret-key-1")
            .expect("hdr");
        let id = authenticate_request(&reg_policy, &apps, &req_ok, &jwks)
            .await
            .expect("allowed app");
        assert_eq!(id.application_id, "app_allowed");
        assert_eq!(id.method, AuthMethod::ApiKey);

        let mut req_other = RequestHeader::build("GET", b"/v1/orders", None).expect("req");
        req_other
            .insert_header("X-API-Key", "other-key-2")
            .expect("hdr");
        assert_eq!(
            authenticate_request(&reg_policy, &apps, &req_other, &jwks).await,
            Err(AuthError::ForbiddenApp)
        );

        let mut req_bad = RequestHeader::build("GET", b"/v1/orders", None).expect("req");
        req_bad
            .insert_header("X-API-Key", "wrong-key")
            .expect("hdr");
        assert_eq!(
            authenticate_request(&reg_policy, &apps, &req_bad, &jwks).await,
            Err(AuthError::InvalidCredentials)
        );

        let req_missing = RequestHeader::build("GET", b"/v1/orders", None).expect("req");
        assert_eq!(
            authenticate_request(&reg_policy, &apps, &req_missing, &jwks).await,
            Err(AuthError::MissingCredentials)
        );

        // 2) GLOBAL_APPS: any registered app succeeds even if allowed_app_ids is empty
        let global_policy = IdentifyAndAuthorizePolicy {
            lookup_mode: LookupMode::GlobalApps,
            allowed_app_ids: vec![],
            ..reg_policy.clone()
        };
        let id_global = authenticate_request(&global_policy, &apps, &req_other, &jwks)
            .await
            .expect("global app");
        assert_eq!(id_global.application_id, "app_other");

        // 3) DEFAULT_APP: anonymous request falls back to default, query api_key still supported, bad key rejected
        let default_policy = IdentifyAndAuthorizePolicy {
            lookup_mode: LookupMode::DefaultApp,
            allowed_app_ids: vec![],
            ..reg_policy
        };
        let id_anon = authenticate_request(&default_policy, &apps, &req_missing, &jwks)
            .await
            .expect("default app fallback");
        assert_eq!(id_anon.application_id, "default");

        let req_query =
            RequestHeader::build("GET", b"/v1/orders?api_key=secret-key-1", None).expect("req");
        let id_query = authenticate_request(&default_policy, &apps, &req_query, &jwks)
            .await
            .expect("query api key");
        assert_eq!(id_query.application_id, "app_allowed");
    }

    #[tokio::test]
    async fn validates_rs256_es256_jwks_cache_and_claims() {
        let include_ec = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let (jwks_addr, jwks_hits) = spawn_jwks_server(Arc::clone(&include_ec)).await;
        let jwks = JwksCache::new(Duration::from_secs(300));
        let apps = HashMap::new();

        let policy = IdentifyAndAuthorizePolicy {
            methods: vec![AuthMethod::Jwt],
            lookup_mode: LookupMode::RegisteredApps,
            api_key_header: None,
            jwks_uri: Some(format!("http://{jwks_addr}/.well-known/jwks.json")),
            jwt_issuer: Some("https://auth.internal".to_string()),
            jwt_audience: Some("gateway-api".to_string()),
            allowed_app_ids: vec!["app_mobile".to_string()],
            ..Default::default()
        };

        let exp_valid = now_epoch() + 300;
        let valid_rs256 = sign_rs256(
            "rsa-key-1",
            "https://auth.internal",
            "gateway-api",
            "app_mobile",
            exp_valid,
        );

        let mut req = RequestHeader::build("GET", b"/v1/profile", None).expect("req");
        req.insert_header("Authorization", format!("Bearer {valid_rs256}"))
            .expect("auth hdr");

        let id1 = authenticate_request(&policy, &apps, &req, &jwks)
            .await
            .expect("valid rs256");
        assert_eq!(id1.application_id, "app_mobile");
        assert_eq!(id1.method, AuthMethod::Jwt);
        assert_eq!(jwks_hits.load(Ordering::SeqCst), 1);

        // Second request must hit in-memory JWKS cache (hits remains 1)
        let _id2 = authenticate_request(&policy, &apps, &req, &jwks)
            .await
            .expect("cached rs256");
        assert_eq!(jwks_hits.load(Ordering::SeqCst), 1);

        // Expired token -> 401
        let expired = sign_rs256(
            "rsa-key-1",
            "https://auth.internal",
            "gateway-api",
            "app_mobile",
            now_epoch().saturating_sub(10),
        );
        let mut req_exp = RequestHeader::build("GET", b"/v1/profile", None).expect("req");
        req_exp
            .insert_header("Authorization", format!("Bearer {expired}"))
            .expect("hdr");
        assert_eq!(
            authenticate_request(&policy, &apps, &req_exp, &jwks).await,
            Err(AuthError::InvalidCredentials)
        );

        // Wrong issuer -> 401
        let bad_iss = sign_rs256(
            "rsa-key-1",
            "https://wrong.example",
            "gateway-api",
            "app_mobile",
            exp_valid,
        );
        let mut req_iss = RequestHeader::build("GET", b"/v1/profile", None).expect("req");
        req_iss
            .insert_header("Authorization", format!("Bearer {bad_iss}"))
            .expect("hdr");
        assert_eq!(
            authenticate_request(&policy, &apps, &req_iss, &jwks).await,
            Err(AuthError::InvalidCredentials)
        );

        // Wrong audience -> 401
        let bad_aud = sign_rs256(
            "rsa-key-1",
            "https://auth.internal",
            "other-aud",
            "app_mobile",
            exp_valid,
        );
        let mut req_aud = RequestHeader::build("GET", b"/v1/profile", None).expect("req");
        req_aud
            .insert_header("Authorization", format!("Bearer {bad_aud}"))
            .expect("hdr");
        assert_eq!(
            authenticate_request(&policy, &apps, &req_aud, &jwks).await,
            Err(AuthError::InvalidCredentials)
        );

        // Enable ES256 key on JWKS endpoint to test key-rotation cache refresh + ES256 validation
        include_ec.store(true, Ordering::SeqCst);
        let valid_es256 = sign_es256(
            "ec-key-1",
            "https://auth.internal",
            "gateway-api",
            "app_mobile",
            exp_valid,
        );
        let mut req_es = RequestHeader::build("GET", b"/v1/profile", None).expect("req");
        req_es
            .insert_header("Authorization", format!("Bearer {valid_es256}"))
            .expect("hdr");
        let id_es = authenticate_request(&policy, &apps, &req_es, &jwks)
            .await
            .expect("valid es256 after jwks refresh");
        assert_eq!(id_es.application_id, "app_mobile");
        assert_eq!(jwks_hits.load(Ordering::SeqCst), 2);
    }

    #[tokio::test]
    async fn proxy_enforces_api_key_and_jwt_end_to_end() {
        let include_ec = Arc::new(std::sync::atomic::AtomicBool::new(true));
        let (jwks_addr, _) = spawn_jwks_server(include_ec).await;
        let (upstream_addr, upstream_hits) = spawn_ok_upstream().await;

        let mut applications = HashMap::new();
        applications.insert(
            "app_mobile".to_string(),
            ApplicationConfig {
                api_key_hashes: vec![hash_api_key("mobile-secret-key")],
                ..Default::default()
            },
        );

        let snapshot = ConfigSnapshot {
            version: 1,
            checksum: format!("sha256:{}", "d".repeat(64)),
            generated_at: "2026-12-04T22:20:00Z".to_string(),
            global_threat_protection: GlobalThreatProtection::default(),
            routes: vec![build_route(
                "rt_secure",
                "/v1/secure",
                &format!("http://{upstream_addr}"),
                IdentifyAndAuthorizePolicy {
                    methods: vec![AuthMethod::ApiKey, AuthMethod::Jwt],
                    lookup_mode: LookupMode::RegisteredApps,
                    api_key_header: Some("X-API-Key".to_string()),
                    jwks_uri: Some(format!("http://{jwks_addr}/.well-known/jwks.json")),
                    jwt_issuer: Some("https://auth.internal".to_string()),
                    jwt_audience: Some("gateway-api".to_string()),
                    allowed_app_ids: vec!["app_mobile".to_string()],
                    ..Default::default()
                },
            )],
            applications,
        };

        let (proxy_addr, shutdown_tx) = spawn_proxy(snapshot).await;

        // 1) Missing credentials -> 401
        let (s_missing, head_missing, body_missing) = send_raw(
            proxy_addr,
            "GET /v1/secure HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n",
        )
        .await;
        assert_eq!(s_missing, 401);
        assert!(head_missing
            .to_ascii_lowercase()
            .contains("content-type: application/problem+json"));
        assert!(body_missing.contains(r#""status":401"#));

        // 2) Wrong API key -> 401
        let (s_bad_key, _, _) = send_raw(
            proxy_addr,
            "GET /v1/secure HTTP/1.1\r\nHost: localhost\r\nX-API-Key: nope\r\nConnection: close\r\n\r\n",
        )
        .await;
        assert_eq!(s_bad_key, 401);

        // 3) Expired JWT -> 401
        let exp_jwt = sign_rs256(
            "rsa-key-1",
            "https://auth.internal",
            "gateway-api",
            "app_mobile",
            now_epoch().saturating_sub(20),
        );
        let (s_exp, _, _) = send_raw(
            proxy_addr,
            &format!(
                "GET /v1/secure HTTP/1.1\r\nHost: localhost\r\nAuthorization: Bearer {exp_jwt}\r\nConnection: close\r\n\r\n"
            ),
        )
        .await;
        assert_eq!(s_exp, 401);
        assert_eq!(upstream_hits.load(Ordering::SeqCst), 0);

        // 4) Valid API key -> 200
        let (s_key_ok, _, b_key_ok) = send_raw(
            proxy_addr,
            "GET /v1/secure HTTP/1.1\r\nHost: localhost\r\nX-API-Key: mobile-secret-key\r\nConnection: close\r\n\r\n",
        )
        .await;
        assert_eq!(s_key_ok, 200);
        assert!(b_key_ok.contains(r#""ok":true"#));

        // 5) Valid ES256 JWT -> 200
        let ok_jwt = sign_es256(
            "ec-key-1",
            "https://auth.internal",
            "gateway-api",
            "app_mobile",
            now_epoch() + 300,
        );
        let (s_jwt_ok, _, b_jwt_ok) = send_raw(
            proxy_addr,
            &format!(
                "GET /v1/secure HTTP/1.1\r\nHost: localhost\r\nAuthorization: Bearer {ok_jwt}\r\nConnection: close\r\n\r\n"
            ),
        )
        .await;
        assert_eq!(s_jwt_ok, 200);
        assert!(b_jwt_ok.contains(r#""ok":true"#));
        assert_eq!(upstream_hits.load(Ordering::SeqCst), 2);

        let _ = shutdown_tx.send(true);
    }

    fn sign_rs256_with_claims(extra: serde_json::Map<String, serde_json::Value>) -> String {
        let mut header = Header::new(Algorithm::RS256);
        header.kid = Some("rsa-key-1".to_string());
        let mut claims = serde_json::Map::new();
        claims.insert("iss".to_string(), json!("https://auth.internal"));
        claims.insert("aud".to_string(), json!("gateway-api"));
        claims.insert("sub".to_string(), json!("app_mobile"));
        claims.insert("exp".to_string(), json!(now_epoch() + 300));
        for (k, v) in extra {
            claims.insert(k, v);
        }
        let key = EncodingKey::from_rsa_pem(TEST_RSA_PRIV_PEM.as_bytes()).expect("rsa key");
        encode(&header, &serde_json::Value::Object(claims), &key).expect("encode jwt")
    }

    #[tokio::test]
    async fn basic_auth_constant_time_and_ip_allowlist_cidr() {
        let jwks = JwksCache::default();
        let apps = HashMap::new();
        let mut basic_users = HashMap::new();
        basic_users.insert("svc_billing".to_string(), hash_api_key("billing-secret-42"));

        let basic_policy = IdentifyAndAuthorizePolicy {
            methods: vec![AuthMethod::Basic],
            lookup_mode: LookupMode::GlobalApps,
            basic_users: Some(basic_users),
            ..Default::default()
        };

        let encoded =
            base64::engine::general_purpose::STANDARD.encode("svc_billing:billing-secret-42");
        let mut req_ok = RequestHeader::build("GET", b"/v1/billing", None).expect("req");
        req_ok
            .insert_header("Authorization", format!("Basic {encoded}"))
            .expect("hdr");
        let id = authenticate_request_with_ip(&basic_policy, &apps, &req_ok, &jwks, None)
            .await
            .expect("basic auth succeeds");
        assert_eq!(id.application_id, "svc_billing");
        assert_eq!(id.method, AuthMethod::Basic);

        let bad_encoded = base64::engine::general_purpose::STANDARD.encode("svc_billing:wrong");
        let mut req_bad = RequestHeader::build("GET", b"/v1/billing", None).expect("req");
        req_bad
            .insert_header("Authorization", format!("Basic {bad_encoded}"))
            .expect("hdr");
        assert_eq!(
            authenticate_request_with_ip(&basic_policy, &apps, &req_bad, &jwks, None).await,
            Err(AuthError::InvalidCredentials)
        );

        let mut req_malformed = RequestHeader::build("GET", b"/v1/billing", None).expect("req");
        req_malformed
            .insert_header("Authorization", "Basic !!!not-base64!!!")
            .expect("hdr");
        assert_eq!(
            authenticate_request_with_ip(&basic_policy, &apps, &req_malformed, &jwks, None).await,
            Err(AuthError::InvalidCredentials)
        );

        // IP Allowlist CIDR mode
        let ip_policy = IdentifyAndAuthorizePolicy {
            methods: vec![AuthMethod::Ip],
            lookup_mode: LookupMode::GlobalApps,
            allowed_ips: Some(vec!["10.20.0.0/16".to_string(), "192.168.10.5".to_string()]),
            ..Default::default()
        };
        let req_plain = RequestHeader::build("GET", b"/v1/internal", None).expect("req");
        let id_cidr = authenticate_request_with_ip(
            &ip_policy,
            &apps,
            &req_plain,
            &jwks,
            Some("10.20.42.7".parse().expect("ip")),
        )
        .await
        .expect("cidr allowed");
        assert_eq!(id_cidr.method, AuthMethod::Ip);

        assert_eq!(
            authenticate_request_with_ip(
                &ip_policy,
                &apps,
                &req_plain,
                &jwks,
                Some("172.16.0.9".parse().expect("ip")),
            )
            .await,
            Err(AuthError::IpNotAllowed)
        );
    }

    #[tokio::test]
    async fn jwt_required_scopes_and_required_claims_enforced_with_403() {
        let include_ec = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let (jwks_addr, _) = spawn_jwks_server(include_ec).await;
        let jwks = JwksCache::new(Duration::from_secs(300));
        let apps = HashMap::new();

        let mut required_claims = HashMap::new();
        required_claims.insert("org.tier".to_string(), json!("enterprise"));
        required_claims.insert("roles".to_string(), json!("auditor"));

        let policy = IdentifyAndAuthorizePolicy {
            methods: vec![AuthMethod::Jwt],
            lookup_mode: LookupMode::RegisteredApps,
            jwks_uri: Some(format!("http://{jwks_addr}/.well-known/jwks.json")),
            jwt_issuer: Some("https://auth.internal".to_string()),
            jwt_audience: Some("gateway-api".to_string()),
            allowed_app_ids: vec!["app_mobile".to_string()],
            required_scopes: Some(vec!["orders:read".to_string(), "orders:write".to_string()]),
            required_claims: Some(required_claims),
            ..Default::default()
        };

        // 1) Valid JWT with all required scopes & claims -> succeeds
        let mut ok_claims = serde_json::Map::new();
        ok_claims.insert(
            "scope".to_string(),
            json!("orders:read orders:write profile"),
        );
        ok_claims.insert("org".to_string(), json!({ "tier": "enterprise" }));
        ok_claims.insert("roles".to_string(), json!(["ops", "auditor"]));
        let ok_jwt = sign_rs256_with_claims(ok_claims);
        let mut req_ok = RequestHeader::build("GET", b"/v1/orders", None).expect("req");
        req_ok
            .insert_header("Authorization", format!("Bearer {ok_jwt}"))
            .expect("hdr");
        assert!(authenticate_request(&policy, &apps, &req_ok, &jwks)
            .await
            .is_ok());

        // 2) Valid JWT missing required scope -> Err(InsufficientScope) -> 403
        let mut missing_scope_claims = serde_json::Map::new();
        missing_scope_claims.insert("scope".to_string(), json!("orders:read"));
        missing_scope_claims.insert("org".to_string(), json!({ "tier": "enterprise" }));
        missing_scope_claims.insert("roles".to_string(), json!(["auditor"]));
        let missing_scope_jwt = sign_rs256_with_claims(missing_scope_claims);
        let mut req_no_scope = RequestHeader::build("GET", b"/v1/orders", None).expect("req");
        req_no_scope
            .insert_header("Authorization", format!("Bearer {missing_scope_jwt}"))
            .expect("hdr");
        let err_scope = authenticate_request(&policy, &apps, &req_no_scope, &jwks)
            .await
            .expect_err("missing scope rejected");
        assert_eq!(err_scope, AuthError::InsufficientScope);
        assert_eq!(err_scope.problem_spec().status, 403);

        // 3) Valid JWT with scopes (via `scp` array) but wrong nested claim -> Err(InsufficientScope) -> 403
        let mut bad_claim_claims = serde_json::Map::new();
        bad_claim_claims.insert("scp".to_string(), json!(["orders:read", "orders:write"]));
        bad_claim_claims.insert("org".to_string(), json!({ "tier": "starter" }));
        bad_claim_claims.insert("roles".to_string(), json!(["auditor"]));
        let bad_claim_jwt = sign_rs256_with_claims(bad_claim_claims);
        let mut req_bad_claim = RequestHeader::build("GET", b"/v1/orders", None).expect("req");
        req_bad_claim
            .insert_header("Authorization", format!("Bearer {bad_claim_jwt}"))
            .expect("hdr");
        let err_claim = authenticate_request(&policy, &apps, &req_bad_claim, &jwks)
            .await
            .expect_err("wrong claim rejected");
        assert_eq!(err_claim, AuthError::InsufficientScope);
        assert_eq!(err_claim.problem_spec().status, 403);
    }

    #[tokio::test]
    async fn proxy_enforces_basic_ip_allowlist_and_jwt_scopes_end_to_end() {
        let include_ec = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let (jwks_addr, _) = spawn_jwks_server(include_ec).await;
        let (upstream_addr, upstream_hits) = spawn_ok_upstream().await;
        let upstream_url = format!("http://{upstream_addr}");

        let mut basic_users = HashMap::new();
        basic_users.insert("partner_a".to_string(), hash_api_key("partner-pw"));

        let mut required_claims = HashMap::new();
        required_claims.insert("role".to_string(), json!("editor"));

        let snapshot = ConfigSnapshot {
            version: 1,
            checksum: format!("sha256:{}", "e".repeat(64)),
            generated_at: "2026-12-05T11:35:00Z".to_string(),
            global_threat_protection: GlobalThreatProtection {
                trust_x_forwarded_for: true,
                ..Default::default()
            },
            routes: vec![
                build_route(
                    "rt_basic",
                    "/v1/basic",
                    &upstream_url,
                    IdentifyAndAuthorizePolicy {
                        methods: vec![AuthMethod::Basic],
                        lookup_mode: LookupMode::GlobalApps,
                        basic_users: Some(basic_users),
                        ..Default::default()
                    },
                ),
                build_route(
                    "rt_ip",
                    "/v1/ip-only",
                    &upstream_url,
                    IdentifyAndAuthorizePolicy {
                        methods: vec![AuthMethod::Ip],
                        lookup_mode: LookupMode::GlobalApps,
                        allowed_ips: Some(vec!["10.50.0.0/16".to_string()]),
                        ..Default::default()
                    },
                ),
                build_route(
                    "rt_jwt_scoped",
                    "/v1/jwt-scoped",
                    &upstream_url,
                    IdentifyAndAuthorizePolicy {
                        methods: vec![AuthMethod::Jwt],
                        lookup_mode: LookupMode::RegisteredApps,
                        jwks_uri: Some(format!("http://{jwks_addr}/.well-known/jwks.json")),
                        jwt_issuer: Some("https://auth.internal".to_string()),
                        jwt_audience: Some("gateway-api".to_string()),
                        allowed_app_ids: vec!["app_mobile".to_string()],
                        required_scopes: Some(vec!["orders:write".to_string()]),
                        required_claims: Some(required_claims),
                        ..Default::default()
                    },
                ),
            ],
            applications: HashMap::new(),
        };

        let (proxy_addr, shutdown_tx) = spawn_proxy(snapshot).await;

        // 1) Basic auth: bad -> 401, good -> 200
        let (s_basic_bad, _, _) = send_raw(
            proxy_addr,
            "GET /v1/basic HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n",
        )
        .await;
        assert_eq!(s_basic_bad, 401);

        let basic_tok = base64::engine::general_purpose::STANDARD.encode("partner_a:partner-pw");
        let (s_basic_ok, _, _) = send_raw(
            proxy_addr,
            &format!(
                "GET /v1/basic HTTP/1.1\r\nHost: localhost\r\nAuthorization: Basic {basic_tok}\r\nConnection: close\r\n\r\n"
            ),
        )
        .await;
        assert_eq!(s_basic_ok, 200);

        // 2) IP Allowlist CIDR: disallowed XFF -> 403, allowed CIDR XFF -> 200
        let (s_ip_deny, _, body_ip_deny) = send_raw(
            proxy_addr,
            "GET /v1/ip-only HTTP/1.1\r\nHost: localhost\r\nX-Forwarded-For: 203.0.113.10\r\nConnection: close\r\n\r\n",
        )
        .await;
        assert_eq!(s_ip_deny, 403);
        assert!(body_ip_deny.contains("ip-not-allowed"));

        let (s_ip_ok, _, _) = send_raw(
            proxy_addr,
            "GET /v1/ip-only HTTP/1.1\r\nHost: localhost\r\nX-Forwarded-For: 10.50.1.99\r\nConnection: close\r\n\r\n",
        )
        .await;
        assert_eq!(s_ip_ok, 200);

        // 3) JWT scope & claim guard: valid JWT lacking scope -> 403 insufficient-scope; matching -> 200
        let mut no_scope_claims = serde_json::Map::new();
        no_scope_claims.insert("scope".to_string(), json!("orders:read"));
        no_scope_claims.insert("role".to_string(), json!("editor"));
        let jwt_no_scope = sign_rs256_with_claims(no_scope_claims);
        let (s_jwt_403, _, body_jwt_403) = send_raw(
            proxy_addr,
            &format!(
                "GET /v1/jwt-scoped HTTP/1.1\r\nHost: localhost\r\nAuthorization: Bearer {jwt_no_scope}\r\nConnection: close\r\n\r\n"
            ),
        )
        .await;
        assert_eq!(s_jwt_403, 403);
        assert!(body_jwt_403.contains("insufficient-scope"));

        let mut ok_claims = serde_json::Map::new();
        ok_claims.insert("scope".to_string(), json!("orders:read orders:write"));
        ok_claims.insert("role".to_string(), json!("editor"));
        let jwt_ok = sign_rs256_with_claims(ok_claims);
        let (s_jwt_200, _, _) = send_raw(
            proxy_addr,
            &format!(
                "GET /v1/jwt-scoped HTTP/1.1\r\nHost: localhost\r\nAuthorization: Bearer {jwt_ok}\r\nConnection: close\r\n\r\n"
            ),
        )
        .await;
        assert_eq!(s_jwt_200, 200);
        assert_eq!(upstream_hits.load(Ordering::SeqCst), 3);

        let _ = shutdown_tx.send(true);
    }

    #[tokio::test]
    async fn api_key_grace_period_and_expiry_enforcement() {
        use crate::config::ApiKeyEntry;

        let mut apps = HashMap::new();
        apps.insert(
            "app_rotating".to_string(),
            ApplicationConfig {
                api_key_hashes: vec![
                    hash_api_key("old-grace-key"),
                    hash_api_key("new-primary-key"),
                ],
                api_key_entries: Some(vec![
                    ApiKeyEntry {
                        hash: hash_api_key("old-grace-key"),
                        expires_at: Some("2099-01-01T00:00:00Z".to_string()),
                    },
                    ApiKeyEntry {
                        hash: hash_api_key("expired-key"),
                        expires_at: Some("2020-01-01T00:00:00Z".to_string()),
                    },
                    ApiKeyEntry {
                        hash: hash_api_key("new-primary-key"),
                        expires_at: None,
                    },
                ]),
                ..Default::default()
            },
        );

        let policy = IdentifyAndAuthorizePolicy {
            methods: vec![AuthMethod::ApiKey],
            lookup_mode: LookupMode::RegisteredApps,
            api_key_header: Some("X-API-Key".to_string()),
            allowed_app_ids: vec!["app_rotating".to_string()],
            ..Default::default()
        };
        let jwks = JwksCache::default();

        // Both active primary key AND unexpired grace-period key succeed
        let mut req_new = RequestHeader::build("GET", b"/v1/test", None).expect("req");
        req_new
            .insert_header("X-API-Key", "new-primary-key")
            .expect("hdr");
        let id_new = authenticate_request(&policy, &apps, &req_new, &jwks)
            .await
            .expect("new key valid");
        assert_eq!(id_new.application_id, "app_rotating");

        let mut req_grace = RequestHeader::build("GET", b"/v1/test", None).expect("req");
        req_grace
            .insert_header("X-API-Key", "old-grace-key")
            .expect("hdr");
        let id_grace = authenticate_request(&policy, &apps, &req_grace, &jwks)
            .await
            .expect("grace key valid");
        assert_eq!(id_grace.application_id, "app_rotating");

        // Expired grace key is rejected with InvalidCredentials (401)
        let mut req_expired = RequestHeader::build("GET", b"/v1/test", None).expect("req");
        req_expired
            .insert_header("X-API-Key", "expired-key")
            .expect("hdr");
        assert_eq!(
            authenticate_request(&policy, &apps, &req_expired, &jwks).await,
            Err(AuthError::InvalidCredentials)
        );
    }

    #[tokio::test]
    async fn oauth2_bearer_jwt_validation_and_empty_issuer_resilience() {
        let include_ec = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let (jwks_addr, _hits) = spawn_jwks_server(include_ec).await;
        let jwks_cache = JwksCache::new(Duration::from_secs(60));
        let apps = HashMap::new();

        let policy = IdentifyAndAuthorizePolicy {
            methods: vec![AuthMethod::Oauth2],
            lookup_mode: LookupMode::RegisteredApps,
            jwks_uri: Some(format!("http://{jwks_addr}/.well-known/jwks.json")),
            jwt_issuer: Some("   ".to_string()),
            jwt_audience: Some(String::new()),
            allowed_app_ids: vec!["app_mobile".to_string()],
            required_scopes: Some(vec!["orders:read".to_string()]),
            ..Default::default()
        };

        let mut ok_claims = serde_json::Map::new();
        ok_claims.insert("scope".to_string(), json!("openid orders:read"));
        let token = sign_rs256_with_claims(ok_claims);

        let mut req = RequestHeader::build("GET", b"/v1/oauth", None).expect("req");
        req.insert_header("Authorization", format!("Bearer {token}"))
            .expect("hdr");

        let identity = authenticate_request(&policy, &apps, &req, &jwks_cache)
            .await
            .expect("oauth2 bearer jwt should authenticate");
        assert_eq!(identity.application_id, "app_mobile");
        assert_eq!(identity.method, AuthMethod::Oauth2);
    }

    #[tokio::test]
    async fn oauth2_introspection_and_403_invalid_token_status() {
        let hits = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let hits_clone = Arc::clone(&hits);
        let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let idp_addr = listener.local_addr().expect("addr");

        tokio::spawn(async move {
            loop {
                let Ok((mut socket, _)) = listener.accept().await else {
                    break;
                };
                let hits_req = Arc::clone(&hits_clone);
                tokio::spawn(async move {
                    let mut buf = [0_u8; 4096];
                    let n = socket.read(&mut buf).await.unwrap_or(0);
                    let raw = String::from_utf8_lossy(&buf[..n]);
                    hits_req.fetch_add(1, Ordering::SeqCst);

                    let has_auth = raw
                        .to_ascii_lowercase()
                        .contains("authorization: basic idp-secret");
                    let body = if has_auth && raw.contains("token=opaque-good-token") {
                        r#"{"active":true,"client_id":"app_partner","sub":"svc-billing","scope":"orders:read orders:write","iss":"https://idp.internal"}"#
                    } else {
                        r#"{"active":false}"#
                    };
                    let resp = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                        body.len(),
                        body
                    );
                    let _ = socket.write_all(resp.as_bytes()).await;
                    let _ = socket.shutdown().await;
                });
            }
        });

        let jwks_cache = JwksCache::new(Duration::from_secs(60));
        let apps = HashMap::new();
        let policy = IdentifyAndAuthorizePolicy {
            methods: vec![AuthMethod::Oauth2],
            lookup_mode: LookupMode::RegisteredApps,
            introspection_uri: Some(format!("http://{idp_addr}/oauth2/introspect")),
            introspection_auth_header: Some("Basic idp-secret".to_string()),
            introspection_cache_ttl_secs: Some(60),
            invalid_token_status: Some(403),
            jwt_issuer: Some("https://idp.internal".to_string()),
            allowed_app_ids: vec!["app_partner".to_string()],
            required_scopes: Some(vec!["orders:read".to_string()]),
            ..Default::default()
        };

        // 1) Valid opaque token authenticates via RFC 7662 introspection and caches result
        let mut req_ok = RequestHeader::build("GET", b"/v1/orders", None).expect("req");
        req_ok
            .insert_header("Authorization", "Bearer opaque-good-token")
            .expect("hdr");
        let id1 = authenticate_request(&policy, &apps, &req_ok, &jwks_cache)
            .await
            .expect("introspection should succeed");
        assert_eq!(id1.application_id, "app_partner");
        assert_eq!(id1.method, AuthMethod::Oauth2);
        assert_eq!(hits.load(Ordering::SeqCst), 1);

        // Second call uses lock-free cache -> zero extra IDP calls
        let id2 = authenticate_request(&policy, &apps, &req_ok, &jwks_cache)
            .await
            .expect("cached introspection should succeed");
        assert_eq!(id2.application_id, "app_partner");
        assert_eq!(hits.load(Ordering::SeqCst), 1);

        // 2) Inactive token fails and maps to configured 403 Forbidden
        let mut req_bad = RequestHeader::build("GET", b"/v1/orders", None).expect("req");
        req_bad
            .insert_header("Authorization", "Bearer opaque-revoked-token")
            .expect("hdr");
        let err = authenticate_request(&policy, &apps, &req_bad, &jwks_cache)
            .await
            .expect_err("revoked token should fail");
        assert_eq!(err, AuthError::InvalidCredentials);
        let spec = err.problem_spec_for_policy(&policy);
        assert_eq!(spec.status, 403);
        assert_eq!(spec.title, "Forbidden");
    }
}
