use crate::config::{CircuitBreakerPolicy, RetryPolicy};
use arc_swap::ArcSwap;
use pingora::http::RequestHeader;
use pingora::{Error, ErrorSource, ErrorType};
use std::collections::HashMap;
use std::sync::atomic::{AtomicU32, AtomicU64, AtomicU8, Ordering};
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tracing::{info, warn};

/// Circuit breaker state for a single upstream target URL.
#[repr(u8)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CircuitState {
    Closed = 0,
    Open = 1,
    HalfOpen = 2,
}

impl CircuitState {
    fn from_u8(raw: u8) -> Self {
        match raw {
            1 => Self::Open,
            2 => Self::HalfOpen,
            _ => Self::Closed,
        }
    }
}

/// Lock-free atomic passive health-check and circuit-breaker state for one
/// upstream target.
#[derive(Debug)]
pub struct UpstreamCircuitState {
    state: AtomicU8,
    consecutive_failures: AtomicU32,
    opened_at_ms: AtomicU64,
    half_open_in_flight: AtomicU32,
    half_open_successes: AtomicU32,
}

impl Default for UpstreamCircuitState {
    fn default() -> Self {
        Self {
            state: AtomicU8::new(CircuitState::Closed as u8),
            consecutive_failures: AtomicU32::new(0),
            opened_at_ms: AtomicU64::new(0),
            half_open_in_flight: AtomicU32::new(0),
            half_open_successes: AtomicU32::new(0),
        }
    }
}

/// Lock-free registry of per-upstream circuit-breaker states backed by
/// [`ArcSwap`].
#[derive(Debug, Default)]
pub struct CircuitBreakerRegistry {
    entries: ArcSwap<HashMap<String, Arc<UpstreamCircuitState>>>,
}

impl CircuitBreakerRegistry {
    /// Returns the existing [`UpstreamCircuitState`] for `upstream_url`, or
    /// atomically inserts a fresh one using lock-free `ArcSwap::rcu`.
    fn get_or_insert(&self, upstream_url: &str) -> Arc<UpstreamCircuitState> {
        let current = self.entries.load();
        if let Some(entry) = current.get(upstream_url) {
            return Arc::clone(entry);
        }

        let created = Arc::new(UpstreamCircuitState::default());
        let key = upstream_url.to_string();
        self.entries.rcu(|map| {
            if map.contains_key(&key) {
                return (**map).clone();
            }
            let mut next = (**map).clone();
            next.insert(key.clone(), Arc::clone(&created));
            next
        });

        self.entries
            .load()
            .get(upstream_url)
            .cloned()
            .unwrap_or(created)
    }

    /// Returns the current [`CircuitState`] for `upstream_url` (`Closed` if
    /// never seen).
    pub fn state_of(&self, upstream_url: &str) -> CircuitState {
        let guard = self.entries.load();
        guard
            .get(upstream_url)
            .map_or(CircuitState::Closed, |entry| {
                CircuitState::from_u8(entry.state.load(Ordering::Acquire))
            })
    }

    /// Returns `(healthy_count, total_count, open_circuits)` across the given
    /// configured upstream URLs (treating `Open` circuits as unhealthy).
    pub fn upstream_health_summary(
        &self,
        configured_upstreams: &[String],
    ) -> (usize, usize, Vec<String>) {
        let guard = self.entries.load();
        let mut open_circuits = Vec::new();
        for url in configured_upstreams {
            if let Some(entry) = guard.get(url) {
                if CircuitState::from_u8(entry.state.load(Ordering::Acquire)) == CircuitState::Open
                {
                    open_circuits.push(url.clone());
                }
            }
        }
        let total = configured_upstreams.len();
        let healthy = total.saturating_sub(open_circuits.len());
        (healthy, total, open_circuits)
    }

    /// Returns `true` if `upstream_url` is allowed to serve a request at the
    /// current wall-clock time.
    pub fn allow_request(&self, upstream_url: &str, policy: &CircuitBreakerPolicy) -> bool {
        self.allow_request_at(upstream_url, policy, current_epoch_ms())
    }

    /// Deterministic timestamp variant of [`Self::allow_request`].
    pub fn allow_request_at(
        &self,
        upstream_url: &str,
        policy: &CircuitBreakerPolicy,
        now_ms: u64,
    ) -> bool {
        let guard = self.entries.load();
        let Some(entry) = guard.get(upstream_url) else {
            return true;
        };

        let current_state = CircuitState::from_u8(entry.state.load(Ordering::Acquire));
        match current_state {
            CircuitState::Closed => true,
            CircuitState::Open => {
                let opened_at = entry.opened_at_ms.load(Ordering::Acquire);
                if now_ms.saturating_sub(opened_at) < policy.open_duration_ms {
                    return false;
                }

                if entry
                    .state
                    .compare_exchange(
                        CircuitState::Open as u8,
                        CircuitState::HalfOpen as u8,
                        Ordering::AcqRel,
                        Ordering::Acquire,
                    )
                    .is_ok()
                {
                    entry.half_open_in_flight.store(1, Ordering::Release);
                    entry.half_open_successes.store(0, Ordering::Release);
                    info!(
                        upstream = %upstream_url,
                        "circuit breaker transitioned OPEN -> HALF_OPEN for probe"
                    );
                    return true;
                }

                try_acquire_half_open_slot(entry, policy.effective_half_open_max())
            }
            CircuitState::HalfOpen => {
                try_acquire_half_open_slot(entry, policy.effective_half_open_max())
            }
        }
    }

    /// Records a successful upstream response for `upstream_url`.
    pub fn record_success(&self, upstream_url: &str, policy: &CircuitBreakerPolicy) {
        let entry = self.get_or_insert(upstream_url);
        entry.consecutive_failures.store(0, Ordering::Release);

        if CircuitState::from_u8(entry.state.load(Ordering::Acquire)) == CircuitState::HalfOpen {
            saturating_dec(&entry.half_open_in_flight);
            let successes = entry.half_open_successes.fetch_add(1, Ordering::AcqRel) + 1;
            if successes >= policy.effective_half_open_max()
                && entry
                    .state
                    .compare_exchange(
                        CircuitState::HalfOpen as u8,
                        CircuitState::Closed as u8,
                        Ordering::AcqRel,
                        Ordering::Acquire,
                    )
                    .is_ok()
            {
                entry.half_open_in_flight.store(0, Ordering::Release);
                entry.half_open_successes.store(0, Ordering::Release);
                info!(
                    upstream = %upstream_url,
                    "circuit breaker recovered HALF_OPEN -> CLOSED"
                );
            }
        }
    }

    /// Records a failed upstream attempt at the current wall-clock time.
    pub fn record_failure(&self, upstream_url: &str, policy: &CircuitBreakerPolicy) {
        self.record_failure_at(upstream_url, policy, current_epoch_ms());
    }

    /// Deterministic timestamp variant of [`Self::record_failure`].
    pub fn record_failure_at(
        &self,
        upstream_url: &str,
        policy: &CircuitBreakerPolicy,
        now_ms: u64,
    ) {
        let entry = self.get_or_insert(upstream_url);
        let state = CircuitState::from_u8(entry.state.load(Ordering::Acquire));

        match state {
            CircuitState::HalfOpen => {
                saturating_dec(&entry.half_open_in_flight);
                entry.opened_at_ms.store(now_ms, Ordering::Release);
                entry
                    .state
                    .store(CircuitState::Open as u8, Ordering::Release);
                entry.half_open_successes.store(0, Ordering::Release);
                warn!(
                    upstream = %upstream_url,
                    "half-open probe failed; circuit breaker re-opened"
                );
            }
            CircuitState::Closed => {
                let failures = entry.consecutive_failures.fetch_add(1, Ordering::AcqRel) + 1;
                if failures >= policy.failure_threshold {
                    entry.opened_at_ms.store(now_ms, Ordering::Release);
                    entry
                        .state
                        .store(CircuitState::Open as u8, Ordering::Release);
                    warn!(
                        upstream = %upstream_url,
                        consecutive_failures = failures,
                        open_duration_ms = policy.open_duration_ms,
                        "circuit breaker tripped CLOSED -> OPEN"
                    );
                }
            }
            CircuitState::Open => {
                entry.opened_at_ms.store(now_ms, Ordering::Release);
            }
        }
    }
}

fn try_acquire_half_open_slot(entry: &UpstreamCircuitState, max_probes: u32) -> bool {
    entry
        .half_open_in_flight
        .fetch_update(Ordering::AcqRel, Ordering::Acquire, |current| {
            if current < max_probes {
                Some(current + 1)
            } else {
                None
            }
        })
        .is_ok()
}

fn saturating_dec(counter: &AtomicU32) {
    let _ = counter.fetch_update(Ordering::AcqRel, Ordering::Acquire, |current| {
        Some(current.saturating_sub(1))
    });
}

fn current_epoch_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| u64::try_from(d.as_millis()).unwrap_or(u64::MAX))
        .unwrap_or(0)
}

/// Returns `true` if `req` is eligible for automatic retries (idempotent HTTP
/// method or opt-in idempotency header) and `retry_attempt < max_retries`.
pub fn can_retry_request(
    req: &RequestHeader,
    retry_policy: Option<&RetryPolicy>,
    retry_attempt: u32,
) -> bool {
    let Some(policy) = retry_policy else {
        return false;
    };
    if retry_attempt >= u32::from(policy.effective_max_retries()) {
        return false;
    }

    if req.method.is_idempotent() {
        return true;
    }

    if let Some(header_name) = policy.retry_non_idempotent_with_header.as_deref() {
        let trimmed = header_name.trim();
        if !trimmed.is_empty() && req.headers.get(trimmed).is_some() {
            return true;
        }
    }

    if req.headers.get("x-idempotency-key").is_some() {
        return true;
    }

    req.headers
        .get("x-retry-enabled")
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| v.trim().eq_ignore_ascii_case("true"))
}

/// Computes exponential backoff duration for retry `retry_attempt` (1-indexed).
pub fn backoff_duration(policy: &RetryPolicy, retry_attempt: u32) -> Duration {
    let exp = retry_attempt.saturating_sub(1).min(10);
    let delay_ms = policy
        .effective_backoff_ms()
        .saturating_mul(1_u64 << exp)
        .min(policy.effective_max_backoff_ms());
    Duration::from_millis(delay_ms)
}

/// Returns `true` when a Pingora proxy error represents an upstream failure
/// eligible for retry under `retry_policy`.
pub fn is_retryable_error(err: &Error, retry_policy: Option<&RetryPolicy>) -> bool {
    if *err.esource() == ErrorSource::Downstream {
        return false;
    }
    match err.etype() {
        ErrorType::HTTPStatus(code) => retry_policy.is_some_and(|rp| rp.matches_status(*code)),
        ErrorType::ConnectTimedout
        | ErrorType::ConnectError
        | ErrorType::ConnectRefused
        | ErrorType::ReadTimedout
        | ErrorType::WriteTimedout
        | ErrorType::ConnectionClosed
        | ErrorType::ConnectProxyFailure
        | ErrorType::TLSHandshakeFailure => true,
        _ => *err.esource() == ErrorSource::Upstream,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn circuit_breaker_transitions_closed_open_half_open_and_recovers() {
        let registry = CircuitBreakerRegistry::default();
        let policy = CircuitBreakerPolicy {
            failure_threshold: 3,
            open_duration_ms: 1000,
            half_open_max_requests: Some(1),
        };
        let upstream = "http://127.0.0.1:9901";

        assert_eq!(registry.state_of(upstream), CircuitState::Closed);
        assert!(registry.allow_request_at(upstream, &policy, 100));

        // 2 failures remain Closed; 3rd failure trips to Open
        registry.record_failure_at(upstream, &policy, 110);
        assert_eq!(registry.state_of(upstream), CircuitState::Closed);
        registry.record_failure_at(upstream, &policy, 120);
        assert_eq!(registry.state_of(upstream), CircuitState::Closed);
        registry.record_failure_at(upstream, &policy, 130);
        assert_eq!(registry.state_of(upstream), CircuitState::Open);

        // Requests blocked while open_duration_ms has not elapsed
        assert!(!registry.allow_request_at(upstream, &policy, 500));
        assert!(!registry.allow_request_at(upstream, &policy, 1129));

        // Once open_duration_ms elapses (130 + 1000 = 1130), first request becomes HalfOpen probe
        assert!(registry.allow_request_at(upstream, &policy, 1130));
        assert_eq!(registry.state_of(upstream), CircuitState::HalfOpen);
        // Concurrent second request while probe is in-flight is rejected
        assert!(!registry.allow_request_at(upstream, &policy, 1135));

        // Failed probe re-opens circuit immediately
        registry.record_failure_at(upstream, &policy, 1140);
        assert_eq!(registry.state_of(upstream), CircuitState::Open);
        assert!(!registry.allow_request_at(upstream, &policy, 1500));

        // After another open_duration_ms, probe succeeds and recovers to Closed
        assert!(registry.allow_request_at(upstream, &policy, 2140));
        assert_eq!(registry.state_of(upstream), CircuitState::HalfOpen);
        registry.record_success(upstream, &policy);
        assert_eq!(registry.state_of(upstream), CircuitState::Closed);
        assert!(registry.allow_request_at(upstream, &policy, 2150));
    }

    #[test]
    fn exponential_backoff_and_idempotent_retry_rules() {
        let policy = RetryPolicy {
            max_retries: Some(3),
            backoff_ms: Some(25),
            max_backoff_ms: Some(80),
            retry_on_statuses: None,
            retry_non_idempotent_with_header: Some("X-Custom-Idem".to_string()),
        };

        assert_eq!(backoff_duration(&policy, 1), Duration::from_millis(25));
        assert_eq!(backoff_duration(&policy, 2), Duration::from_millis(50));
        assert_eq!(backoff_duration(&policy, 3), Duration::from_millis(80)); // capped

        let get_req = RequestHeader::build("GET", b"/v1/items", None).expect("get");
        assert!(can_retry_request(&get_req, Some(&policy), 0));
        assert!(can_retry_request(&get_req, Some(&policy), 2));
        assert!(!can_retry_request(&get_req, Some(&policy), 3));

        let post_req = RequestHeader::build("POST", b"/v1/items", None).expect("post");
        assert!(!can_retry_request(&post_req, Some(&policy), 0));

        let mut post_optin = RequestHeader::build("POST", b"/v1/items", None).expect("post");
        post_optin
            .insert_header("X-Custom-Idem", "abc-123")
            .expect("hdr");
        assert!(can_retry_request(&post_optin, Some(&policy), 0));
    }
}
