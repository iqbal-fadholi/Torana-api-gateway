# Prompt Starter untuk Antigravity IDE + Harness Agent

Gunakan prompt di bawah ini di Antigravity IDE agar agen bekerja terstruktur, disiplin terhadap *verification gates*, dan tidak keluar dari arsitektur yang sudah disepakati.

## 1. Prompt Sesi Pertama (Initializer Agent — Milestone 1)

```text
Baca AGENTS.md, docs/api-gateway-knowledge-base.md, dan harness/feature-list.json secara penuh sebelum melakukan perubahan apa pun.

Tugas sesi ini:
1. Konfirmasi semua Hard Invariants dari AGENTS.md.
2. Kerjakan Milestone 1 secara berurutan (M1-01, M1-02, M1-03) sesuai acceptance_criteria di harness/feature-list.json.
3. Update status setiap fitur yang selesai menjadi "in_progress" lalu "verified" di harness/feature-list.json setelah lulus `./harness/verify.sh M1`.
4. Commit setiap fitur secara bersih dengan format `feat(M1-XX): ...`.
5. Setelah M1 lulus penuh, berhenti dan tampilkan ringkasan singkat + status `harness/feature-list.json`.
```

## 2. Prompt Sesi Berikutnya (Autonomous Coding Loop — M2 s.d. M6)

```text
Ikuti protokol di AGENTS.md:
1. Baca harness/feature-list.json, `git status`, dan `git log -n 5 --oneline`.
2. Ambil SATU fitur berikutnya yang berstatus "pending" dengan semua dependencies sudah "verified".
3. Baca bagian relevan di docs/api-gateway-knowledge-base.md untuk fitur tersebut.
4. Implementasikan fitur + unit/integration test yang menguji semua acceptance_criteria. Jika fitur mengubah instalasi, env vars, endpoint `/api/v1/*`, atau perilaku pipeline/arsitektur, perbarui file Markdown terkait di `README.md` dan `docs/*.md`.
5. Jalankan verification_command fitur dan `./harness/verify.sh <MILESTONE>`.
6. Jika exit code 0: update harness/feature-list.json menjadi "verified" dan lakukan git commit. Jika gagal 2x dengan error yang sama, berhenti dan catat akar masalahnya.
```

## 3. Prompt Audit & Review Sebelum Merge

```text
Jalankan audit menyeluruh terhadap perubahan terakhir:
1. Jalankan `./harness/verify.sh all`.
2. Periksa kepatuhan terhadap 6 Hard Invariants di AGENTS.md (terutama zero DB di data-plane, lock-free ArcSwap, RFC 7807 error format, dan constant-time API key check).
3. Pastikan `README.md` dan `docs/*.md` tetap mutakhir serta seluruh relative links valid apabila ada perubahan fitur yang memengaruhi dokumentasi instalasi, arsitektur, atau referensi API.
4. Laporkan temuan apa pun beserta file dan nomor barisnya sebelum saya merge.
```
