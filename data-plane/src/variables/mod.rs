use crate::pipeline::auth::AuthIdentity;
use http::HeaderMap;
use serde_json::Value;
use std::collections::HashMap;
use std::net::IpAddr;
use std::time::{SystemTime, UNIX_EPOCH};

/// Read-only request, auth, and system context used to resolve Variable
/// Framework placeholders (`${request.*}`, `${auth.*}`, `${system.*}`).
pub struct VariableContext<'a> {
    pub request_id: &'a str,
    pub client_ip: Option<IpAddr>,
    pub headers: &'a HeaderMap,
    pub query: Option<&'a str>,
    pub path_params: &'a HashMap<String, String>,
    pub auth: Option<&'a AuthIdentity>,
    pub timestamp: String,
}

impl<'a> VariableContext<'a> {
    /// Builds a [`VariableContext`] with the current UTC RFC 3339 timestamp.
    pub fn new(
        request_id: &'a str,
        client_ip: Option<IpAddr>,
        headers: &'a HeaderMap,
        query: Option<&'a str>,
        path_params: &'a HashMap<String, String>,
        auth: Option<&'a AuthIdentity>,
    ) -> Self {
        Self {
            request_id,
            client_ip,
            headers,
            query,
            path_params,
            auth,
            timestamp: current_utc_rfc3339(),
        }
    }

    /// Resolves a single variable expression (without `${` and `}`).
    pub fn lookup(&self, expr: &str) -> Option<String> {
        if expr == "system.request_id" {
            return Some(self.request_id.to_string());
        }
        if expr == "system.timestamp" {
            return Some(self.timestamp.clone());
        }
        if expr == "request.client_ip" {
            return self.client_ip.map(|ip| ip.to_string());
        }
        if let Some(header_name) = expr.strip_prefix("request.headers.") {
            return self
                .headers
                .get(header_name)
                .and_then(|v| v.to_str().ok())
                .map(ToString::to_string);
        }
        if let Some(query_key) = expr.strip_prefix("request.query.") {
            return extract_query_param(self.query, query_key).map(ToString::to_string);
        }
        if let Some(path_key) = expr.strip_prefix("request.path.") {
            return self.path_params.get(path_key).cloned();
        }
        if let Some(auth) = self.auth {
            if expr == "auth.application_id" {
                return Some(auth.application_id.clone());
            }
            if expr == "auth.consumer_name" {
                return Some(auth.consumer_name.clone());
            }
            if let Some(claim_path) = expr.strip_prefix("auth.jwt.claims.") {
                return lookup_claim_path(&auth.jwt_claims, claim_path);
            }
        }
        None
    }
}

/// Replaces all `${...}` placeholders in `template` using `ctx`.
/// Unknown or unset placeholders resolve to an empty string.
pub fn resolve_template(template: &str, ctx: &VariableContext<'_>) -> String {
    if !template.contains("${") {
        return template.to_string();
    }

    let mut out = String::with_capacity(template.len());
    let mut rest = template;
    while let Some(start) = rest.find("${") {
        out.push_str(&rest[..start]);
        let after_open = &rest[start + 2..];
        let Some(end) = after_open.find('}') else {
            out.push_str(&rest[start..]);
            return out;
        };
        let expr = after_open[..end].trim();
        if let Some(resolved) = ctx.lookup(expr) {
            out.push_str(&resolved);
        }
        rest = &after_open[end + 1..];
    }
    out.push_str(rest);
    out
}

fn extract_query_param<'a>(query: Option<&'a str>, key: &str) -> Option<&'a str> {
    let raw = query?;
    for pair in raw.split('&') {
        if let Some((k, v)) = pair.split_once('=') {
            if k == key {
                return Some(v);
            }
        } else if pair == key {
            return Some("");
        }
    }
    None
}

fn lookup_claim_path(claims: &HashMap<String, Value>, path: &str) -> Option<String> {
    if let Some(direct) = claims.get(path) {
        return json_value_to_string(direct);
    }

    let mut segments = path.split('.');
    let first = segments.next()?;
    let mut current = claims.get(first)?;
    for segment in segments {
        current = current.get(segment)?;
    }
    json_value_to_string(current)
}

fn json_value_to_string(value: &Value) -> Option<String> {
    match value {
        Value::Null => None,
        Value::String(s) => Some(s.clone()),
        Value::Number(n) => Some(n.to_string()),
        Value::Bool(b) => Some(b.to_string()),
        other => Some(other.to_string()),
    }
}

fn current_utc_rfc3339() -> String {
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    format_unix_secs_rfc3339(secs)
}

fn format_unix_secs_rfc3339(secs: u64) -> String {
    let days = (secs / 86_400) as i64;
    let rem = secs % 86_400;
    let hour = rem / 3600;
    let minute = (rem % 3600) / 60;
    let second = rem % 60;

    // Howard Hinnant's civil-from-days algorithm (UTC proleptic Gregorian)
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = y + i64::from(m <= 2);

    format!("{year:04}-{m:02}-{d:02}T{hour:02}:{minute:02}:{second:02}Z")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::AuthMethod;
    use http::header::{HeaderName, HeaderValue};

    #[test]
    fn resolves_request_auth_and_system_variables() {
        let mut headers = HeaderMap::new();
        headers.insert(
            HeaderName::from_static("x-tenant-id"),
            HeaderValue::from_static("acme-corp"),
        );
        let mut path_params = HashMap::new();
        path_params.insert("order_id".to_string(), "ord-77".to_string());

        let mut jwt_claims = HashMap::new();
        jwt_claims.insert("sub".to_string(), Value::String("user-42".to_string()));
        jwt_claims.insert(
            "org".to_string(),
            serde_json::json!({ "tier": "enterprise" }),
        );

        let auth = AuthIdentity {
            application_id: "app_mobile_id".to_string(),
            consumer_name: "Mobile App".to_string(),
            method: AuthMethod::Jwt,
            jwt_claims,
        };

        let ctx = VariableContext::new(
            "req-1234",
            Some("198.51.100.10".parse().expect("ip")),
            &headers,
            Some("currency=USD&region=id"),
            &path_params,
            Some(&auth),
        );

        assert_eq!(
            resolve_template(
                "app=${auth.application_id};user=${auth.jwt.claims.sub};tier=${auth.jwt.claims.org.tier};order=${request.path.order_id};tenant=${request.headers.X-Tenant-Id};cur=${request.query.currency};ip=${request.client_ip};id=${system.request_id}",
                &ctx
            ),
            "app=app_mobile_id;user=user-42;tier=enterprise;order=ord-77;tenant=acme-corp;cur=USD;ip=198.51.100.10;id=req-1234"
        );
        assert!(ctx.lookup("system.timestamp").is_some());
        assert_eq!(
            resolve_template("missing=${auth.jwt.claims.none}", &ctx),
            "missing="
        );
    }
}
