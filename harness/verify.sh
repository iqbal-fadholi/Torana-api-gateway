#!/usr/bin/env bash
set -euo pipefail

MILESTONE="${1:-all}"

log() {
  printf "\n[HARNESS VERIFY] %s\n" "$1"
}

fail() {
  printf "\n[HARNESS FAIL] %s\n" "$1" >&2
  exit 1
}

check_invariants() {
  log "Memeriksa Agent Architectural Invariants..."

  # Invariant 1: Data Plane tidak boleh punya dependency PostgreSQL langsung
  if [[ -f "data-plane/Cargo.toml" ]]; then
    if grep -Eqi '(sqlx|tokio-postgres|diesel|sea-orm|postgres)' data-plane/Cargo.toml; then
      fail "INVARIANT VIOLATION: data-plane/Cargo.toml mengandung dependency database! Data Plane harus stateless."
    fi
  fi

  # Invariant 2: Cek tidak ada .unwrap() di pipeline hot path Rust (kecuali di dalam #[cfg(test)])
  if [[ -d "data-plane/src/pipeline" ]]; then
    if grep -rn '\.unwrap()' data-plane/src/pipeline/ | grep -v 'test' | head -n 5 | grep -q .; then
      echo "PERINGATAN: Ditemukan .unwrap() di data-plane/src/pipeline/. Pastikan hanya di dalam blok #[cfg(test)]."
    fi
  fi

  # Invariant 3: Validasi JSON feature-list, schema & dokumentasi HTML jika ada
  python3 -m json.tool harness/feature-list.json > /dev/null || fail "harness/feature-list.json bukan JSON valid."
  if [[ -f "shared/schemas/config-snapshot.schema.json" ]]; then
    python3 -m json.tool shared/schemas/config-snapshot.schema.json > /dev/null || fail "config-snapshot.schema.json bukan JSON valid."
  fi
  if [[ -f "docs/index.html" ]]; then
    python3 -c "from html.parser import HTMLParser; p=HTMLParser(); p.feed(open('docs/index.html', encoding='utf-8').read())" || fail "docs/index.html bukan HTML valid."
  fi

  echo "Invariants OK."
}

verify_m1() {
  log "=== Milestone 1: Monorepo & Infra Bootstrap ==="
  [[ -f "shared/schemas/config-snapshot.schema.json" ]] || fail "Missing shared/schemas/config-snapshot.schema.json"
  [[ -f "infra/docker-compose.yml" ]] || fail "Missing infra/docker-compose.yml"
  [[ -f "data-plane/Cargo.toml" ]] || fail "Missing data-plane/Cargo.toml"
  [[ -f "control-plane/package.json" ]] || fail "Missing control-plane/package.json"

  (cd data-plane && cargo check)
  (cd control-plane && pnpm lint && pnpm build)
}

verify_rust_gate() {
  log "=== Rust Data Plane Quality & Test Gate ($1) ==="
  (cd data-plane && cargo fmt --check)
  (cd data-plane && cargo clippy --all-targets -- -D warnings)
  (cd data-plane && cargo test)
}

verify_control_plane_gate() {
  log "=== Next.js Control Plane Quality & Test Gate ($1) ==="
  (cd control-plane && pnpm lint)
  (cd control-plane && pnpm test)
  (cd control-plane && pnpm build)
}

check_invariants

case "$MILESTONE" in
  M1)
    verify_m1
    ;;
  M2|M3|M4)
    verify_rust_gate "$MILESTONE"
    ;;
  M5|M6)
    verify_rust_gate "$MILESTONE"
    verify_control_plane_gate "$MILESTONE"
    ;;
  all)
    verify_m1
    verify_rust_gate "ALL"
    verify_control_plane_gate "ALL"
    ;;
  *)
    fail "Milestone tidak dikenal: $MILESTONE. Gunakan: M1 | M2 | M3 | M4 | M5 | M6 | all"
    ;;
esac

log "SEMUA GATE UNTUK [$MILESTONE] LULUS!"
