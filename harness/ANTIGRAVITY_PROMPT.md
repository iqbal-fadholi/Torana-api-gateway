# Prompt Starter untuk Antigravity IDE + Harness Agent

Gunakan prompt di bawah ini di Antigravity IDE agar agen bekerja terstruktur, disiplin terhadap *verification gates*, dan mematuhi seluruh *Hard Invariants* di `AGENTS.md`.

## 1. Prompt Eksekusi Phase 2 (Autonomous Coding Loop — M7 s.d. M10)

```text
Ikuti protokol di AGENTS.md secara ketat:
1. Baca `AGENTS.md`, `docs/phase-2-enhancement-plan.md`, `harness/feature-list.json`, `git status`, dan `git log -n 5 --oneline`.
2. Ambil SATU fitur berikutnya yang berstatus "pending" (dimulai dari M7-01) dengan semua `dependencies` sudah "verified".
3. Ubah status fitur tersebut menjadi "in_progress" di `harness/feature-list.json`.
4. Implementasikan fitur tersebut secara modular (pastikan semua penambahan field di `shared/schemas/config-snapshot.schema.json` bersifat opsional / backward-compatible dengan `#[serde(default)]` di Rust dan optional `?` di TypeScript).
5. Tulis unit/integration test yang mencakup seluruh `acceptance_criteria`, lalu jalankan `verification_command` fitur dan `./harness/verify.sh <MILESTONE>`.
6. Perbarui dokumentasi GitHub-ready terkait (`README.md`, `docs/data-plane.md`, `docs/control-plane.md`, `docs/api-reference.md`) jika ada perubahan schema, env, atau endpoint.
7. Jika seluruh gate exit code 0: ubah status fitur di `harness/feature-list.json` menjadi "verified" dan lakukan git commit `feat(<ID>): <ringkasan>`. Jika gagal 2x dengan error yang sama, berhenti dan catat akar masalahnya.
```

## 2. Prompt Audit & Review Sebelum Merge

```text
Jalankan audit menyeluruh terhadap perubahan terakhir:
1. Jalankan `./harness/verify.sh all`.
2. Periksa kepatuhan terhadap 6 Hard Invariants di `AGENTS.md` (zero DB di data-plane, lock-free ArcSwap, zero `.unwrap()` pada hot path, RFC 7807 error format, constant-time API key check, dan backward compatibility schema).
3. Laporkan temuan apa pun beserta file dan nomor barisnya sebelum saya merge.
```
