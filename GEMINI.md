# aegis

Local encrypted mTLS Certificate Authority (`aegis` CLI in Rust) paired with a custom Caddy v2 module (`caddy-aegis` in Go) for scope-isolated, group-based zero-trust access control.

## Repository Layout

- `docs/` — Architecture and implementation specs:
  - `docs/ARCHITECTURE.md` — Trust model, component responsibilities, workflows, threat model.
  - `docs/STORAGE_AND_CRYPTO.md` — `.aegis` vault format (Argon2id + XChaCha20-Poly1305), X.509 profile, OIDs (`1.3.6.1.4.1.157479520.*`), CRL v2, PKCS#12.
  - `docs/CLI_SPEC.md` — Full `aegis` CLI commands, flags, exit codes, and Phase 2 mock spec.
  - `docs/CADDY_MODULE.md` — `caddy-aegis` Go plugin (`aegis` app, `tls.ca_pool.source.aegis`, `http.handlers.aegis`), Caddyfile syntax, headers, CRL hot-reload.
  - `docs/DEPLOYMENT.md` — GitHub Releases packaging, server installation, systemd setup, and operational runbook.
- `cli/` — Rust `aegis` CLI crate (Phase 2 mock → Phase 3 full implementation).
- `caddy/` — Go `caddy-aegis` Caddy v2 module (Phase 4).

## Rules

- Keep `docs/STORAGE_AND_CRYPTO.md` OID constants (`1.3.6.1.4.1.157479520.1` for `aegisGroups`, `.2` for `aegisScope`) strictly synchronized between `cli/` (Rust) and `caddy/` (Go).
- Never store scope metadata in plaintext outside scope names (`scopes/<name>.aegis`).
- Never export Root CA private keys from `aegis`, and never commit `.aegis`, `.p12`, `.pem`, `.key`, or machine-specific paths/hosts into this public repository.
- Keep `AGENTS.md`, `CLAUDE.md`, and `GEMINI.md` at the repo root identical (three real files, no symlinks).
