# syntax=docker/dockerfile:1

FROM rust:1-bookworm AS builder
WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends \
    cmake \
    pkg-config \
    libssl-dev \
    perl \
    clang \
    && rm -rf /var/lib/apt/lists/*

# Pre-compile external dependencies for faster rebuilds
COPY Cargo.toml Cargo.lock ./
RUN mkdir -p src && \
    echo "pub fn _docker_dep_cache() {}" > src/lib.rs && \
    echo "fn main() {}" > src/main.rs && \
    cargo build --release --bin gateway-data-plane && \
    rm -rf src target/release/gateway-data-plane* \
           target/release/deps/gateway_data_plane* \
           target/release/deps/libgateway_data_plane* \
           target/release/.fingerprint/gateway-data-plane*

# Build real application binary (touch ensures Cargo never reuses dummy fingerprint)
COPY src ./src
RUN touch src/lib.rs src/main.rs && cargo build --release --bin gateway-data-plane

FROM debian:bookworm-slim AS runner
WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates \
    curl \
    && rm -rf /var/lib/apt/lists/*

RUN groupadd --system --gid 1001 gateway && \
    useradd --system --uid 1001 --gid gateway --no-create-home gateway

COPY --from=builder /app/target/release/gateway-data-plane /usr/local/bin/gateway-data-plane

ENV GATEWAY_LISTEN_ADDR=0.0.0.0:8080 \
    GATEWAY_ADMIN_ADDR=0.0.0.0:9090

USER gateway
EXPOSE 8080 9090

HEALTHCHECK --interval=5s --timeout=3s --retries=15 \
  CMD curl -fsS http://127.0.0.1:9090/health || exit 1

ENTRYPOINT ["/usr/local/bin/gateway-data-plane"]
