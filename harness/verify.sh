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

  # Invariant 3: Validasi JSON feature-list, schema & dokumentasi Markdown GitHub-ready
  python3 -m json.tool harness/feature-list.json > /dev/null || fail "harness/feature-list.json bukan JSON valid."
  if [[ -f "shared/schemas/config-snapshot.schema.json" ]]; then
    python3 -m json.tool shared/schemas/config-snapshot.schema.json > /dev/null || fail "config-snapshot.schema.json bukan JSON valid."
  fi

  local doc_files=("README.md" "docs/README.md" "docs/installation.md" "docs/architecture.md" "docs/api-reference.md" "docs/phase-2-enhancement-plan.md")
  for doc in "${doc_files[@]}"; do
    [[ -f "$doc" ]] || fail "Dokumentasi Markdown wajib tidak ditemukan: $doc"
  done

  python3 - "${doc_files[@]}" <<'PY' || fail "Terdapat relative link atau anchor rusak pada dokumentasi Markdown."
import os, re, sys

def github_slug(heading: str, seen: dict) -> str:
    s = heading.strip().lower()
    s = re.sub(r"`([^`]*)`", r"\1", s)
    s = re.sub(r"[^\w\s-]", "", s)
    s = s.replace(" ", "-")
    base = s
    count = seen.get(base, 0)
    seen[base] = count + 1
    return base if count == 0 else f"{base}-{count}"

def strip_code_blocks(text: str) -> str:
    out = []
    in_fence = False
    for line in text.splitlines():
        if line.strip().startswith("```"):
            in_fence = not in_fence
            out.append("")
        elif in_fence:
            out.append("")
        else:
            out.append(line)
    return "\n".join(out)

headings_cache = {}
def get_headings(path: str) -> set:
    abspath = os.path.abspath(path)
    if abspath in headings_cache:
        return headings_cache[abspath]
    with open(abspath, encoding="utf-8") as f:
        cleaned = strip_code_blocks(f.read())
    seen = {}
    anchors = set()
    for m in re.finditer(r"^#{1,6}\s+(.+)$", cleaned, re.MULTILINE):
        anchors.add(github_slug(m.group(1), seen))
    headings_cache[abspath] = anchors
    return anchors

errors = []
link_re = re.compile(r"!?\[[^\]]*\]\(([^)\s]+)(?:\s+\"[^\"]*\")?\)")
for doc in sys.argv[1:]:
    with open(doc, encoding="utf-8") as f:
        cleaned = strip_code_blocks(f.read())
    doc_dir = os.path.dirname(os.path.abspath(doc))
    for m in link_re.finditer(cleaned):
        href = m.group(1)
        if href.startswith(("http://", "https://", "mailto:")):
            continue
        target_part, _, anchor = href.partition("#")
        target_path = os.path.abspath(doc) if not target_part else os.path.normpath(os.path.join(doc_dir, target_part))
        if not os.path.exists(target_path):
            errors.append(f"{doc}: broken file link -> {href}")
        elif anchor and target_path.endswith(".md"):
            if anchor not in get_headings(target_path):
                errors.append(f"{doc}: broken heading anchor -> {href}")

if errors:
    print("\n".join(errors), file=sys.stderr)
    sys.exit(1)
PY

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
  M5|M6|M7|M8|M9|M10|M11|M12)
    verify_rust_gate "$MILESTONE"
    verify_control_plane_gate "$MILESTONE"
    ;;
  all)
    verify_m1
    verify_rust_gate "ALL"
    verify_control_plane_gate "ALL"
    ;;
  *)
    fail "Milestone tidak dikenal: $MILESTONE. Gunakan: M1 | M2 | M3 | M4 | M5 | M6 | M7 | M8 | M9 | M10 | M11 | M12 | all"
    ;;
esac

log "SEMUA GATE UNTUK [$MILESTONE] LULUS!"
