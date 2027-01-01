# aegis

Single-server zero-trust reverse-proxy CA and Caddy access control (`aegis` Go daemon + root-only CLI) paired with stock Caddy v2, plus two optional, independent Ashy-based services: a web panel (`frontend/`) and an SSO portal (`portal/`).

## Repository Layout

- `docs/V2_SPEC.md` — Complete v2 architecture, threat model, SQLite schema, stock Caddy integration, built-in SSO contract, and 100% CLI ↔ Panel parity matrix.
- `docs/SSO_PORTAL_CONTRACT.md` — Backend contract for optional SSO portals (and management panel / enrolled apps) plus HTTP Basic Auth fallback behavior when no SSO portal is configured.
- `cmd/aegis/` — Single Go binary entrypoint (`aegis serve` daemon + `aegis <cmd>` root-only CLI).
- `internal/ca/` — ECDSA P-256 Root CA, client cert issuance (no groups in X.509), PKCS#12, atomic file writes.
- `internal/store/` — Pure-Go SQLite (`modernc.org/sqlite`) store with first-class `groups`, unified `User` + `groups[]` + `0..1` (`user_mtls`, `user_tokens`, `user_sso`), `sso_sessions`, `projects`, `ca_keys`, `audit_log` (with TTL + max-size pruning), and `LogPolicy` settings.
- `internal/logging/` — Rotating JSONL event logger (`/var/log/aegis/aegis.log`) for daemon lifecycle and auth/SSO events with per-file max size, total size cap, TTL pruning, stats, and tailing.
- `internal/auth/` — `/internal/verify` (project access) and `/internal/session` (never-blocking identity for the SSO portal) handlers for stock Caddy `forward_auth` (in-memory cache flushed immediately on mutations, one password checker with limits for the password prompt and the SSO portal, HTML refusals for page loads, mTLS fingerprint lookup, SSO cookie sessions with HTTP Basic Auth fallback when no SSO portal is configured, Bearer/`Aegis-Token`/Basic-token auth, strict groups-only authorization — zero-group users and zero-group protected projects fail closed).
- `internal/sso/` — SSO login API (`/_auth/login`, `/_auth/logout`: Argon2id, sessions, CSRF, rate limiting; the handoff to other domains); the login page is the `portal/` app.
- `internal/caddy/` — Strict validators, stock Caddy v2 snippet renderer (`00-sso.caddy`, `10-projects.caddy` including rolling JSON access logs in `/var/log/aegis/caddy/access.log`; one header contract for every app: `X-Proxy-Secret`, `X-Forwarded-User`, `X-Forwarded-Groups`, `X-Auth-Method`, same-origin `/_auth/logout`), app env generator, and atomic Admin API Unix-socket sync/rollback.
- `internal/api/` — Unified `/api/v1/*` management API served over `/run/aegis/aegis.sock` (`SO_PEERCRED uid == 0`, actor `root`) and loopback HTTP (`BACKEND_TOKEN` + panel project's live access policy, including public mode when configured).
- `internal/backup/` — Argon2id + XChaCha20-Poly1305 encrypted backup and restore.
- `internal/daemon/` — Idempotent bootstrap (used by `aegis init`) and systemd daemon runner (`aegis serve`, with periodic session/audit/log pruning).
- `internal/cli/` — Thin Cobra CLI over `/run/aegis/aegis.sock` (`--json` everywhere): setup is `aegis init`, `aegis init webpanel` (creates `sudo` or `--group` override and registers the panel as a normal editable project), `aegis init sso`; management via `aegis groups`, `aegis users`, `aegis projects`, `aegis audit`, `aegis logs`. Optional modules (`panel`, `sso`, `tunnel`) are installed with `aegis modules` (`modules.go`), as root through Docker; the daemon never touches Docker.
- `tui/` — `aegis-ui`, the full-screen app that `sudo aegis` opens (Rust, ratcn): same socket and API as the CLI, and `aegis modules ... --json` for modules.
- `internal/dns/` — Where names lead, the records of domains managed at Cloudflare (only those Aegis made), and the addresses of this server.
- `internal/certs/` — Certificates from Let's Encrypt for domains at Cloudflare (ACME with DNS records), as files that Caddy reads.
- `internal/tunnel/` — Tunnel to other servers: hub (`aegis tunnel run`, own service and user), agent (`aegis agent`), AmneziaWG in user space; the jump host for SSH to those servers (`ssh.go`).
- `scripts/install-agent.sh` — Installs or updates the agent on another server.
- `deploy.go` — Embeds the modules' compose files into the CLI.
- `frontend/` — Optional Ashy Next.js 16 web panel + `frontend/deploy/docker-compose.yml` (`/opt/aegis-frontend`, `network_mode: host`).
- `portal/` — Optional SSO portal: a slim Ashy Next.js 16 app (login screen, signed-in card, theme) + `portal/deploy/docker-compose.yml` (`/opt/aegis-sso`). Served on `auth.<domain>` behind `/internal/session`; it never calls the daemon (the browser posts to `/_auth/*`).
- `scripts/install.sh` — One-line SHA-256-verified installer for `aegis` + stock Caddy (2.10 or newer; a server's own Caddy is checked, never changed) + systemd units (`--domain` optional; otherwise `sudo aegis init` asks).
- `.github/workflows/` — CI (`ci.yml`) and Release (`release.yml`: Linux tarballs with `aegis` and `aegis-ui`, `install.sh`, `install-agent.sh`, `SHA256SUMS`, and GHCR `aegis-frontend` + `aegis-sso` images).

## Rules

- Keep 100% feature parity between `sudo aegis ...` CLI and `frontend/` web panel (both are thin clients over `/api/v1/*`).
- Keep core `aegis` + stock Caddy (users, projects, mTLS, token, and SSO via HTTP Basic Auth fallback) fully functional without Docker; both the web panel (`frontend/`) and the SSO portal (`portal/`) are completely optional, replaceable via `docs/SSO_PORTAL_CONTRACT.md`, and neither may require the other.
- Never run `aegis serve` as `root`; keep `/var/lib/aegis/ca.key` `0600 aegis:aegis` and `/run/aegis/aegis.sock` `0600 aegis:aegis` gated by `SO_PEERCRED uid == 0`.
- Never commit `.db`, `.key`, `.pem`, `.p12`, `.enc`, `.env`, or machine-specific paths/hosts into this public repository.
- Keep `AGENTS.md`, `CLAUDE.md`, and `GEMINI.md` at the repo root identical (three real files, no symlinks).

## UI (`frontend/`, `portal/`)

Built with Ashy. Before building: read `frontend/VISION.md` (what the owner wants) and
`frontend/.agents/skills/ashy/SKILL.md` (which parts to use). Before calling a new or changed screen
done: go through `frontend/.agents/skills/ashy-align/SKILL.md` until a reviewer that did not build it
says ready. Without that say "not aligned yet", not "done". `frontend/.ashy-version.json` names the kit
version the panel has; the kit's files (`components/{kit,ui,widgets}`, `app/kit.css`, ...) are not patched here.
