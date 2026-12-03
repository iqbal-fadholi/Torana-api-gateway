use gateway_data_plane::config::state::load_initial_state;
use std::path::PathBuf;
use tracing::{error, info};

fn main() {
    tracing_subscriber::fmt().json().init();

    let config_path = std::env::var("GATEWAY_CONFIG_PATH")
        .ok()
        .filter(|value| !value.trim().is_empty())
        .map(PathBuf::from);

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
        "gateway-data-plane initialized lock-free runtime state"
    );
}
