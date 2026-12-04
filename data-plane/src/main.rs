use gateway_data_plane::config::state::load_initial_state;
use gateway_data_plane::pipeline::GatewayProxy;
use pingora::proxy::http_proxy_service;
use pingora::server::Server;
use std::path::PathBuf;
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

    let mut proxy_service =
        http_proxy_service(&server.configuration, GatewayProxy::new(shared_state));
    proxy_service.add_tcp(&listen_addr);
    server.add_service(proxy_service);
    server.run_forever();
}
