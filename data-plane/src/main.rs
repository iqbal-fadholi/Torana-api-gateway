use gateway_data_plane::config::state::load_initial_state;
use gateway_data_plane::config::sync::{ConfigSyncConfig, ConfigSyncService};
use gateway_data_plane::pipeline::resilience::ServiceDiscoveryService;
use gateway_data_plane::pipeline::GatewayProxy;
use gateway_data_plane::telemetry::metrics::{
    admin_addr_from_env, AdminMetricsService, GatewayMetrics,
};
use pingora::proxy::http_proxy_service;
use pingora::server::Server;
use pingora::services::background::background_service;
use std::path::PathBuf;
use std::sync::Arc;
use tracing::{error, info};

fn main() {
    tracing_subscriber::fmt().json().init();

    let config_path = std::env::var("GATEWAY_CONFIG_PATH")
        .ok()
        .filter(|value| !value.trim().is_empty())
        .map(PathBuf::from);
    let listen_addr = std::env::var("GATEWAY_LISTEN_ADDR")
        .ok()
        .filter(|value| !value.trim().is_empty())
        .unwrap_or_else(|| "0.0.0.0:8080".to_string());

    let shared_state = match load_initial_state(config_path.as_deref()) {
        Ok(state) => state,
        Err(err) => {
            error!(error = %err, "failed to load initial gateway configuration snapshot");
            std::process::exit(1);
        }
    };

    let current = shared_state.load();
    info!(
        version = current.version(),
        route_count = current.route_count(),
        listen_addr = %listen_addr,
        "starting gateway-data-plane Pingora HTTP proxy"
    );

    let mut server = match Server::new(None) {
        Ok(srv) => srv,
        Err(err) => {
            error!(error = %err, "failed to initialize Pingora server");
            std::process::exit(1);
        }
    };
    server.bootstrap();

    if let Some(sync_cfg) = ConfigSyncConfig::from_env() {
        info!(
            control_plane_url = %sync_cfg.control_plane_url,
            redis_url = %sync_cfg.redis_url,
            pubsub_channel = %sync_cfg.pubsub_channel,
            poll_interval_secs = sync_cfg.poll_interval.as_secs(),
            "registering zero-downtime config sync background service"
        );
        match ConfigSyncService::new(sync_cfg, Arc::clone(&shared_state)) {
            Ok(sync_service) => {
                server.add_service(background_service("config-sync", sync_service));
            }
            Err(err) => {
                error!(error = %err, "failed to initialize config sync service");
                std::process::exit(1);
            }
        }
    }

    let redis_url = std::env::var("REDIS_URL")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "redis://127.0.0.1:6379".to_string());
    let shared_metrics = Arc::new(GatewayMetrics::default());
    let admin_addr = admin_addr_from_env();
    let proxy = GatewayProxy::with_metrics(
        Arc::clone(&shared_state),
        Arc::clone(&shared_metrics),
        redis_url,
        "gw",
    );

    server.add_service(background_service(
        "service-discovery",
        ServiceDiscoveryService::new(Arc::clone(&shared_state), proxy.discovery_registry()),
    ));

    server.add_service(background_service(
        "admin-metrics",
        AdminMetricsService::new(admin_addr, shared_metrics, shared_state)
            .with_runtime_probes(proxy.circuit_breaker(), proxy.redis_client()),
    ));

    let mut proxy_service = http_proxy_service(&server.configuration, proxy);
    proxy_service.add_tcp(&listen_addr);
    server.add_service(proxy_service);
    server.run_forever();
}
