use crate::config::{ConfigSnapshot, RouteSpec};
use arc_swap::ArcSwap;
use matchit::Router;
use std::collections::HashMap;
use std::sync::Arc;

pub struct GatewayRuntimeState {
    pub snapshot: ConfigSnapshot,
    pub routers_by_method: HashMap<String, Router<RouteSpec>>,
}

impl GatewayRuntimeState {
    pub fn from_snapshot(snapshot: ConfigSnapshot) -> Result<Self, matchit::InsertError> {
        let mut routers_by_method: HashMap<String, Router<RouteSpec>> = HashMap::new();
        for route in &snapshot.routes {
            let router = routers_by_method
                .entry(route.method.to_uppercase())
                .or_default();
            router.insert(route.path_pattern.clone(), route.clone())?;
        }
        Ok(Self {
            snapshot,
            routers_by_method,
        })
    }
}

pub type SharedGatewayState = Arc<ArcSwap<GatewayRuntimeState>>;
