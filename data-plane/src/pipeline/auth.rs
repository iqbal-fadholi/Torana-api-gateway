use crate::config::{ApplicationConfig, AuthMethod, IdentifyAndAuthorizePolicy, LookupMode};
use crate::pipeline::error_handler::ProblemSpec;
use arc_swap::ArcSwap;
use jsonwebtoken::jwk::JwkSet;
use jsonwebtoken::{decode, decode_header, Algorithm, DecodingKey, Validation};
use pingora::http::RequestHeader;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fmt::Write as _;
use std::sync::Arc;
use std::time::{Duration, Instant};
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
    JwksUnavailable,
}

impl AuthError {
    /// Maps this Stage 3 error to a sanitized Stage 8 [`ProblemSpec`].
    pub fn problem_spec(&self) -> ProblemSpec {
        match self {
            Self::MissingCredentials => ProblemSpec::for_status(401),
            Self::InvalidCredentials => ProblemSpec {
                status: 401,
                problem_type: "https://custom-api-gateway.internal/errors/invalid-credentials",
                title: "Unauthorized",
                detail: "Provided authentication credentials are invalid or expired",
            },
            Self::ForbiddenApp => ProblemSpec {
                status: 403,
                problem_type: "https://custom-api-gateway.internal/errors/forbidden-application",
                title: "Forbidden",
                detail: "Application is not authorized to access this API route",
            },
            Self::JwksUnavailable => ProblemSpec {
                status: 502,
                problem_type: "https://custom-api-gateway.internal/errors/jwks-unavailable",
                title: "Bad Gateway",
                detail: "Unable to retrieve identity provider signing keys",
            },
        }
    }
}

#[derive(Debug, Clone)]
struct CachedJwks {
    jwk_set: JwkSet,
    fetched_at: Instant,
}

/// Lock-free in-memory JWKS cache backed by `ArcSwap`, with single-flight
/// refresh coordination on cache miss, expiry, or key rotation.
pub struct JwksCache {
    entries: ArcSwap<HashMap<String, CachedJwks>>,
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
            refresh_lock: Mutex::new(()),
            client,
            ttl,
        }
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

/// Evaluates Stage 3 Identify & Authorize against an incoming HTTP request.
pub async fn authenticate_request(
    policy: &IdentifyAndAuthorizePolicy,
    applications: &HashMap<String, ApplicationConfig>,
    req: &RequestHeader,
    jwks_cache: &JwksCache,
) -> Result<AuthIdentity, AuthError> {
    let supports_api_key = policy.methods.contains(&AuthMethod::ApiKey);
    let supports_jwt = policy.methods.contains(&AuthMethod::Jwt);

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

    if let Some(raw_key) = api_key {
        return authenticate_api_key(policy, applications, raw_key);
    }

    if let Some(token) = bearer_token {
        return authenticate_jwt(policy, applications, token, jwks_cache).await;
    }

    if policy.lookup_mode == LookupMode::DefaultApp {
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

fn authenticate_api_key(
    policy: &IdentifyAndAuthorizePolicy,
    applications: &HashMap<String, ApplicationConfig>,
    raw_key: &str,
) -> Result<AuthIdentity, AuthError> {
    let candidate_hash = hash_api_key(raw_key);
    let mut matched_app_id: Option<&str> = None;

    for (app_id, app_cfg) in applications {
        let mut app_matched = false;
        for stored_hash in &app_cfg.api_key_hashes {
            if constant_time_hash_matches(&candidate_hash, stored_hash) {
                app_matched = true;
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
    if let Some(ref iss) = policy.jwt_issuer {
        validation.set_issuer(&[iss]);
    }
    if let Some(ref aud) = policy.jwt_audience {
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

    Ok(AuthIdentity {
        application_id: resolved_app_id,
        consumer_name,
        method: AuthMethod::Jwt,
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
            },
            effective_policy: EffectivePolicy {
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
                plan_rate_limit_rpm: None,
                plan_monthly_quota: None,
            },
        );
        apps.insert(
            "app_other".to_string(),
            ApplicationConfig {
                api_key_hashes: vec![hash_api_key("other-key-2")],
                plan_rate_limit_rpm: None,
                plan_monthly_quota: None,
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
                plan_rate_limit_rpm: None,
                plan_monthly_quota: None,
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
}
