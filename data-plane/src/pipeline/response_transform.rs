use crate::config::ResponseProcessingPolicy;
use pingora::http::ResponseHeader;
use pingora::Result;
use serde_json::Value;

const MASK_REPLACEMENT: &str = "***MASKED***";

/// Applies Stage 7 Response Processing rules (`strip_headers` and `cors`)
/// onto the outgoing response header.
pub fn apply_response_processing(
    response: &mut ResponseHeader,
    policy: &ResponseProcessingPolicy,
    request_origin: Option<&str>,
) -> Result<()> {
    if let Some(strip_headers) = &policy.strip_headers {
        for name in strip_headers {
            response.remove_header(name);
        }
    }

    if let Some(cors) = &policy.cors {
        if let Some(origin) = resolve_allowed_origin(&cors.allow_origins, request_origin) {
            response.insert_header("Access-Control-Allow-Origin", origin.as_str())?;
            if origin != "*" {
                response.insert_header("Vary", "Origin")?;
            }
        }
        if !cors.allow_methods.is_empty() {
            response.insert_header(
                "Access-Control-Allow-Methods",
                cors.allow_methods.join(", "),
            )?;
        }
        response.insert_header(
            "Access-Control-Allow-Headers",
            "Content-Type, Authorization, X-API-Key, X-Request-ID",
        )?;
    }

    Ok(())
}

fn resolve_allowed_origin(
    allow_origins: &[String],
    request_origin: Option<&str>,
) -> Option<String> {
    if allow_origins.iter().any(|o| o == "*") {
        return Some("*".to_string());
    }
    let origin = request_origin?.trim();
    if origin.is_empty() {
        return None;
    }
    if allow_origins
        .iter()
        .any(|allowed| allowed.eq_ignore_ascii_case(origin))
    {
        Some(origin.to_string())
    } else {
        None
    }
}

/// Recursively masks any JSON object key matching `mask_fields`
/// (case-insensitive) with `"***MASKED***"`.
pub fn mask_json_value(value: &mut Value, mask_fields: &[String]) {
    if mask_fields.is_empty() {
        return;
    }
    match value {
        Value::Object(map) => {
            for (k, v) in map.iter_mut() {
                if mask_fields
                    .iter()
                    .any(|field| field.eq_ignore_ascii_case(k))
                {
                    *v = Value::String(MASK_REPLACEMENT.to_string());
                } else {
                    mask_json_value(v, mask_fields);
                }
            }
        }
        Value::Array(items) => {
            for item in items.iter_mut() {
                mask_json_value(item, mask_fields);
            }
        }
        _ => {}
    }
}

/// Parses raw JSON bytes and masks all matching `mask_fields`.
pub fn mask_json_bytes(raw: &[u8], mask_fields: &[String]) -> Option<Value> {
    let mut parsed: Value = serde_json::from_slice(raw).ok()?;
    mask_json_value(&mut parsed, mask_fields);
    Some(parsed)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::CorsPolicy;

    #[test]
    fn applies_cors_and_strips_custom_headers() {
        let mut resp = ResponseHeader::build(200, None).expect("resp header");
        resp.insert_header("Server", "nginx/1.25").expect("hdr");
        resp.insert_header("X-Powered-By", "Express").expect("hdr");
        resp.insert_header("X-Internal-Node", "pod-7").expect("hdr");

        let policy = ResponseProcessingPolicy {
            cors: Some(CorsPolicy {
                allow_origins: vec!["https://app.example.com".to_string()],
                allow_methods: vec!["GET".to_string(), "POST".to_string()],
            }),
            strip_headers: Some(vec![
                "Server".to_string(),
                "X-Powered-By".to_string(),
                "X-Internal-Node".to_string(),
            ]),
        };

        apply_response_processing(&mut resp, &policy, Some("https://app.example.com"))
            .expect("apply response processing");

        assert!(resp.headers.get("server").is_none());
        assert!(resp.headers.get("x-powered-by").is_none());
        assert!(resp.headers.get("x-internal-node").is_none());
        assert_eq!(
            resp.headers
                .get("access-control-allow-origin")
                .and_then(|v| v.to_str().ok()),
            Some("https://app.example.com")
        );
        assert_eq!(
            resp.headers
                .get("access-control-allow-methods")
                .and_then(|v| v.to_str().ok()),
            Some("GET, POST")
        );
    }

    #[test]
    fn masks_pii_fields_recursively() {
        let raw = br#"{"user":{"email":"a@b.com","card_number":"4111-1111-1111-1111"},"password":"secret","items":[{"card_number":"5500"}]}"#;
        let masked = mask_json_bytes(raw, &["card_number".to_string(), "password".to_string()])
            .expect("json");
        assert_eq!(masked["user"]["card_number"], MASK_REPLACEMENT);
        assert_eq!(masked["password"], MASK_REPLACEMENT);
        assert_eq!(masked["items"][0]["card_number"], MASK_REPLACEMENT);
        assert_eq!(masked["user"]["email"], "a@b.com");
    }
}
