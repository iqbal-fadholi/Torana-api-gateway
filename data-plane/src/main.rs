mod config;
mod pipeline;
mod telemetry;
mod variables;

use tracing::info;

fn main() {
    tracing_subscriber::fmt().json().init();
    info!("gateway-data-plane M1 bootstrap ready; lanjutkan implementasi Pingora di M2.");
}
