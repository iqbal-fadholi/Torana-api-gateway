#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
RUN_DIR="$ROOT_DIR/.gateway-run"
ENV_FILE="$ROOT_DIR/.env"
ENV_LOCAL_FILE="$ROOT_DIR/.env.local"
INFRA_COMPOSE_FILE="$ROOT_DIR/infra/docker-compose.yml"
GATEWAY_COMPOSE_FILE="$ROOT_DIR/infra/docker-compose.gateway.yml"

CP_DIR="$ROOT_DIR/control-plane"
DP_DIR="$ROOT_DIR/data-plane"
CP_PID_FILE="$RUN_DIR/control-plane.pid"
DP_PID_FILE="$RUN_DIR/data-plane.pid"
CP_LOG_FILE="$RUN_DIR/control-plane.log"
DP_LOG_FILE="$RUN_DIR/data-plane.log"
DP_BIN="$DP_DIR/target/release/gateway-data-plane"

CP_IMAGE="custom-api-gateway-control-plane:latest"
DP_IMAGE="custom-api-gateway-data-plane:latest"
CP_CONTAINER="gw-control-plane"
DP_CONTAINER="gw-data-plane"
PROM_CONTAINER="gw-prometheus"
GRAFANA_CONTAINER="gw-grafana"

mkdir -p "$RUN_DIR"

# Colors when interactive
if [[ -t 1 ]]; then
  C_RESET="\033[0m"
  C_BOLD="\033[1m"
  C_GREEN="\033[32m"
  C_YELLOW="\033[33m"
  C_RED="\033[31m"
  C_BLUE="\033[34m"
else
  C_RESET="" C_BOLD="" C_GREEN="" C_YELLOW="" C_RED="" C_BLUE=""
fi

log()  { printf "${C_BLUE}[gateway]${C_RESET} %s\n" "$*"; }
ok()   { printf "${C_GREEN}[ok]${C_RESET} %s\n" "$*"; }
warn() { printf "${C_YELLOW}[warn]${C_RESET} %s\n" "$*"; }
err()  { printf "${C_RED}[error]${C_RESET} %s\n" "$*" >&2; }
die()  { err "$*"; exit 1; }

usage() {
  cat <<'EOF'
Usage: ./gateway.sh <command> [target] [options]

Default mode runs ALL services inside containers via Docker/Podman Compose
(infra/docker-compose.yml + infra/docker-compose.gateway.yml).
Pass --host to run Control Plane & Data Plane natively on the host instead.

Commands:
  start   [target]   Start services in background (container mode auto-builds missing images)
  stop    [target]   Stop services (container mode stops all 7 containers; --host keeps infra unless --with-infra)
  down               Stop & remove all containers and compose network (named volumes preserved)
  build   [target]   Build container images (or local prod/release artifacts with --host)
  restart [target]   Restart selected services
  status             Show live health & runtime status (container or host PID) for all components
  logs    [target]   Show logs (add -f or --follow to stream)
  help               Show this help message

Targets (optional, default: all):
  all                Infra + Control Plane + Rust Data Plane + Monitoring (Prometheus & Grafana)
  infra              PostgreSQL 16, Redis 7, Mock Upstream (infra/docker-compose.yml)
  control-plane      Next.js Control Plane (:3000)
  data-plane         Rust Pingora Data Plane (:8080 proxy, :9090 admin)
  monitoring         Prometheus (:9091) + Grafana (:3001)
  prometheus         Prometheus (:9091)
  grafana            Grafana (:3001)

Options:
  --host             Run Control Plane & Data Plane natively on the host (legacy PID mode)
  --build            Force rebuild of container images before starting (container mode)
  --skip-build       Skip rebuild (in --host mode skips pnpm/cargo build if artifacts exist)
  --foreground       Run in foreground (Ctrl+C stops attached services)
  --with-infra       In --host mode 'stop'/'restart', also stop infra containers (volumes preserved)
  -f, --follow       Follow log output on 'logs'
EOF
}

setup_rust_env() {
  if ! command -v cargo >/dev/null 2>&1; then
    local cache_cargo="$HOME/Library/Caches/puccinialin/cargo"
    local cache_rustup="$HOME/Library/Caches/puccinialin/rustup"
    if [[ -x "$cache_cargo/bin/cargo" ]]; then
      export CARGO_HOME="${CARGO_HOME:-$cache_cargo}"
      export RUSTUP_HOME="${RUSTUP_HOME:-$cache_rustup}"
      export PATH="$CARGO_HOME/bin:$PATH"
    elif [[ -x "$HOME/.cargo/bin/cargo" ]]; then
      export PATH="$HOME/.cargo/bin:$PATH"
    fi
  fi
}

detect_compose() {
  if command -v docker >/dev/null 2>&1 && docker compose version >/dev/null 2>&1; then
    COMPOSE_BIN="docker"
    INFRA_COMPOSE_ARGS=("compose" "-f" "$INFRA_COMPOSE_FILE")
    FULL_COMPOSE_ARGS=("compose" "-f" "$INFRA_COMPOSE_FILE" "-f" "$GATEWAY_COMPOSE_FILE")
  elif command -v podman >/dev/null 2>&1; then
    COMPOSE_BIN="podman"
    INFRA_COMPOSE_ARGS=("compose" "-f" "$INFRA_COMPOSE_FILE")
    FULL_COMPOSE_ARGS=("compose" "-f" "$INFRA_COMPOSE_FILE" "-f" "$GATEWAY_COMPOSE_FILE")
  else
    die "Neither 'docker compose' nor 'podman compose' was found in PATH."
  fi
}

run_infra_compose() {
  "$COMPOSE_BIN" "${INFRA_COMPOSE_ARGS[@]}" "$@"
}

run_full_compose() {
  "$COMPOSE_BIN" "${FULL_COMPOSE_ARGS[@]}" "$@"
}

image_exists() {
  local img="$1"
  "$COMPOSE_BIN" image inspect "$img" >/dev/null 2>&1
}

is_container_running() {
  local name="$1"
  local running
  running="$("$COMPOSE_BIN" inspect -f '{{.State.Running}}' "$name" 2>/dev/null || true)"
  [[ "$running" == "true" ]]
}

container_exists() {
  local name="$1"
  "$COMPOSE_BIN" container inspect "$name" >/dev/null 2>&1
}

container_needs_recreate() {
  local name="$1"
  local img="$2"
  if ! container_exists "$name"; then
    return 1
  fi
  local cur_img latest_img
  cur_img="$("$COMPOSE_BIN" container inspect -f '{{.Image}}' "$name" 2>/dev/null || true)"
  latest_img="$("$COMPOSE_BIN" image inspect -f '{{.Id}}' "$img" 2>/dev/null || true)"
  [[ -n "$cur_img" && -n "$latest_img" && "$cur_img" != "$latest_img" ]]
}

gen_hex() {
  local bytes="${1:-24}"
  if command -v openssl >/dev/null 2>&1; then
    openssl rand -hex "$bytes"
  else
    python3 -c "import secrets; print(secrets.token_hex($bytes))"
  fi
}

ensure_env() {
  local generated=false
  if [[ ! -f "$ENV_FILE" ]]; then
    local admin_pw
    local alias_key
    local sess_secret
    local internal_tok
    admin_pw="gw_$(gen_hex 10)"
    alias_key="$(gen_hex 24)"
    sess_secret="$(gen_hex 24)"
    internal_tok="$(gen_hex 20)"

    umask 077
    cat > "$ENV_FILE" <<EOF
# Auto-generated by ./gateway.sh (production defaults; compose overrides internal container URLs)
DATABASE_URL=postgresql://gateway:gateway_dev_password@127.0.0.1:5432/gateway_cp
REDIS_URL=redis://127.0.0.1:6379

# Strict Control Plane session auth (NODE_ENV=production)
DEV_ACTOR_SWITCHER=false
CONTROL_PLANE_ADMIN_PASSWORD=$admin_pw
CONTROL_PLANE_SESSION_SECRET=$sess_secret
ALIAS_ENCRYPTION_KEY=$alias_key
INTERNAL_CONFIG_TOKEN=$internal_tok

# Gateway addresses (used directly in --host mode; container mode overrides internal URLs via compose)
CONTROL_PLANE_URL=http://127.0.0.1:3000
GATEWAY_PUBLIC_URL=http://127.0.0.1:8080
GATEWAY_LISTEN_ADDR=127.0.0.1:8080
GATEWAY_ADMIN_ADDR=127.0.0.1:9090
GATEWAY_ADMIN_URL=http://127.0.0.1:9090
CONFIG_PUBSUB_CHANNEL=gateway:config:updated
CONFIG_POLL_INTERVAL_SECS=30
EOF
    chmod 600 "$ENV_FILE"
    generated=true
  fi

  set -a
  # shellcheck disable=SC1090
  source "$ENV_FILE"
  if [[ -f "$ENV_LOCAL_FILE" ]]; then
    # shellcheck disable=SC1090
    source "$ENV_LOCAL_FILE"
  fi
  set +a

  export DATABASE_URL="${DATABASE_URL:-postgresql://gateway:gateway_dev_password@127.0.0.1:5432/gateway_cp}"
  export REDIS_URL="${REDIS_URL:-redis://127.0.0.1:6379}"
  export DEV_ACTOR_SWITCHER="${DEV_ACTOR_SWITCHER:-false}"
  export CONTROL_PLANE_URL="${CONTROL_PLANE_URL:-http://127.0.0.1:3000}"
  export GATEWAY_PUBLIC_URL="${GATEWAY_PUBLIC_URL:-http://127.0.0.1:8080}"
  export GATEWAY_LISTEN_ADDR="${GATEWAY_LISTEN_ADDR:-127.0.0.1:8080}"
  export GATEWAY_ADMIN_ADDR="${GATEWAY_ADMIN_ADDR:-127.0.0.1:9090}"
  export GATEWAY_ADMIN_URL="${GATEWAY_ADMIN_URL:-http://127.0.0.1:9090}"
  export CONFIG_PUBSUB_CHANNEL="${CONFIG_PUBSUB_CHANNEL:-gateway:config:updated}"
  export CONFIG_POLL_INTERVAL_SECS="${CONFIG_POLL_INTERVAL_SECS:-30}"
  export PROMETHEUS_PORT="${PROMETHEUS_PORT:-9091}"
  export GRAFANA_PORT="${GRAFANA_PORT:-3001}"
  export GRAFANA_ADMIN_USER="${GRAFANA_ADMIN_USER:-admin}"
  export GRAFANA_ADMIN_PASSWORD="${GRAFANA_ADMIN_PASSWORD:-admin}"

  if [[ "$DEV_ACTOR_SWITCHER" == "false" ]] && [[ -z "${CONTROL_PLANE_ADMIN_PASSWORD:-}" ]]; then
    die "DEV_ACTOR_SWITCHER=false but CONTROL_PLANE_ADMIN_PASSWORD is empty in $ENV_FILE."
  fi

  if [[ "$generated" == "true" ]]; then
    echo ""
    ok "Generated local production env file: $ENV_FILE"
    printf "  ${C_BOLD}Admin Login (User Settings -> Sign In):${C_RESET}\n"
    printf "    Actor ID : ${C_GREEN}admin${C_RESET}\n"
    printf "    Password : ${C_GREEN}%s${C_RESET}\n" "$CONTROL_PLANE_ADMIN_PASSWORD"
    echo ""
  fi
}

is_pid_running() {
  local pid_file="$1"
  if [[ -f "$pid_file" ]]; then
    local pid
    pid="$(tr -d '[:space:]' < "$pid_file" 2>/dev/null || true)"
    if [[ -n "$pid" ]] && kill -0 "$pid" 2>/dev/null; then
      return 0
    fi
  fi
  return 1
}

read_pid() {
  tr -d '[:space:]' < "$1" 2>/dev/null || true
}

wait_for_http() {
  local name="$1"
  local url="$2"
  local max_secs="${3:-45}"
  local pid_file="${4:-}"
  local container_name="${5:-}"
  local elapsed=0
  while (( elapsed < max_secs )); do
    if [[ -n "$pid_file" ]] && ! is_pid_running "$pid_file"; then
      err "$name process exited unexpectedly before becoming ready."
      return 1
    fi
    if [[ -n "$container_name" ]] && ! is_container_running "$container_name"; then
      err "$name container ($container_name) exited unexpectedly before becoming ready."
      return 1
    fi
    if curl -fsS --max-time 2 "$url" >/dev/null 2>&1; then
      return 0
    fi
    sleep 1
    elapsed=$((elapsed + 1))
  done
  err "$name did not become ready at $url within ${max_secs}s"
  return 1
}

check_port_free() {
  local port="$1"
  local name="$2"
  if command -v lsof >/dev/null 2>&1; then
    local holders
    holders="$(lsof -nP -iTCP:"$port" -sTCP:LISTEN -t 2>/dev/null | tr '\n' ' ' | sed 's/ *$//' || true)"
    if [[ -n "$holders" ]]; then
      die "Port $port required by $name is already in use by PID(s): $holders. Stop that process first."
    fi
  fi
}

wait_for_infra() {
  local max_secs=45
  local elapsed=0
  log "Waiting for PostgreSQL, Redis, and Mock Upstream healthchecks..."
  while (( elapsed < max_secs )); do
    local pg_ok=false
    local rd_ok=false
    local up_ok=false

    if "$COMPOSE_BIN" exec gw-postgres pg_isready -U gateway -d gateway_cp >/dev/null 2>&1; then
      pg_ok=true
    fi
    if "$COMPOSE_BIN" exec gw-redis redis-cli ping 2>/dev/null | grep -q "PONG"; then
      rd_ok=true
    fi
    if curl -fsS --max-time 2 "http://127.0.0.1:9000/health" >/dev/null 2>&1; then
      up_ok=true
    fi

    if [[ "$pg_ok" == "true" && "$rd_ok" == "true" && "$up_ok" == "true" ]]; then
      ok "Infra healthy (PostgreSQL 16, Redis 7, Mock Upstream :9000)"
      return 0
    fi
    sleep 1
    elapsed=$((elapsed + 1))
  done
  die "Infra containers did not become healthy within ${max_secs}s"
}

start_infra() {
  detect_compose
  log "Starting infra containers via $COMPOSE_BIN compose..."
  run_infra_compose up -d
  wait_for_infra
}

stop_infra() {
  detect_compose
  log "Stopping infra containers (preserving database volumes)..."
  run_infra_compose stop
  ok "Infra containers stopped."
}

# --- Container Mode Helpers ---

build_containers() {
  local target="$1"
  detect_compose
  ensure_env

  local services=()
  case "$target" in
    all)
      services=("control-plane" "data-plane")
      ;;
    control-plane|data-plane)
      services=("$target")
      ;;
    infra)
      log "Infra services use prebuilt upstream images (postgres, redis, node); pulling if needed..."
      run_infra_compose pull
      ok "Infra images ready."
      return 0
      ;;
    monitoring|prometheus|grafana)
      log "Monitoring services use prebuilt upstream images (prometheus, grafana); pulling if needed..."
      if [[ "$target" == "monitoring" ]]; then
        run_full_compose pull prometheus grafana
      else
        run_full_compose pull "$target"
      fi
      ok "Monitoring images ready."
      return 0
      ;;
  esac

  log "Building container image(s) via $COMPOSE_BIN compose: ${services[*]}..."
  run_full_compose build "${services[@]}"
  ok "Container image build complete: ${services[*]}"
}

ensure_container_images() {
  local target="$1"
  local force_build="$2"
  local to_build=()

  if [[ "$target" == "all" || "$target" == "control-plane" ]]; then
    if [[ "$force_build" == "true" ]] || ! image_exists "$CP_IMAGE"; then
      to_build+=("control-plane")
    fi
  fi
  if [[ "$target" == "all" || "$target" == "data-plane" ]]; then
    if [[ "$force_build" == "true" ]] || ! image_exists "$DP_IMAGE"; then
      to_build+=("data-plane")
    fi
  fi

  if [[ ${#to_build[@]} -gt 0 ]]; then
    log "Building container image(s): ${to_build[*]}..."
    run_full_compose build "${to_build[@]}"
    ok "Built container image(s): ${to_build[*]}"
  fi
}

start_control_plane_container() {
  local force_recreate="$1"
  if is_pid_running "$CP_PID_FILE"; then
    die "Control Plane is currently running in --host mode (PID $(read_pid "$CP_PID_FILE")). Run './gateway.sh stop control-plane --host' first."
  fi
  if ! container_exists "$CP_CONTAINER"; then
    check_port_free 3000 "Control Plane container"
  fi
  if container_needs_recreate "$CP_CONTAINER" "$CP_IMAGE"; then
    force_recreate="true"
  fi

  local up_flags=("-d" "--no-build" "--no-deps")
  if [[ "$force_recreate" == "true" ]]; then
    up_flags+=("--force-recreate")
  fi

  log "Starting Control Plane container ($CP_CONTAINER, :3000)..."
  run_full_compose up "${up_flags[@]}" control-plane

  if wait_for_http "Control Plane" "http://127.0.0.1:3000/api/health" 45 "" "$CP_CONTAINER"; then
    ok "Control Plane container ONLINE at http://127.0.0.1:3000 ($CP_CONTAINER)"
  else
    run_full_compose logs --tail=40 control-plane >&2 || true
    die "Control Plane container failed to start."
  fi
}

start_data_plane_container() {
  local force_recreate="$1"
  if is_pid_running "$DP_PID_FILE"; then
    die "Rust Data Plane is currently running in --host mode (PID $(read_pid "$DP_PID_FILE")). Run './gateway.sh stop data-plane --host' first."
  fi
  if ! container_exists "$DP_CONTAINER"; then
    check_port_free 8080 "Rust Data Plane proxy container"
    check_port_free 9090 "Rust Data Plane admin container"
  fi
  if container_needs_recreate "$DP_CONTAINER" "$DP_IMAGE"; then
    force_recreate="true"
  fi

  local up_flags=("-d" "--no-build" "--no-deps")
  if [[ "$force_recreate" == "true" ]]; then
    up_flags+=("--force-recreate")
  fi

  log "Starting Rust Data Plane container ($DP_CONTAINER, :8080 proxy / :9090 admin)..."
  run_full_compose up "${up_flags[@]}" data-plane

  if wait_for_http "Rust Data Plane" "http://127.0.0.1:9090/admin/status" 30 "" "$DP_CONTAINER"; then
    ok "Rust Data Plane container ONLINE at http://127.0.0.1:8080 (admin http://127.0.0.1:9090, $DP_CONTAINER)"
  else
    run_full_compose logs --tail=40 data-plane >&2 || true
    die "Rust Data Plane container failed to start."
  fi
}

start_prometheus_container() {
  local force_recreate="$1"
  if ! container_exists "$PROM_CONTAINER"; then
    check_port_free "$PROMETHEUS_PORT" "Prometheus container"
  fi
  local up_flags=("-d" "--no-deps")
  if [[ "$force_recreate" == "true" ]]; then
    up_flags+=("--force-recreate")
  fi

  log "Starting Prometheus container ($PROM_CONTAINER, :$PROMETHEUS_PORT)..."
  run_full_compose up "${up_flags[@]}" prometheus

  if wait_for_http "Prometheus" "http://127.0.0.1:${PROMETHEUS_PORT}/-/ready" 45 "" "$PROM_CONTAINER"; then
    ok "Prometheus container ONLINE at http://127.0.0.1:${PROMETHEUS_PORT} ($PROM_CONTAINER)"
  else
    run_full_compose logs --tail=40 prometheus >&2 || true
    die "Prometheus container failed to start."
  fi
}

start_grafana_container() {
  local force_recreate="$1"
  if ! container_exists "$GRAFANA_CONTAINER"; then
    check_port_free "$GRAFANA_PORT" "Grafana container"
  fi
  local up_flags=("-d" "--no-deps")
  if [[ "$force_recreate" == "true" ]]; then
    up_flags+=("--force-recreate")
  fi

  log "Starting Grafana container ($GRAFANA_CONTAINER, :$GRAFANA_PORT)..."
  run_full_compose up "${up_flags[@]}" grafana

  if wait_for_http "Grafana" "http://127.0.0.1:${GRAFANA_PORT}/api/health" 45 "" "$GRAFANA_CONTAINER"; then
    ok "Grafana container ONLINE at http://127.0.0.1:${GRAFANA_PORT} (user: ${GRAFANA_ADMIN_USER}, $GRAFANA_CONTAINER)"
  else
    run_full_compose logs --tail=40 grafana >&2 || true
    die "Grafana container failed to start."
  fi
}

start_containers_bg() {
  local target="$1"
  local force_build="$2"
  detect_compose
  ensure_env

  ensure_container_images "$target" "$force_build"

  if [[ "$target" == "all" || "$target" == "infra" ]]; then
    start_infra
  fi
  if [[ "$target" == "all" || "$target" == "control-plane" ]]; then
    start_control_plane_container "$force_build"
  fi
  if [[ "$target" == "all" || "$target" == "data-plane" ]]; then
    start_data_plane_container "$force_build"
  fi
  if [[ "$target" == "all" || "$target" == "monitoring" || "$target" == "prometheus" ]]; then
    start_prometheus_container "$force_build"
  fi
  if [[ "$target" == "all" || "$target" == "monitoring" || "$target" == "grafana" ]]; then
    start_grafana_container "$force_build"
  fi
}

run_containers_foreground() {
  local target="$1"
  local force_build="$2"
  detect_compose
  ensure_env

  ensure_container_images "$target" "$force_build"

  if [[ "$target" == "infra" ]]; then
    log "Running infra containers in foreground (Ctrl+C stops)..."
    run_infra_compose up
    return 0
  fi

  if [[ "$target" == "all" ]]; then
    start_infra
  fi

  local services=()
  case "$target" in
    all)
      services=("control-plane" "data-plane" "prometheus" "grafana")
      ;;
    monitoring)
      services=("prometheus" "grafana")
      ;;
    control-plane|data-plane|prometheus|grafana)
      services=("$target")
      ;;
  esac

  if [[ "$target" == "all" || "$target" == "control-plane" ]] && is_pid_running "$CP_PID_FILE"; then
    die "Control Plane is running in --host mode. Run './gateway.sh stop control-plane --host' first."
  fi
  if [[ "$target" == "all" || "$target" == "data-plane" ]] && is_pid_running "$DP_PID_FILE"; then
    die "Rust Data Plane is running in --host mode. Run './gateway.sh stop data-plane --host' first."
  fi

  local up_flags=("--no-build" "--no-deps")
  if [[ "$force_build" == "true" ]]; then
    up_flags+=("--force-recreate")
  fi

  log "Starting container(s) in foreground: ${services[*]} (Press Ctrl+C to stop)..."
  run_full_compose up "${up_flags[@]}" "${services[@]}"
}

stop_containers() {
  local target="$1"
  detect_compose

  case "$target" in
    all)
      log "Stopping all gateway containers (infra + control-plane + data-plane + monitoring, preserving volumes)..."
      run_full_compose stop
      ok "All containers stopped."
      ;;
    infra)
      stop_infra
      ;;
    monitoring)
      log "Stopping monitoring containers (prometheus + grafana)..."
      run_full_compose stop prometheus grafana
      ok "Monitoring containers stopped."
      ;;
    control-plane|data-plane|prometheus|grafana)
      log "Stopping $target container..."
      run_full_compose stop "$target"
      ok "$target container stopped."
      ;;
  esac
}

down_containers() {
  detect_compose
  if is_pid_running "$DP_PID_FILE"; then
    stop_process_by_pid_file "Rust Data Plane (host)" "$DP_PID_FILE"
  fi
  if is_pid_running "$CP_PID_FILE"; then
    stop_process_by_pid_file "Control Plane (host)" "$CP_PID_FILE"
  fi
  log "Stopping and removing all gateway containers (named volumes preserved)..."
  run_full_compose down
  ok "All containers removed (named volumes gw_postgres_data, gw_redis_data, gw_prometheus_data & gw_grafana_data preserved)."
}

# --- Host Mode Helpers (--host) ---

build_control_plane_host() {
  command -v pnpm >/dev/null 2>&1 || die "'pnpm' not found in PATH."
  if [[ ! -d "$CP_DIR/node_modules" ]]; then
    log "Installing Control Plane dependencies (pnpm install)..."
    (cd "$CP_DIR" && pnpm install)
  fi
  log "Building Control Plane on host (NODE_ENV=production pnpm build)..."
  (cd "$CP_DIR" && NODE_ENV=production pnpm build)
  ok "Control Plane production build complete."
}

build_data_plane_host() {
  setup_rust_env
  command -v cargo >/dev/null 2>&1 || die "'cargo' not found in PATH or puccinialin cache."
  log "Building Rust Data Plane release binary on host (cargo build --release)..."
  (cd "$DP_DIR" && cargo build --release --bin gateway-data-plane)
  ok "Rust Data Plane release binary ready: $DP_BIN"
}

stop_process_by_pid_file() {
  local name="$1"
  local pid_file="$2"
  if ! [[ -f "$pid_file" ]]; then
    warn "$name is not running (no PID file)."
    return 0
  fi

  local pid
  pid="$(read_pid "$pid_file")"
  if [[ -z "$pid" ]] || ! kill -0 "$pid" 2>/dev/null; then
    rm -f "$pid_file"
    warn "$name PID ($pid) is no longer active; cleaned stale PID file."
    return 0
  fi

  log "Stopping $name (PID $pid)..."
  pkill -TERM -P "$pid" 2>/dev/null || true
  kill -TERM "$pid" 2>/dev/null || true

  local waited=0
  while (( waited < 3 )); do
    if ! kill -0 "$pid" 2>/dev/null; then
      rm -f "$pid_file"
      ok "$name stopped."
      return 0
    fi
    sleep 1
    waited=$((waited + 1))
  done

  warn "$name (PID $pid) still draining after 3s; sending SIGKILL..."
  pkill -KILL -P "$pid" 2>/dev/null || true
  kill -KILL "$pid" 2>/dev/null || true
  rm -f "$pid_file"
  ok "$name force-stopped."
}

start_control_plane_host_bg() {
  local skip_build="$1"
  detect_compose
  if is_container_running "$CP_CONTAINER"; then
    die "Control Plane is currently running in container ($CP_CONTAINER). Run './gateway.sh stop control-plane' first."
  fi
  if is_pid_running "$CP_PID_FILE"; then
    ok "Control Plane already running on host (PID $(read_pid "$CP_PID_FILE"))."
    return 0
  fi
  check_port_free 3000 "Control Plane"

  if [[ "$skip_build" == "false" ]] || [[ ! -f "$CP_DIR/.next/BUILD_ID" ]]; then
    build_control_plane_host
  else
    log "Skipping Control Plane build (--skip-build)."
  fi

  log "Starting Control Plane on host in background (NODE_ENV=production, :3000)..."
  (
    cd "$CP_DIR"
    NODE_ENV=production nohup "$CP_DIR/node_modules/.bin/next" start -p 3000 > "$CP_LOG_FILE" 2>&1 &
    echo $! > "$CP_PID_FILE"
  )

  if wait_for_http "Control Plane" "http://127.0.0.1:3000/api/health" 30 "$CP_PID_FILE"; then
    ok "Control Plane ONLINE on host at http://127.0.0.1:3000 (PID $(read_pid "$CP_PID_FILE"))"
  else
    rm -f "$CP_PID_FILE"
    tail -n 30 "$CP_LOG_FILE" >&2 || true
    die "Control Plane failed to start."
  fi
}

start_data_plane_host_bg() {
  local skip_build="$1"
  detect_compose
  if is_container_running "$DP_CONTAINER"; then
    die "Rust Data Plane is currently running in container ($DP_CONTAINER). Run './gateway.sh stop data-plane' first."
  fi
  if is_pid_running "$DP_PID_FILE"; then
    ok "Rust Data Plane already running on host (PID $(read_pid "$DP_PID_FILE"))."
    return 0
  fi
  local dp_port="${GATEWAY_LISTEN_ADDR##*:}"
  local admin_port="${GATEWAY_ADMIN_ADDR##*:}"
  check_port_free "$dp_port" "Rust Data Plane proxy"
  check_port_free "$admin_port" "Rust Data Plane admin"

  if [[ "$skip_build" == "false" ]] || [[ ! -x "$DP_BIN" ]]; then
    build_data_plane_host
  else
    log "Skipping Rust Data Plane build (--skip-build)."
  fi

  log "Starting Rust Data Plane on host in background ($GATEWAY_LISTEN_ADDR, admin $GATEWAY_ADMIN_ADDR)..."
  (
    cd "$DP_DIR"
    nohup "$DP_BIN" > "$DP_LOG_FILE" 2>&1 &
    echo $! > "$DP_PID_FILE"
  )

  if wait_for_http "Rust Data Plane" "http://${GATEWAY_ADMIN_ADDR#http://}/admin/status" 20 "$DP_PID_FILE"; then
    ok "Rust Data Plane ONLINE on host at http://$GATEWAY_LISTEN_ADDR (admin http://$GATEWAY_ADMIN_ADDR, PID $(read_pid "$DP_PID_FILE"))"
  else
    rm -f "$DP_PID_FILE"
    tail -n 30 "$DP_LOG_FILE" >&2 || true
    die "Rust Data Plane failed to start."
  fi
}

run_host_foreground() {
  local target="$1"
  local skip_build="$2"

  if [[ "$target" == "all" || "$target" == "infra" ]]; then
    start_infra
  fi
  if [[ "$target" == "infra" ]]; then
    return 0
  fi

  detect_compose
  if [[ "$target" == "all" || "$target" == "control-plane" ]]; then
    if is_container_running "$CP_CONTAINER"; then
      die "Control Plane is running in container ($CP_CONTAINER). Run './gateway.sh stop control-plane' first."
    fi
    if [[ "$skip_build" == "false" ]] || [[ ! -f "$CP_DIR/.next/BUILD_ID" ]]; then
      build_control_plane_host
    fi
  fi
  if [[ "$target" == "all" || "$target" == "data-plane" ]]; then
    if is_container_running "$DP_CONTAINER"; then
      die "Rust Data Plane is running in container ($DP_CONTAINER). Run './gateway.sh stop data-plane' first."
    fi
    if [[ "$skip_build" == "false" ]] || [[ ! -x "$DP_BIN" ]]; then
      build_data_plane_host
    fi
  fi

  local cp_fg_pid=""
  local dp_fg_pid=""

  cleanup_fg() {
    echo ""
    log "Shutting down foreground host gateway processes (infra containers stay running)..."
    if [[ -n "$dp_fg_pid" ]] && kill -0 "$dp_fg_pid" 2>/dev/null; then
      kill -TERM "$dp_fg_pid" 2>/dev/null || true
      wait "$dp_fg_pid" 2>/dev/null || true
    fi
    if [[ -n "$cp_fg_pid" ]] && kill -0 "$cp_fg_pid" 2>/dev/null; then
      kill -TERM "$cp_fg_pid" 2>/dev/null || true
      wait "$cp_fg_pid" 2>/dev/null || true
    fi
    rm -f "$CP_PID_FILE" "$DP_PID_FILE"
    ok "Foreground host processes stopped."
  }
  trap cleanup_fg INT TERM EXIT

  if [[ "$target" == "all" || "$target" == "control-plane" ]]; then
    check_port_free 3000 "Control Plane"
    log "Starting Control Plane on host (foreground, :3000)..."
    (
      cd "$CP_DIR"
      NODE_ENV=production "$CP_DIR/node_modules/.bin/next" start -p 3000 2>&1 | sed -u 's/^/[control-plane] /'
    ) &
    cp_fg_pid=$!
    echo "$cp_fg_pid" > "$CP_PID_FILE"
    wait_for_http "Control Plane" "http://127.0.0.1:3000/api/health" 30 "$CP_PID_FILE"
  fi

  if [[ "$target" == "all" || "$target" == "data-plane" ]]; then
    local dp_port="${GATEWAY_LISTEN_ADDR##*:}"
    local admin_port="${GATEWAY_ADMIN_ADDR##*:}"
    check_port_free "$dp_port" "Rust Data Plane proxy"
    check_port_free "$admin_port" "Rust Data Plane admin"
    log "Starting Rust Data Plane on host (foreground, $GATEWAY_LISTEN_ADDR)..."
    (
      cd "$DP_DIR"
      "$DP_BIN" 2>&1 | sed -u 's/^/[data-plane] /'
    ) &
    dp_fg_pid=$!
    echo "$dp_fg_pid" > "$DP_PID_FILE"
    wait_for_http "Rust Data Plane" "http://${GATEWAY_ADMIN_ADDR#http://}/admin/status" 20 "$DP_PID_FILE"
  fi

  ok "All selected host components running in foreground. Press Ctrl+C to stop."
  wait
}

# --- Shared Status & Logs ---

print_status() {
  detect_compose
  ensure_env
  echo ""
  printf "${C_BOLD}=== Custom API Gateway Status ===${C_RESET}\n"

  if "$COMPOSE_BIN" exec gw-postgres pg_isready -U gateway -d gateway_cp >/dev/null 2>&1; then
    printf "  %-16s ${C_GREEN}CONNECTED${C_RESET} (127.0.0.1:5432, container: gw-postgres)\n" "PostgreSQL 16"
  else
    printf "  %-16s ${C_RED}DOWN${C_RESET}      (127.0.0.1:5432)\n" "PostgreSQL 16"
  fi

  if "$COMPOSE_BIN" exec gw-redis redis-cli ping 2>/dev/null | grep -q "PONG"; then
    printf "  %-16s ${C_GREEN}CONNECTED${C_RESET} (127.0.0.1:6379, container: gw-redis)\n" "Redis 7"
  else
    printf "  %-16s ${C_RED}DOWN${C_RESET}      (127.0.0.1:6379)\n" "Redis 7"
  fi

  if curl -fsS --max-time 2 "http://127.0.0.1:9000/health" >/dev/null 2>&1; then
    printf "  %-16s ${C_GREEN}HEALTHY${C_RESET}   (http://127.0.0.1:9000, container: gw-mock-upstream)\n" "Mock Upstream"
  else
    printf "  %-16s ${C_YELLOW}DOWN${C_RESET}      (http://127.0.0.1:9000)\n" "Mock Upstream"
  fi

  if is_container_running "$CP_CONTAINER" && curl -fsS --max-time 2 "http://127.0.0.1:3000/api/health" >/dev/null 2>&1; then
    printf "  %-16s ${C_GREEN}ONLINE${C_RESET}    (http://127.0.0.1:3000, container: %s, DEV_ACTOR_SWITCHER=%s)\n" \
      "Control Plane" "$CP_CONTAINER" "$DEV_ACTOR_SWITCHER"
  elif is_pid_running "$CP_PID_FILE" && curl -fsS --max-time 2 "http://127.0.0.1:3000/api/health" >/dev/null 2>&1; then
    printf "  %-16s ${C_GREEN}ONLINE${C_RESET}    (http://127.0.0.1:3000, host PID %s, DEV_ACTOR_SWITCHER=%s)\n" \
      "Control Plane" "$(read_pid "$CP_PID_FILE")" "$DEV_ACTOR_SWITCHER"
  elif curl -fsS --max-time 2 "http://127.0.0.1:3000/api/health" >/dev/null 2>&1; then
    printf "  %-16s ${C_GREEN}ONLINE${C_RESET}    (http://127.0.0.1:3000, external process)\n" "Control Plane"
  else
    printf "  %-16s ${C_RED}OFFLINE${C_RESET}   (http://127.0.0.1:3000)\n" "Control Plane"
  fi

  local dp_admin="http://${GATEWAY_ADMIN_ADDR#http://}/admin/status"
  if is_container_running "$DP_CONTAINER" && curl -fsS --max-time 2 "$dp_admin" >/dev/null 2>&1; then
    printf "  %-16s ${C_GREEN}ONLINE${C_RESET}    (proxy http://127.0.0.1:8080, admin http://127.0.0.1:9090, container: %s)\n" \
      "Rust Data Plane" "$DP_CONTAINER"
  elif is_pid_running "$DP_PID_FILE" && curl -fsS --max-time 2 "$dp_admin" >/dev/null 2>&1; then
    printf "  %-16s ${C_GREEN}ONLINE${C_RESET}    (proxy http://%s, admin http://%s, host PID %s)\n" \
      "Rust Data Plane" "$GATEWAY_LISTEN_ADDR" "$GATEWAY_ADMIN_ADDR" "$(read_pid "$DP_PID_FILE")"
  elif curl -fsS --max-time 2 "$dp_admin" >/dev/null 2>&1; then
    printf "  %-16s ${C_GREEN}ONLINE${C_RESET}    (admin http://%s, external process)\n" \
      "Rust Data Plane" "$GATEWAY_ADMIN_ADDR"
  else
    printf "  %-16s ${C_RED}OFFLINE${C_RESET}   (proxy http://%s, admin http://%s)\n" \
      "Rust Data Plane" "$GATEWAY_LISTEN_ADDR" "$GATEWAY_ADMIN_ADDR"
  fi

  if is_container_running "$PROM_CONTAINER" && curl -fsS --max-time 2 "http://127.0.0.1:${PROMETHEUS_PORT}/-/ready" >/dev/null 2>&1; then
    printf "  %-16s ${C_GREEN}ONLINE${C_RESET}    (http://127.0.0.1:%s, container: %s)\n" \
      "Prometheus" "$PROMETHEUS_PORT" "$PROM_CONTAINER"
  else
    printf "  %-16s ${C_YELLOW}OFFLINE${C_RESET}   (http://127.0.0.1:%s)\n" "Prometheus" "$PROMETHEUS_PORT"
  fi

  if is_container_running "$GRAFANA_CONTAINER" && curl -fsS --max-time 2 "http://127.0.0.1:${GRAFANA_PORT}/api/health" >/dev/null 2>&1; then
    printf "  %-16s ${C_GREEN}ONLINE${C_RESET}    (http://127.0.0.1:%s, container: %s)\n" \
      "Grafana" "$GRAFANA_PORT" "$GRAFANA_CONTAINER"
  else
    printf "  %-16s ${C_YELLOW}OFFLINE${C_RESET}   (http://127.0.0.1:%s)\n" "Grafana" "$GRAFANA_PORT"
  fi
  echo ""
}

show_logs() {
  local target="$1"
  local follow="$2"
  local host_mode="$3"

  if [[ "$host_mode" == "false" ]]; then
    detect_compose
    local log_args=()
    if [[ "$follow" == "true" ]]; then
      log_args=("-f" "--tail=60")
    else
      log_args=("--tail=80")
    fi

    case "$target" in
      all)
        run_full_compose logs "${log_args[@]}"
        ;;
      infra)
        run_infra_compose logs "${log_args[@]}"
        ;;
      monitoring)
        run_full_compose logs "${log_args[@]}" prometheus grafana
        ;;
      control-plane|data-plane|prometheus|grafana)
        run_full_compose logs "${log_args[@]}" "$target"
        ;;
    esac
    return 0
  fi

  if [[ "$target" == "infra" ]]; then
    detect_compose
    if [[ "$follow" == "true" ]]; then
      run_infra_compose logs -f
    else
      run_infra_compose logs --tail=80
    fi
    return 0
  fi

  local files=()
  if [[ "$target" == "all" || "$target" == "control-plane" ]]; then
    [[ -f "$CP_LOG_FILE" ]] && files+=("$CP_LOG_FILE")
  fi
  if [[ "$target" == "all" || "$target" == "data-plane" ]]; then
    [[ -f "$DP_LOG_FILE" ]] && files+=("$DP_LOG_FILE")
  fi

  if [[ ${#files[@]} -eq 0 ]]; then
    warn "No host log files found yet in $RUN_DIR."
    return 0
  fi

  if [[ "$follow" == "true" ]]; then
    tail -n 60 -f "${files[@]}"
  else
    tail -n 80 "${files[@]}"
  fi
}

# --- CLI Argument Parsing ---

CMD="${1:-help}"
if [[ $# -gt 0 ]]; then
  shift
fi

TARGET="all"
HOST_MODE="false"
FOREGROUND="false"
FORCE_BUILD="false"
SKIP_BUILD="false"
WITH_INFRA="false"
FOLLOW="false"

while [[ $# -gt 0 ]]; do
  case "$1" in
    all|infra|control-plane|data-plane|monitoring|prometheus|grafana)
      TARGET="$1"
      ;;
    --host)
      HOST_MODE="true"
      ;;
    --build)
      FORCE_BUILD="true"
      ;;
    --foreground)
      FOREGROUND="true"
      ;;
    --skip-build)
      SKIP_BUILD="true"
      ;;
    --with-infra)
      WITH_INFRA="true"
      ;;
    -f|--follow)
      FOLLOW="true"
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      die "Unknown argument: $1 (run './gateway.sh help')"
      ;;
  esac
  shift
done

case "$CMD" in
  start)
    if [[ "$HOST_MODE" == "true" ]]; then
      ensure_env
      if [[ "$FOREGROUND" == "true" ]]; then
        run_host_foreground "$TARGET" "$SKIP_BUILD"
        exit 0
      fi
      if [[ "$TARGET" == "all" || "$TARGET" == "infra" ]]; then
        start_infra
      fi
      if [[ "$TARGET" == "all" || "$TARGET" == "control-plane" ]]; then
        start_control_plane_host_bg "$SKIP_BUILD"
      fi
      if [[ "$TARGET" == "all" || "$TARGET" == "data-plane" ]]; then
        start_data_plane_host_bg "$SKIP_BUILD"
      fi
      if [[ "$TARGET" == "monitoring" || "$TARGET" == "prometheus" ]]; then
        detect_compose
        start_prometheus_container "$FORCE_BUILD"
      fi
      if [[ "$TARGET" == "monitoring" || "$TARGET" == "grafana" ]]; then
        detect_compose
        start_grafana_container "$FORCE_BUILD"
      fi
      print_status
    else
      if [[ "$FOREGROUND" == "true" ]]; then
        run_containers_foreground "$TARGET" "$FORCE_BUILD"
        exit 0
      fi
      start_containers_bg "$TARGET" "$FORCE_BUILD"
      print_status
    fi
    ;;
  stop)
    if [[ "$HOST_MODE" == "true" ]]; then
      if [[ "$TARGET" == "infra" ]]; then
        stop_infra
        exit 0
      fi
      if [[ "$TARGET" == "monitoring" || "$TARGET" == "prometheus" || "$TARGET" == "grafana" ]]; then
        stop_containers "$TARGET"
        exit 0
      fi
      if [[ "$TARGET" == "all" || "$TARGET" == "data-plane" ]]; then
        stop_process_by_pid_file "Rust Data Plane" "$DP_PID_FILE"
      fi
      if [[ "$TARGET" == "all" || "$TARGET" == "control-plane" ]]; then
        stop_process_by_pid_file "Control Plane" "$CP_PID_FILE"
      fi
      if [[ "$WITH_INFRA" == "true" ]]; then
        stop_infra
      fi
    else
      stop_containers "$TARGET"
    fi
    ;;
  down)
    down_containers
    ;;
  build)
    if [[ "$HOST_MODE" == "true" ]]; then
      if [[ "$TARGET" == "all" || "$TARGET" == "control-plane" ]]; then
        build_control_plane_host
      fi
      if [[ "$TARGET" == "all" || "$TARGET" == "data-plane" ]]; then
        build_data_plane_host
      fi
      if [[ "$TARGET" == "infra" ]]; then
        detect_compose
        run_infra_compose pull
      fi
    else
      build_containers "$TARGET"
    fi
    ;;
  restart)
    extra_stop=()
    extra_start=()
    [[ "$HOST_MODE" == "true" ]] && extra_stop+=("--host") && extra_start+=("--host")
    [[ "$WITH_INFRA" == "true" ]] && extra_stop+=("--with-infra")
    [[ "$FOREGROUND" == "true" ]] && extra_start+=("--foreground")
    [[ "$FORCE_BUILD" == "true" ]] && extra_start+=("--build")
    [[ "$SKIP_BUILD" == "true" ]] && extra_start+=("--skip-build")

    "$0" stop "$TARGET" ${extra_stop[@]+"${extra_stop[@]}"}
    "$0" start "$TARGET" ${extra_start[@]+"${extra_start[@]}"}
    ;;
  status)
    print_status
    ;;
  logs)
    show_logs "$TARGET" "$FOLLOW" "$HOST_MODE"
    ;;
  help|-h|--help)
    usage
    ;;
  *)
    die "Unknown command: $CMD (run './gateway.sh help')"
    ;;
esac
