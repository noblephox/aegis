# Aegis Panel Addon — Architecture & Implementation Plan

> **Status:** Approved architecture & implementation plan.

## 1. Goals & Core Constraints

**Aegis Panel** is an **optional, self-hosted addon** for managing Caddy sites and multi-method access control on an Aegis-protected server.

- **Core stays 100% standalone:** `aegis` CLI and `caddy-aegis` continue to work identically with plain Caddyfiles and zero panel dependency.
- **Simple addon installation (`/opt/aegis-panel`):** Copy `docker-compose.yml` + `.env`, set `DOMAIN`, `AEGIS_PANEL_SUBDOMAIN`, and `AEGIS_PANEL_GROUPS` (optional), add two lines to `/etc/caddy/Caddyfile`, and run `docker compose up -d`.
- **Panel itself is always mTLS-only:** Access to `https://<AEGIS_PANEL_SUBDOMAIN>.<DOMAIN>` always enforces strict `require_and_verify` mTLS via `caddy-aegis`. If `AEGIS_PANEL_GROUPS` is unset/empty, any valid mTLS cert in the scope is allowed; otherwise the cert must carry a matching group.
- **Ashy-based frontend:** Built on the **Ashy v2** admin kit (Next.js 16, React 19, Tailwind CSS v4, Base UI, TanStack Table v9, dynamic OKLCH themes, fail-closed `PROXY_SECRET`).
- **All Caddy projects visible & manageable:** Shows both panel-managed projects (full CRUD + access policies) and external sites defined manually in `/etc/caddy/Caddyfile` (read-only visibility).
- **Composable auth methods per project:** Every managed project (e.g., `test.domain.com → 127.0.0.1:10110`) can be set to **Public (no auth)** or **Protected** using any combination of:
  1. **mTLS + required groups** (empty groups = any valid cert in scope)
  2. **Login & Password** (selected panel Users)
  3. **Token** (selected panel Tokens)

---

## 2. High-Level Architecture

```
                                 Internet (HTTPS :443)
                                           │
                          ┌────────────────▼────────────────┐
                          │ Host: caddy-aegis (systemd)     │
                          │ /etc/caddy/Caddyfile            │
                          │   admin unix//run/caddy/admin.sock|0660
                          │   import /etc/caddy/aegis.caddy │
                          │   import /etc/caddy/aegis-panel/*.caddy
                          └──┬─────────────┬─────────────┬──┘
                             │             │             │
        ┌────────────────────┘             │             └─────────────────────┐
        │ (1) Panel Domain                 │ (2) mTLS-only Project             │ (3) Hybrid / Users / Tokens Project
        │ aegis.<DOMAIN>                   │ admin.<DOMAIN>                    │ test.<DOMAIN>
        │ mode: require_and_verify         │ mode: require_and_verify          │ mode: verify_if_given + aegis optional
        │ aegis <AEGIS_PANEL_GROUPS>       │ aegis ops admin                   │ forward_auth -> panel-api /internal/verify
        │ + X-Aegis-Proxy-Secret           │ (100% in-process in Caddy;        │ (mTLS OR HTTP Basic Auth OR Bearer/Token)
        │                                  │  survives panel downtime)         │
        ▼                                  ▼                                   ▼
┌────────────────────────────────────────┐ ┌───────────────────────┐   ┌──────────────────────┐
│ /opt/aegis-panel (docker-compose)      │ │ Host/Local Upstream   │   │ Host/Local Upstream  │
│                                        │ │ e.g. 127.0.0.1:3000   │   │ e.g. 127.0.0.1:10110 │
│  ┌──────────────┐    ┌──────────────┐  │ └───────────────────────┘   └──────────────────────┘
│  │ panel-web    │───▶│ panel-api    │  │
│  │ (Next.js 16  │    │ (Go, SQLite) │──┼── writes /etc/caddy/aegis-panel/{00-panel,10-projects}.caddy
│  │  Ashy UI)    │    │              │──┼── reloads & reads Caddy via /run/caddy/admin.sock
│  │ 127.0.0.1:   │    │ 127.0.0.1:   │  │
│  │   18080      │    │   18081      │  │
│  └──────────────┘    └──────┬───────┘  │
│                             ▼          │
│                     /data/panel.db     │
└────────────────────────────────────────┘
```

### Why Two Services (`panel-api` in Go + `panel-web` in Next.js/Ashy)?
1. **Least privilege:** Only `panel-api` mounts `/run/caddy/admin.sock` and `/etc/caddy/aegis-panel`. The Next.js `panel-web` frontend has zero access to Caddy's admin socket, filesystem, or password hashes.
2. **Matches Ashy's architecture:** Ashy natively proxies API calls to `BACKEND_URL` (`http://panel-api:8081`) and validates upstream identity via `PROXY_SECRET`.
3. **Fast, tiny `forward_auth`:** Go serves `/internal/verify` with sub-millisecond token/Basic Auth checks, pure-Go SQLite (`modernc.org/sqlite`), and `golang.org/x/crypto/argon2` — ~15 MB container image, zero native Node addon headaches on Linux amd64/arm64.

---

## 3. Authentication & Authorization Flows

### 3.1 Panel Access (`https://<AEGIS_PANEL_SUBDOMAIN>.<DOMAIN>`)
- On `panel-api` startup, it generates `/etc/caddy/aegis-panel/00-panel.caddy`:
  - Uses `tls { client_auth { mode require_and_verify; trust_pool aegis } }`
  - Uses `aegis` (if `AEGIS_PANEL_GROUPS` is empty) or `aegis <group1> <group2> ...`
  - Strips untrusted `X-Auth-Username` / `X-Aegis-Proxy-Secret` and injects:
    - `X-Auth-Username {http.aegis.user}` (consumed by Ashy UI)
    - `X-Auth-Groups {http.aegis.groups}`
    - `X-Aegis-Proxy-Secret <generated-256bit-secret>` (Ashy fails closed if missing/mismatched)
  - Reverse-proxies to `127.0.0.1:18080` (`panel-web`, bound only to loopback).
- Result: Panel is **always** strictly mTLS-protected; non-mTLS clients fail at the TLS handshake.

### 3.2 Managed Project Auth Modes
Each managed project has `auth_mode`:
- **`public`** — No auth. Caddy renders a plain `reverse_proxy <upstream>` (no `client_auth`, no `aegis`, no `forward_auth`).
- **`protected`** — One or more enabled mechanisms evaluated with **OR** semantics (satisfying **any** enabled mechanism grants access):

| Enabled Methods | Caddy TLS `client_auth` | How Caddy Enforces It | Runtime Dependency on Panel |
|---|---|---|---|
| **mTLS only** | `require_and_verify` | Native `aegis [groups...]` in Caddy | **None** (works even if panel container is stopped) |
| **Users and/or Tokens only** | *(none)* | `aegis { mode optional }` (header/trailer strip) → `forward_auth` → `panel-api /internal/verify` | `panel-api` |
| **mTLS + (Users and/or Tokens)** | `verify_if_given` | `aegis { mode optional }` → `forward_auth` → `panel-api /internal/verify` | `panel-api` |

#### Required Small Addition to `caddy-aegis` (`caddy/handler.go`)
Add an explicit `mode optional` block option (`aegis { mode optional }`) to `http.handlers.aegis`:
- Uses block subdirective syntax (not a positional keyword) so it can never collide with a group literally named `optional`.
- Rejects combining `mode optional` with `groups` or `users` at parse & provision time.
- **Always** strips all spoofed `X-Aegis-*` / `X_Aegis_*` headers, trailers, `Connection`/`Trailer` tokens, clears stale `{http.aegis.*}` placeholders, and wraps `r.Body` for post-EOF trailer stripping.
- If a valid, unrevoked, in-scope client certificate is presented, injects verified `X-Aegis-{User,Groups,Scope,Serial}` headers + `{http.aegis.*}` placeholders.
- If no client certificate is presented (or it is invalid/expired/revoked), leaves `X-Aegis-*` **empty** and passes through to the next handler (`forward_auth`), which enforces the project's full policy.
- Existing `aegis` / `aegis group1 group2` remains 100% fail-closed and unchanged.

#### How Login & Password Works (Plain HTTP Basic Auth)
Because upstream services can be anything (FastAPI APIs, Grafana, static tools, webhooks, SPAs), Aegis Panel does **not** inject or hijack any URL routes (no `/__aegis/login` page, no cookies). Instead, Login & Password uses standard **HTTP Basic Auth** (`Authorization: Basic <base64(login:password)>`):
- On unauthorized requests when `users` auth is enabled, `panel-api /internal/verify` responds with `401 Unauthorized` and `WWW-Authenticate: Basic realm="Aegis"` (browsers show the native prompt; `curl -u user:pass` and API clients send the header directly).
- `panel-api` verifies credentials against the user's Argon2id password hash, checks `enabled = 1`, and confirms the user is assigned to that project.
- **Performance for browser sub-requests:** Because browsers send `Authorization: Basic` on every asset request, `panel-api` caches verified credential digests in memory for 60 seconds keyed by `HMAC-SHA256(runtime_key, user_id || password_hash || raw_password)` (plaintext passwords are never cached).
- **Brute-force protection:** Per-IP and per-login rate limiting on failed Basic Auth attempts.
- **Immediate invalidation:** Disabling/deleting a user, resetting their password, or removing them from a project immediately flushes the verified-credential cache so access is revoked on the very next request.

#### How Token Auth Works
- **Auto-generated (default) or custom pasted:**
  - Auto-generated format: `aeg_<8-hex-prefix>_<32-url-safe-chars>` (≥192 bits of entropy).
  - Custom pasted token: accepted if length ≥ 24 characters (trimmed/validated, no control characters).
- Stored in SQLite as `prefix` (first 12 chars for UI display, e.g., `aeg_4f9a12bc_••••`) + `SHA-256(token)` hash; full secret shown **once** at creation.
- Accepted via `Authorization: Bearer <token>` or `Aegis-Token: <token>` (using `Aegis-Token` avoids colliding with `X-Aegis-*` identity header stripping AND with an upstream service's own `Authorization` or `X-API-Key` header; Caddy also strips `Aegis-Token` before proxying upstream).
- Verified in constant time (`subtle.ConstantTimeCompare`), checked against `enabled`, optional `expires_at`, and project assignment; updates `last_used_at` (throttled writes).
- When `tokens` auth is enabled without `users`, unauthorized responses return `401 Unauthorized` with `WWW-Authenticate: Bearer realm="Aegis"`.

#### Verified Upstream Headers Passed to Protected Projects
On success, Caddy forwards clean identity headers (after stripping all spoofed variants):
- `X-Aegis-Auth-Method`: `mtls` | `basic` | `token`
- `X-Aegis-User`: mTLS `CN`, User `login`, or `token:<name>`
- `X-Aegis-Groups`: mTLS groups CSV (empty for basic/token)
- `X-Aegis-Scope`: scope name

---

## 4. Caddy Integration & Synchronization Protocol

### 4.1 Host Caddy Prerequisites (Only Needed When Installing Panel)
Two lines in `/etc/caddy/Caddyfile`:
```caddyfile
{
    admin unix//run/caddy/admin.sock|0660
    aegis {
        scope <scope>
        ca_cert /etc/aegis/ca.pem
        crl /etc/aegis/crl.pem
    }
}

import /etc/caddy/aegis.caddy
import /etc/caddy/aegis-panel/*.caddy
```
And in `/etc/systemd/system/caddy.service`:
- `RuntimeDirectory=caddy`
- `RuntimeDirectoryMode=0750`
- `ReadWritePaths=/var/lib/caddy /run/caddy`

### 4.2 Atomic Apply & Rollback Flow
Whenever a project is created, edited, toggled, or deleted (and on `panel-api` startup):
1. Validate domain (strict FQDN regex, not equal to panel domain, no collision with existing managed or external sites), upstream (`host:port` or `http(s)://host:port`, rejecting Caddyfile metacharacters), and groups.
2. Render `00-panel.caddy` and `10-projects.caddy` into temp files inside `/etc/caddy/aegis-panel/` (`O_EXCL`, `0640`), keeping backups of the previous files.
3. Atomically `rename` into place.
4. Read `/etc/caddy/Caddyfile` (mounted `:ro`) and POST it to Caddy's Admin API (`POST http://unix/load` with `Content-Type: text/caddyfile` over `/run/caddy/admin.sock`).
5. If Caddy returns `200 OK`: commit complete, record audit entry.
6. If Caddy returns an error: **immediately restore previous `.caddy` files**, reload previous config if needed, and return Caddy's exact validation error to the UI (DB transaction rolled back!).

### 4.3 Discovering External (Manual) Caddyfile Projects
- `panel-api` queries `GET http://unix/config/apps/http/servers` over `/run/caddy/admin.sock`.
- Diffs live hostnames against `panel.db` managed project domains + the panel's own domain:
  - **Managed:** full edit/toggle/delete in UI.
  - **Panel:** displayed as a locked system entry (`aegis.<DOMAIN>`).
  - **External (Caddyfile):** displayed read-only with its detected upstreams and whether `http.handlers.aegis` is present, so operators see **every** site registered in Caddy in one place.

---

## 5. Data Model (SQLite in `/data/panel.db`)

| Table | Key Columns |
|---|---|
| `projects` | `id`, `name`, `domain` (unique), `upstream`, `enabled`, `auth_mode` (`public`\|`protected`), `mtls_enabled`, `mtls_groups_json`, `mtls_match` (`any`\|`all`), `users_enabled`, `tokens_enabled`, `websocket_enabled`, `note`, `created_at`, `updated_at` |
| `users` | `id`, `name`, `login` (unique), `password_hash` (Argon2id), `enabled`, `note`, `last_auth_at`, `created_at`, `updated_at` |
| `tokens` | `id`, `name`, `prefix`, `token_hash` (SHA-256), `enabled`, `expires_at`, `note`, `last_used_at`, `created_at`, `updated_at` |
| `project_users` | `project_id`, `user_id` (composite PK, FK cascade) |
| `project_tokens` | `project_id`, `token_id` (composite PK, FK cascade) |
| `audit_log` | `id`, `actor`, `action`, `target_type`, `target_name`, `detail_json`, `created_at` |

Runtime secrets (`proxy_secret`, `internal_auth_secret`, `cache_hmac_key`) are auto-generated once on first boot and stored in `/data/secrets.json` (`0600`).

---

## 6. Ashy Frontend UI Plan (`panel/web`)

Built directly from the **Ashy v2.0.0** kit (obeying Ashy's `AGENTS.md`, ESLint rules, semantic tokens, light/dark OKLCH themes, and zero raw HTML tables/selects):

1. **Overview (`/`)**
   - `KpiStrip`: Total Caddy Sites (Managed + External), Protected vs Public, Active Users, Active Tokens.
   - Scope & Caddy Health card: live Caddy connection status, Scope name, Panel domain & allowed mTLS groups.
   - Recent Audit Log feed (who changed what project/user/token and when).
2. **Projects (`/projects`)**
   - `FilterBar` + TanStack `DataTable`: Domain (with clickable safe external link), Upstream (`127.0.0.1:10110`), Source badge (`Managed` / `Caddyfile` / `Panel`), Auth summary badges (`mTLS: admin, ops`, `2 Users`, `1 Token`, `Public`), Enabled status, Actions.
   - **Add / Edit Project Dialog (or dedicated route `/projects/new`, `/projects/[id]`):**
     - Name, Domain (`test.domain.com` with `.${DOMAIN}` quick-suffix hint), Upstream (`127.0.0.1:10110`), Enabled toggle.
     - Access Policy selector:
       - `Public (No Auth)` OR `Protected` with three clear cards/toggles:
         - **mTLS**: toggle + groups tag input (helper text: *"Leave empty to allow any valid certificate in this scope"*) + `any`/`all` `SelectField`.
         - **Users**: toggle + multi-select picker of panel Users (with link to create a user).
         - **Tokens**: toggle + multi-select picker of panel Tokens (with link to create a token).
     - Live Caddyfile preview snippet (read-only) + `ActionButton` ("Save & Reload Caddy") + `ConfirmDialog` for delete.
3. **Users (`/users`)**
   - `DataTable`: Display Name, Login, Status (`Active`/`Disabled`), Assigned Projects count, Last Auth, Actions (`Edit`, `Reset Password`, `Disable/Enable`, `Delete`).
   - Create User dialog: `Name`, `Login`, `Password` (with generator button & strength check), optional `Note`.
4. **Tokens (`/tokens`)**
   - `DataTable`: Name, Prefix (`aeg_7f2a9c1b_••••`), Status (`Active`/`Expired`/`Revoked`), Assigned Projects count, Expires, Last Used, Actions (`Revoke`/`Delete`).
   - Create Token dialog: `Name`, `Token` (auto-generated high-entropy default or custom input ≥ 24 chars), optional Expiry, `Note` → one-time copy modal after creation.

---

## 7. Server Installation Experience (`/opt/aegis-panel`)

```sh
# 1. Create panel directory
sudo mkdir -p /opt/aegis-panel/data /etc/caddy/aegis-panel
sudo chown -R root:caddy /etc/caddy/aegis-panel
sudo chmod 0770 /etc/caddy/aegis-panel

# 2. Copy docker-compose.yml & .env.example from the repo/release into /opt/aegis-panel
cd /opt/aegis-panel
cp .env.example .env
```

`/opt/aegis-panel/.env`:
```env
DOMAIN=example.com
AEGIS_PANEL_SUBDOMAIN=aegis
# Comma-separated mTLS groups allowed to access the panel.
# Leave empty to allow any valid mTLS certificate in this Caddy scope.
AEGIS_PANEL_GROUPS=admin

# GID of the host `caddy` group (from `getent group caddy | cut -d: -f3`)
CADDY_GID=998
```

```sh
# 3. Start the panel (automatically writes 00-panel.caddy & binds https://aegis.example.com)
docker compose up -d
```

Docker images are published automatically on `v*` tags to GitHub Container Registry using GitHub Actions' built-in `GITHUB_TOKEN` (`packages: write` scoped strictly to the Docker publish job — no separate registry account or PAT required):
- `ghcr.io/noblephox/aegis-panel-api:vX.Y.Z` (`latest`) — `linux/amd64`, `linux/arm64`
- `ghcr.io/noblephox/aegis-panel-web:vX.Y.Z` (`latest`) — `linux/amd64`, `linux/arm64`

---

## 8. Phased Implementation Plan

| Phase | Scope | Exit Criteria |
|---|---|---|
| **P1** | Plan & Spec (`docs/PANEL_PLAN.md`) | User approves architecture, auth UX, and env/compose contract. |
| **P2** | `caddy-aegis` `optional` mode (`caddy/`) | `aegis optional` strips all spoofed headers/trailers, verifies presented mTLS certs, passes through when absent; `go test -race` + `xcaddy` pass. |
| **P3** | Panel Backend (`panel/api`, Go) | SQLite schema, Users (Argon2id + Basic Auth with keyed verified-credential cache & rate limiting), Tokens (auto/custom, SHA-256), `/internal/verify`, Caddyfile renderer, Admin API Unix-socket reload + rollback + external site discovery; full `go test -race` suite + security review. |
| **P4** | Panel Frontend (`panel/web`, Ashy v2) | Scaffolded from Ashy v2, Overview / Projects / Users / Tokens screens, Ashy DoD (`typecheck`, `lint`, `test`, `next build`, browser verification across themes/viewports). |
| **P5** | Docker, GHCR Release & Live Rollout | `panel/deploy/docker-compose.yml`, `.env.example`, GHCR publish in `release.yml`, `v0.2.0` release, and end-to-end deployment + mTLS/Users/Tokens/Public testing on a live server. |
