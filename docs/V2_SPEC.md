# Aegis v2 — Architecture & Implementation Specification

> **Status:** Approved design specification (clean-slate v2 for a fresh server deployment).
> **Supersedes:** v1 offline-vault Rust CLI (`cli/`), custom `caddy-aegis` module (`caddy/`), and Ashy v2 HTTP Basic Auth panel (`panel/`).

---

## 1. Overview & Architectural Shift

Aegis v2 is a **single-server, zero-trust reverse-proxy identity and access control system** built around **stock Caddy v2** and a single Go control-plane binary (**`aegis`**), plus two optional, independent Next.js services built on Ashy: the web panel (**`aegis-frontend`**) and the SSO portal (**`aegis-sso`**).

### What changes from v1 → v2

| Dimension | v1 (`v0.2.x`) | v2 (This Spec) |
|---|---|---|
| **Scope model** | Multi-scope offline vaults on operator laptop; cluster-shareable CA | **1 server = 1 scope.** The target server owns its own Root CA and all state. |
| **Source of truth** | Split: `~/.aegis/*.aegis` (Rust) + `/data/panel.db` (Go) | **Single SQLite DB + CA** owned by the `aegis` daemon on the server. |
| **CLI vs Panel** | Disjoint features (CLI = mTLS only; Panel = projects/Basic/tokens only) | **100% feature parity.** Both CLI and Panel are thin clients over the exact same control-plane API. |
| **Caddy binary** | Custom `xcaddy` build (`caddy-aegis` Go module) + `crl.pem` polling | **Stock Caddy v2** (`trust_pool file` + `forward_auth`). Instant revocation, zero custom Caddy builds. |
| **Identity model** | Separate cert holders, Basic Auth users, and standalone tokens | **Unified `User`** with `groups[]` and **`0..1`** of each credential: **mTLS**, **Token**, **SSO**. |
| **Groups** | Baked into immutable X.509 cert extensions | **Live DB-backed groups** evaluated on every request (with instant cache invalidation). |
| **Browser login** | HTTP Basic Auth (no logout, browser popups) | **SSO with HTTP Basic Auth fallback:** `--auth sso` works out of the box via HTTP Basic Auth (`X-Auth-Method: basic`); adding the optional SSO portal (`aegis-sso` or any app implementing [docs/SSO_PORTAL_CONTRACT.md](SSO_PORTAL_CONTRACT.md)) upgrades it to scoped cookie SSO on `auth.<domain>`. |
| **Installables** | Laptop CLI + server `caddy-aegis` + `/opt/aegis-panel` | **Core** (`curl ... \| sudo bash`, `aegis init`) + two optional, independent services: **web panel** (`/opt/aegis-frontend`, `aegis init webpanel`) and **SSO portal** (`/opt/aegis-sso`, `aegis init sso`). |

---

## 2. Threat Model & Trust Boundaries

> **Plain statement on the CA trade-off:** v1 kept Root CA private keys off servers so a server compromise could not mint certificates. v2 deliberately reverses that assumption because **each server is its own isolated scope**. If an attacker obtains `root` on the server, they already control Caddy, every loopback service behind Aegis, and process memory — so an on-server CA passphrase would break unattended reboots and online cert issuance without stopping a `root` attacker.
>
> **Cost accepted plainly:** Recovering from a full host compromise requires provisioning a clean host (or running `aegis ca rotate --immediate`) and reissuing client certificates for that server. Because the CA is strictly per-server, no other machine is affected.

### Privilege Isolation (Defense-in-Depth)

| Boundary | Enforcement |
|---|---|
| **Daemon runs non-root** | `aegis serve` runs as dedicated system user **`aegis`** (`/usr/sbin/nologin`), **never as `root`**. Because it handles untrusted internet input (`/_auth/login`, `/internal/verify`), a bug in the daemon does not grant `root` on the host. |
| **Root CA key isolation** | `/var/lib/aegis/ca.key` is stored unencrypted with mode **`0600 aegis:aegis`** (same model as `/etc/ssh/ssh_host_*_key` and Caddy's ACME keys). Never readable by `caddy`, `aegis-frontend`, or any enrolled app container. |
| **Public CA bundle only for Caddy** | Caddy only reads `/var/lib/aegis/ca.pem` (`0644 aegis:caddy`), never `ca.key` or `aegis.db`. |
| **Root-only CLI gate** | The CLI connects to `/run/aegis/aegis.sock` (`0600 aegis:aegis`). Linux `root` can open the socket; the daemon checks `SO_PEERCRED` and requires **`uid == 0`**. Non-root users cannot use `aegis` CLI; `sudo aegis ...` needs no cert, token, or passphrase. |
| **Portal isolation** | Optional `aegis-sso` runs like the panel (`network_mode: host`, `127.0.0.1:<port>`, read-only, no capabilities) but holds **no** daemon credentials: it only renders pages. The browser posts credentials to `/_auth/login`, which Caddy routes to the daemon; the portal learns who is signed in from `X-Forwarded-User` behind its own `X-Proxy-Secret`. |
| **Panel isolation** | Optional `aegis-frontend` runs in Docker with `network_mode: host`, binding `127.0.0.1:<port>`, authenticating to `aegis` loopback API via `BACKEND_TOKEN` + verified `X-Forwarded-User`. The loopback API follows the live rules of the panel's own project, and refuses when there is none or it can't be read. The daemon **never** binds to `docker0` or `0.0.0.0`: `--listen` takes only addresses of the machine itself, keeping enrolled bridge-networked app containers isolated from Aegis APIs. |
| **Enrolled apps** | Must bind strictly to `127.0.0.1:<port>` (never `0.0.0.0`). `aegis project add` warns if an upstream is not loopback. |
| **Header spoofing** | Every Aegis-managed site (including `public` projects, `--public-path` exceptions and the SSO portal) strips incoming `X-Forwarded-User`, `X-Forwarded-Groups`, `X-Auth-Method`, `X-Proxy-Secret` and `X-Aegis-*` in a `request_header` step before any other handler, and the same names with `_` for `-`, which CGI, WSGI and PHP take for the same (left out of the examples in section 6). The same step takes the identity header names out of `Connection`, so a client cannot make Caddy drop them on the way to the app. Headers are only *set* inside `reverse_proxy`/`forward_auth`, never deleted and set in the same block (Caddy applies a block's deletes after its sets). |
| **Backups** | Live runtime state in `/var/lib/aegis` is protected by OS permissions (`0710 aegis:caddy`, with `aegis.db` and `ca.key` `0600 aegis:aegis`). Off-server backups exported via `aegis backup` are **always encrypted** (Argon2id + XChaCha20-Poly1305) before leaving the host. |

---

## 3. System Topology (Core + 2 Optional Services)

```
                                  Internet (HTTPS :443)
                                            │
                           ┌────────────────▼────────────────┐
                           │   Stock Caddy v2 (systemd)      │
                           │   import /etc/caddy/aegis/*.caddy
                           │   reads /var/lib/aegis/ca.pem   │
                           └──┬─────────────┬─────────────┬──┘
                              │             │             │
   ┌──────────────────────────┘             │             └───────────────────────┐
   │ (1) SSO portal (optional)              │ (2) Web panel (optional)            │ (3) Projects
   │ auth.<domain>                          │ aegis.<domain>                      │ app.<domain>
   │ /_auth/login|logout -> aegis           │ client cert + panel group           │ public | mtls | sso | token
   │ else: forward_auth /internal/session   │ forward_auth /internal/verify       │ forward_auth /internal/verify
   │       -> aegis-sso                     │ -> aegis-frontend                   │ -> the app
   ▼                                        ▼                                     ▼
┌──────────────────────┐        ┌────────────────────────┐          ┌──────────────────────┐
│ /opt/aegis-sso       │        │ /opt/aegis-frontend    │          │ Any app              │
│ Ashy login app       │        │ Ashy panel             │          │ 127.0.0.1:<port>     │
│ 127.0.0.1:3200       │        │ 127.0.0.1:3100         │          └──────────────────────┘
│ (no daemon access)   │        └───────────┬────────────┘
└──────────────────────┘                    │ 127.0.0.1:18081, BACKEND_TOKEN + X-Forwarded-User
                                            ▼
┌──────────────────────────────────────────────────────────────────────┐
│ aegis serve (Go daemon, systemd, user: aegis, group: aegis + caddy) │
│   • /var/lib/aegis/ca.key (0600) + ca.pem + aegis.db (SQLite, WAL)   │
│   • /internal/verify, /internal/session, /_auth/login, /_auth/logout │
│   • Management API (/api/v1/*) on loopback + /run/aegis/aegis.sock  │
│   • Caddyfile sync + atomic reload/rollback via /run/caddy/admin.sock
└──────────────────────────────────────────▲───────────────────────────┘
                                           │ /run/aegis/aegis.sock (SO_PEERCRED uid == 0 -> actor "root")
                                    ┌──────┴──────┐
                                    │ sudo aegis  │ (same Go binary, CLI mode)
                                    └─────────────┘
```

Setup is three independent steps. Each asks for what it needs in a terminal (with defaults), takes the same answers as flags for scripts, and is safe to run again:

| Step | Asks for | Does |
|---|---|---|
| `sudo aegis init` | base domain | Creates the database and CA, hands `/var/lib/aegis` to the `aegis` user, starts `aegis.service` and waits until it answers. The domain cannot be changed later. |
| `sudo aegis init webpanel` | subdomain (`aegis`), port (`3100`), group (`sudo`) | Registers the panel's Caddy site; writes `PORT`, `AUTH_MODE`, `BACKEND_URL`, `BACKEND_TOKEN`, `PROXY_SECRET` into `/opt/aegis-frontend/.env` when that directory exists (otherwise prints them). Run again, it keeps what is not named: all groups, the upstream, being disabled. |
| `sudo aegis init sso` | subdomain (`auth`), port (`3200`); `--ttl`, `--no-wait` | Registers `auth.<domain>`; writes `PORT`, `AUTH_MODE=proxy`, `AUTH_SCOPE=.<domain>`, `PROXY_SECRET` into `/opt/aegis-sso/.env` likewise. Run again, also after `aegis sso remove`, it keeps address, port and lifetime. `--no-wait` turns on a portal of your own that does not send `X-Aegis-Portal` (section 5). |

The panel and the portal don't depend on each other: SSO works without the panel and the panel without SSO. `aegis webpanel status|remove` and `aegis sso status|remove` show or undo them (then `docker compose down` in their directory).

**Modules.** `aegis modules install panel|sso` does the whole step at once: it downloads the image of the same version, runs the setup above, writes the compose file (one that is there stays) and waits until the container answers. If the image can't be had, nothing has changed. `aegis modules [list]`, `update [module]` and `remove <module>` complete it. They need Docker; `aegis init webpanel` and `aegis init sso` stay for running the containers another way. State is derived, never stored: the daemon knows what is registered, `/healthz` whether it runs, `IMAGE_TAG` in its `.env` which version.

### Core: one-line installer

```sh
curl -fsSL https://github.com/noblephox/aegis/releases/latest/download/install.sh | sudo bash
sudo aegis init
```

`... | sudo bash -s -- --domain example.com` runs `aegis init --domain example.com` itself. What `install.sh` does:
1. Detects OS/arch (`linux/amd64`, `linux/arm64`).
2. Looks at the Caddy that is there. Older than 2.10 is refused before anything changes: 2.9 refuses the daemon's calls on the admin socket.
3. Downloads `aegis` (verified via release `SHA256SUMS`) and official stock `caddy` if not already installed (verified via Caddy's release SHA-512 `checksums.txt`).
4. Creates system users `aegis` (in supplementary group `caddy`) and `caddy` (if absent).
5. Creates `/var/lib/aegis` (`0710 aegis:caddy`), `/etc/caddy/aegis` (`2750 aegis:caddy`), `/var/log/aegis` (`0750 aegis:caddy`), `/var/log/aegis/caddy` (`0750 caddy:caddy`), and, if there is none, `/etc/caddy/Caddyfile` (`admin unix//run/caddy/admin.sock|0660`, `import /etc/caddy/aegis/*.caddy`).
6. Installs and starts `caddy.service`; installs `aegis.service` (started by `aegis init`, since the daemon refuses to run before a domain is set). Run again, it rewrites a unit only when it differs, keeps the former one beside it (`caddy.service.before-<date>`) and puts it back if Caddy does not start with the new one. Own lines belong in a drop-in (`systemctl edit`).
7. Checks as the user `aegis` that it can work with Caddy, and otherwise says what is missing and ends with an error, before `aegis init`.

**A server's own Caddy** is a `caddy.service` without "managed by Aegis" in it. Neither the unit nor the Caddyfile is ever changed, and Caddy is not restarted. It needs: `--config /etc/caddy/Caddyfile`, with the `admin` and `import` lines above; `RuntimeDirectory=caddy`; the group `caddy`; and leave to write `/var/log/aegis/caddy`.

### Optional services

Both ship as GHCR images with a `docker-compose.yml` + `.env.example` in each release (`webpanel-*`, `sso-*`):

```sh
sudo mkdir -p /opt/aegis-frontend && cd /opt/aegis-frontend   # or /opt/aegis-sso
# put the release's compose file and .env example here, as in the README
sudo aegis init webpanel                                       # or: sudo aegis init sso
sudo docker compose up -d
```

---

## 4. Identity, Credentials & Authorization Model

### 4.1 Actors & Privilege Hierarchy

1. **`root` (Reserved CLI Username)**
   - Built-in actor for `sudo aegis ...` over `/run/aegis/aegis.sock` (`SO_PEERCRED uid == 0`).
   - Not stored in the `users` table; cannot be created, edited, disabled, or deleted.
   - Always permitted to run any operation (break-glass guarantee — cannot be locked out by panel mistakes).
   - Recorded as `actor = "root"` in `audit_log` and displayed as `root` in the web panel.
2. **`sudo` (Reserved Built-in Group)**
   - A group assignable to any `User` (e.g., `alice`).
   - **Panel access:** `aegis init webpanel` creates the panel access group (default `sudo`, or `--group` override) and registers `Aegis Panel` as a **normal, editable project** (default mTLS + that group). Once created, it has the exact same options as any other project (mTLS, SSO, token, or even `public`; editable groups, enabled/disabled, or deletable).
   - **Operational parity:** anyone admitted to the panel has the **exact same permissions as `root`** (users, groups, credentials, projects, SSO, CA rotation, backups, audit & event logs, log retention policy).
3. **First-class Groups & Regular Users**
   - Groups are stored in a dedicated `groups` table (`name` matching `^[a-z0-9][a-z0-9._-]{0,62}$`, optional `description`). A fresh server has one group, **`everyone`**, made once (an update adds the present users to it and leaves the present projects alone). `default_users` and `default_projects` say whether each new user or project gets a group when the request names none. `aegis init webpanel` creates `sudo` (or the user's `--group` override) automatically.
   - Deleting a group that is still assigned to any user or project is rejected unless `--force` is passed.
   - Users can be created with **no groups** (they cannot access any protected project).
   - Microservice / bot pattern: create a dedicated user per service (e.g., `billing-worker`, `grafana-scraper`), assign narrow group(s) like `[billing]` or `[grafana]`, and issue only the credential it needs (e.g., `mtls` or `token`).

### 4.2 Unified `User` with `0..1` of Each Auth Method

Every user (`username` matching `^[a-z0-9][a-z0-9._-]{0,62}$`, excluding reserved `root`) has:
- `enabled` (`true` / `false`) — disabling a user immediately blocks **all** their credentials (`mtls`, `token`, `sso`), revokes active SSO sessions and closes open connections (6.3).
- `groups[]` — zero or more group names (`sudo`, `ops`, `billing`, ...).
- **At most ONE active credential of each type (enforced by schema `UNIQUE(user_id)`):**

| Method | Lifecycle Ops | Format & Verification |
|---|---|---|
| **mTLS** | `issue` / `rotate` / `revoke` | ECDSA P-256 leaf cert signed by server CA (`CN=<username>`, `O=aegis:<domain>`, `CA:FALSE`, `ExtKeyUsageClientAuth`, `KeyUsageDigitalSignature`, default TTL 90d, **no groups in X.509**). Tracked by lowercase hex SHA-256 fingerprint + serial. Client private key is returned **once** (`.p12` with high-entropy ≥80-bit passphrase or custom/none, and/or `.crt`+`.key`), never stored on server. `rotate` atomically replaces the active row and invalidates the old fingerprint immediately. |
| **Token** | `issue` / `rotate` / `revoke` | Auto-generated `aeg_<8-hex-prefix>_<32-url-safe-chars>` (≥192-bit entropy) or custom pasted (≥24 chars). Stored as `prefix` (`custom` for a pasted one: its start is part of a secret) + `SHA-256(token)` + optional `expires_at`; a date that can't be read counts as expired. Shown **once** on issue/rotate. A rotation that names no expiry gives the new token as long as the former one had; `expires_days: 0` is never. Accepted via `Authorization: Bearer <token>`, `Aegis-Token: <token>`, or HTTP Basic Auth where either the username or password carries the token (an SSO password is accepted that way only on `sso` projects without an active SSO portal, see the next row). |
| **SSO** | `set-password` / `rotate` / `disable` | Argon2id password hash (`m=64 MiB, t=3, p=1`). With the optional SSO portal enabled (`auth.<domain>/login`), issues an opaque 256-bit `aegis_session` cookie (`Domain=.<domain>; Path=/; HttpOnly; Secure; SameSite=Lax`, session ID stored as SHA-256 hash in `sso_sessions`). Without the SSO portal, `--auth sso` projects automatically fall back to HTTP Basic Auth against the same Argon2id password hash (`X-Auth-Method: basic`; Caddy strips `Authorization` so passwords never reach upstream apps). Both ways share the limits described in 4.4. Rotating or disabling immediately revokes all sessions and flushes caches for that user; a sign-in whose password was checked before that, and is saved after it, is refused. |

### 4.3 Projects & the 4 Auth Modes

Each project has:
- `name`, `domains` (0..50 names, each of one project only), `upstream` (`127.0.0.1:<port>` or `http(s)://...`), `enabled`, `note`.
- **`auth_mode`:**
  - **`public`** — No authentication required.
  - **`protected`** — One or more enabled methods from **`mtls`**, **`sso`**, **`token`** (evaluated with **OR** semantics).
    - `sso` works even before running `aegis init sso` (falling back to HTTP Basic Auth); adding the optional SSO portal upgrades all `sso` projects to cookie-based single sign-on.
- **Authorization (Strict Groups Only):**
  - `groups[]` (selected from registered groups; matched with **any** — belonging to at least one listed group grants access). Projects from the first v2 version may still ask for **all** of their groups: they keep that until someone changes their groups or sign-in methods, and the answer to that change says so.
  - **Fail-closed:** a user with no groups cannot access any protected project, and a protected project with empty `groups[]` grants access to nobody. There is no implicit supergroup bypass — list every group that should have access on the project.
  - No per-project user lists — groups are the sole authorization abstraction.
- **Optional modifiers:**
  - **`rules`**, an ordered list of `{path, access: groups|anyone, groups}`, and **`rest_access`** for everything no rule names (`groups`: the project's own). **The first match counts.** The daemon decides (`auth.GateFor`, from the raw `X-Forwarded-Uri`, with Caddy's own path matching); Caddy only lets the paths for anyone through by itself, minus the paths of every rule for groups above them. A rule for groups on `/x` or `/x/*` covers both, and `*` can only be its last character; one for anyone is taken as written. A path that can be read in two ways, or that Caddy and the daemon read differently, has to pass every rule for groups and the project's own groups. On projects with such rules `X-Original-URL` and `X-Rewrite-URL` never reach the app. The panel's own project can't have rules for groups.
  - A `public` project has no rules, and a request that names some is refused. "Open, but `/admin` only for ops" is a protected project with `rest_access: anyone`.
  - `public_paths` is what older clients see of this: the rules for anyone.
  - **`--public-path <pattern>`** (repeatable, e.g., `/webhook/*`, `/healthz`) — Bypasses auth for matching paths. Identity headers are still stripped; the proxy secret is still sent. Letter case is ignored (`/Webhook/x` counts too). A path that an app may read differently from Caddy never counts as public and needs sign-in: `.` or `..` segments, `//`, `\`, `;`, encoded `#`, `%`, `.`, `/`, `;`, `?`, `\` or control characters, and overlong UTF-8. The query is not looked at.
- **Proxy secret:** every project has its own random `proxy_secret` (created with the project, kept across edits, printable with `aegis project env` or the panel's Reveal).

### 4.3.1 What every app behind Aegis receives

The contract is the same for every project and every kind of app; Ashy apps need no special mode.

| Header / route | When | Meaning |
|---|---|---|
| `X-Proxy-Secret: <project secret>` | Every request, public paths and `public` projects included | The request came through Caddy. Compare it (constant time) with `PROXY_SECRET` before trusting any other header. |
| `X-Forwarded-User: <username>` | Authenticated requests | The user. |
| `X-Forwarded-Groups: <a,b,c>` | Authenticated requests | The user's groups, comma-separated and sorted. |
| `X-Auth-Method: mtls \| sso \| basic \| token` | Authenticated requests | How the request authenticated. `sso` means a portal cookie session the app can offer to sign out of; `basic` means HTTP Basic Auth fallback (no session logout). |
| `POST /_auth/logout` (same origin) | Projects with `sso` when SSO portal is enabled | Routed by Caddy to the daemon: revokes the session and clears the `.<domain>` cookie. The app then reloads; the next page load is anonymous, so Aegis redirects it to the portal. Apps never need the portal's URL. |
| `Aegis-Token` removed | Every request | An API token never reaches an app this way. |
| `Authorization: Basic` removed | Projects with `sso`, public paths included, with or without the SSO portal | It can hold an SSO password that the browser remembers. |
| `Authorization` removed, whatever it holds | After sign-in on projects with `token`, and with `sso` when there is no SSO portal | Aegis reads it itself. Elsewhere apps can use their own bearer tokens. On public paths of projects with `token`, only a token that Aegis made is removed (`aeg_...` as Bearer, or in Basic): a custom one can't be told from the app's own, so programs should send it as `Aegis-Token`. |
| `aegis_session` and `__Host-aegis_session` cookies removed | Every request | The SSO session is valid on every `*.<domain>` project, so no app may see it. The app's own cookies pass through. |

`aegis project env <project>` prints the two lines an app needs: `AUTH_MODE` (`headers`, or `public` for public projects; read only by Ashy apps) and `PROXY_SECRET`.

### 4.4 Request Evaluation (`/internal/verify`)

On every protected request, Caddy calls `forward_auth 127.0.0.1:18081` (`uri /internal/verify`):

1. Verify `X-Aegis-Internal-Secret` in constant time (fail closed `403` if missing/wrong).
2. Look up the project by `X-Forwarded-Host` (strict lowercase FQDN match, stripping port).
3. Attempt authentication across the project's **enabled methods** (in order `mtls` → `sso` cookie → `token` → `sso` Basic Auth fallback). One way in is enough: when a method finds a user without access, the next one is still tried. Each user is judged by their own groups alone:
   - **`mtls`:** Read `X-Aegis-Client-Fingerprint` (set by Caddy from `{http.request.tls.client.fingerprint}`). Look up active, non-expired `user_mtls` row (in-memory cache invalidated immediately on any user/group/cert mutation).
   - **`sso` (portal enabled):** Read the `aegis_session` cookie, or on another domain than the portal's `__Host-aegis_session` (6.4); at most five of them. Hash with SHA-256, look up active non-expired `sso_sessions` row, verify user has active `user_sso`.
   - **`token`:** Read `Aegis-Token`, `Authorization: Bearer <t>`, or `Authorization: Basic` (checking password or username as token). Hash with SHA-256, look up active non-expired `user_tokens` row.
   - **`sso` (portal disabled — HTTP Basic Auth fallback):** Read `Authorization: Basic <user:pass>`. Verify against the `user_sso` Argon2id hash (limits below). Sets `X-Auth-Method: basic`.
   - **Changes from other sites:** a browser sends a certificate and anything it remembered from its password prompt with every request, whoever caused it. So `mtls` and `Authorization: Basic` do not count, and are refused with `403`, when another site made the browser send something that can change data: any method but `GET` and `HEAD`, or a WebSocket, with `Sec-Fetch-Site: cross-site` or, without that header, an `Origin` outside `<domain>`.
4. If **no enabled method** authenticated a valid enabled user:
   - If `sso` is enabled AND the SSO portal is enabled AND request is a browser navigation (`Accept` contains `text/html` AND path does not start with `/api/`):
     - Return **`302 Found`** with `Location: https://<sso_host>/login?next=<encoded full URL>` and `Cache-Control: no-store`.
   - Otherwise:
     - Return **`401 Unauthorized`** JSON (`{"detail":"Authentication required."}`), `Cache-Control: no-store`, `WWW-Authenticate: Basic realm="Aegis", charset="UTF-8"` (if `sso` is enabled without a portal), and `WWW-Authenticate: Bearer realm="Aegis"` (if `token` is enabled).
5. If authenticated as `user`:
   - Check `user.enabled == true`.
   - Find the first path rule that fits and take its groups in place of the project's. Check group policy: fail closed if `project.groups` or `user.groups` is empty; otherwise pass iff `user.groups` shares at least one group with `project.groups`.
   - If group check fails for everyone found → return **`403 Forbidden`** JSON (`{"detail":"Insufficient permissions."}`), about the first one. A page load by someone found by their SSO portal session goes to `https://<sso_host>/denied?next=<encoded full URL>` instead (`302`); for a site on another domain, `next` is the handoff address (6.4).
6. On success → return **`200 OK`** with `Cache-Control: no-store` and identity headers:
   - `X-Forwarded-User: <username>`
   - `X-Forwarded-Groups: <comma-separated sorted groups>`
   - `X-Auth-Method: mtls | sso | basic | token`

   Caddy copies them onto the request it proxies to the app (`copy_headers`).

**Refused page loads.** A page load in a browser (`Accept` contains `text/html`, `Sec-Fetch-Mode` is `navigate` or missing, not under `/api/`) gets a small HTML page in place of the JSON: what happened and what to do, without scripts or outside files. Status, `WWW-Authenticate` and `Retry-After` stay the same. Caddy shows such a page too when the app or the daemon is down; an app's own error answers pass through.

**Password checks**, the same for the password prompt and the SSO portal's login:
- Failures count per name and address together (8 in 5 minutes), per address (15), and per name from all addresses (50; not for an address that name signed in from in the last 7 days). Then `429` + `Retry-After`. An IPv6 `/64` counts as one address.
- A proven password is remembered in memory (keyed HMAC, never the password) for its name and address until 8 hours without use, and is answered before the limits. Only the match with the stored hash is remembered; the user is read fresh every time, so disabling, a new password and changed groups count at once, and other admin changes sign nobody out.
- That shortcut ends for a name and address after 100 different wrong passwords in 5 minutes on top of a reached limit. Otherwise someone behind the same address could guess without limit.
- Requests with the same name, password and address share one Argon2id run; at most 4 run at once, then `503`.
- A name that matches no user is logged as `unknown`: people type passwords into the name field.

---

## 5. Optional SSO Portal (`auth.<domain>`)

The SSO portal is fully optional: without it, `--auth sso` projects automatically use HTTP Basic Auth fallback. Set up the portal with `sudo aegis init sso` (or **Settings → SSO portal** in the panel), and remove it at any time with `aegis sso remove` (existing sessions are revoked and SSO projects fall back to HTTP Basic Auth). Any custom web app implementing [docs/SSO_PORTAL_CONTRACT.md](SSO_PORTAL_CONTRACT.md) can serve as the portal.

A portal that was just set up is **waiting**: its site is in Caddy and its `.env` is handed out, but SSO projects keep the password prompt, so nobody is locked out before it runs. Every 3 seconds the daemon asks `http://127.0.0.1:<port>/healthz`. Once that answers 200 with `X-Aegis-Portal: <hex SHA-256 of "aegis-portal:" + PROXY_SECRET>`, which only the portal with the right `.env` can send, all SSO projects switch to it and the portal is **active** (audit: `sso.active`, actor `Aegis`). An active portal stays active, also when it fails or moves to another host or port; only removing it brings the password prompt back. `PUT /sso` with `"activate": true` does not wait. `GET /sso` and `GET /status` tell the `state` (`off`, `waiting`, `active`) and the `reason` for waiting; with an `active` portal `reason` says that nothing has answered there three times in a row.

Two parts:

- **The login API, in the daemon:** `POST /_auth/login`, `POST /_auth/logout`, sessions in `sso_sessions`, the `.<domain>` cookie. Caddy routes `auth.<domain>/_auth/login|logout` (and `/_auth/logout` on every `sso` project) here.
- **The login page, `aegis-sso` (`portal/` in this repo):** a slim Ashy Next.js app containing only the login screen, a signed-in card and the theme. It runs as its own service (`/opt/aegis-sso`, Docker) and has no daemon credentials. Caddy puts `forward_auth /internal/session` in front of it: that check never blocks, and adds `X-Forwarded-User`, `X-Forwarded-Groups` and `X-Auth-Method: sso` when the visitor has a valid session. The app runs in Ashy's `AUTH_MODE=proxy` with `AUTH_SCOPE=.<domain>`.

Pages:
- `GET /login?next=<url>&expired=1`:
  - Validates `next` against `AUTH_SCOPE` (`https://<sub>.<domain>/...` only; no open redirects, no loop back to the portal).
  - Already signed in: redirects to `next` (or `/`).
  - Otherwise: Ashy's `<LoginScreen>` (show/hide password, "Continuing to `<host>`", the `expired` notice), posting to `/_auth/login`.
- `GET /`: "Signed in as `<username>`" with **Sign out**, for this browser (the destination for apps without their own sign-out). Anonymous visitors go to `/login`.
- `GET /denied?next=<url>[&page=1]` (`page=1`: only this page is closed, other parts of the site open): for someone signed in without access to the site in `next`: who is signed in, which site refused, and **Sign in as someone else**. Anonymous visitors go to `/login`.

Login API:
- `POST /_auth/login`:
  - Requires `Content-Type: application/json` and `Sec-Fetch-Site: same-origin` (with strict `Origin` fallback).
  - Limits from 4.4 (`429 Too Many Requests` + `Retry-After` + JSON `{"detail":"..."}`).
  - Constant-time Argon2id check (dummy hash on unknown username to prevent timing enumeration).
  - Creates a fresh 256-bit session in `sso_sessions`, returns `200 OK` with `Cache-Control: no-store` and:
    `Set-Cookie: aegis_session=<token>; Domain=.<domain>; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=<ttl>`
  - Never returns `302` (satisfies Ashy `redirect: "manual"` contract).
- `POST /_auth/logout` (also routed from every `sso` project on `*.<domain>/_auth/logout`):
  - Requires `Sec-Fetch-Site: same-origin` (with strict `Origin` fallback).
  - Revokes the session row in `sso_sessions`, returns `204 No Content` with `Cache-Control: no-store` and `Set-Cookie: aegis_session=; Domain=.<domain>; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0` (on another domain, the cookie of that one host, 6.4).

---

## 6. Stock Caddy Integration

### 6.1 Host `/etc/caddy/Caddyfile`

```caddyfile
{
    admin unix//run/caddy/admin.sock|0660
    # Caddy's error log includes request headers: keep API tokens out of it.
    log {
        format filter {
            request>headers>Aegis-Token delete
            wrap json
        }
    }
}

import /etc/caddy/aegis/*.caddy
```

Aegis manages two files inside `/etc/caddy/aegis/` (`0640 aegis:caddy`):
- `00-sso.caddy` — generated when SSO is enabled (`auth.<domain>`).
- `10-projects.caddy` — all managed projects, including the optional panel (`aegis.<domain>`).

### 6.2 Rendered Snippets

#### SSO Portal (`00-sso.caddy`)

The login API goes to the daemon; everything else to the `aegis-sso` app behind the never-blocking session check. The management API and `/internal/verify` are not reachable through it.

```caddyfile
auth.example.com {
    import aegis_portal_errors
    header ?Strict-Transport-Security max-age=31536000
    request_header -X-Forwarded-User
    request_header -X-Forwarded-Groups
    request_header -X-Auth-Method
    request_header -X-Proxy-Secret
    request_header -X-Aegis-*
    @odd_connection header_regexp Connection `(?i)x-`
    request_header @odd_connection Connection close

    @auth_api path /_auth/login /_auth/logout /_auth/handoff
    handle @auth_api {
        reverse_proxy 127.0.0.1:18081 {
            header_up X-Aegis-Internal-Secret <internal-secret>
        }
    }

    handle {
        forward_auth 127.0.0.1:18081 {
            uri /internal/session
            header_up X-Aegis-Internal-Secret <internal-secret>
            copy_headers X-Forwarded-User X-Forwarded-Groups X-Auth-Method
        }
        reverse_proxy 127.0.0.1:3200 {
            header_up X-Proxy-Secret <portal-secret>
        }
    }
}
```

#### Protected Project (e.g., `--auth mtls,sso,token --groups ops --public-path /webhook/*`)

As `aegis project show` prints it (secrets redacted):

```caddyfile
# Project: Grafana
grafana.example.com {
    import aegis_errors
    header ?Strict-Transport-Security max-age=31536000
    tls {
        client_auth {
            mode verify_if_given
            trust_pool file /var/lib/aegis/ca.pem
        }
    }

    request_header -X-Forwarded-User
    request_header -X-Forwarded-Groups
    request_header -X-Auth-Method
    request_header -X-Proxy-Secret
    request_header -X-Aegis-*
    @odd_connection header_regexp Connection `(?i)x-`
    request_header @odd_connection Connection close

    @auth_api path /_auth/logout /_auth/callback
    handle @auth_api {
        reverse_proxy 127.0.0.1:18081 {
            header_up X-Aegis-Internal-Secret <internal-secret>
        }
    }

    @basic_auth header_regexp Authorization `(?i)^\s*basic`
    @public_paths {
        path /webhook/*
        not vars_regexp {http.request.uri} `<paths that need sign-in, see 4.3>`
    }
    handle @public_paths {
        request_header @basic_auth -Authorization
        request_header -X-Original-URL
        request_header -X-Rewrite-URL
        reverse_proxy 127.0.0.1:3000 {
            header_up -Aegis-Token
            header_up X-Proxy-Secret <project-proxy-secret>
        }
    }

    handle {
        forward_auth 127.0.0.1:18081 {
            uri /internal/verify
            header_up X-Aegis-Internal-Secret <internal-secret>
            header_up X-Aegis-Client-Fingerprint {http.request.tls.client.fingerprint}
            copy_headers X-Forwarded-User X-Forwarded-Groups X-Auth-Method
        }
        reverse_proxy 127.0.0.1:3000 {
            header_up -Aegis-Token
            header_up -Authorization
            header_up X-Proxy-Secret <project-proxy-secret>
        }
    }
}
```

- When a project has **`mtls` ONLY** and **no `--public-path`** (including the default `aegis.<domain>` panel): `tls { client_auth { mode require_and_verify; trust_pool file /var/lib/aegis/ca.pem } }` (fails bad/missing certs at TLS handshake, then `forward_auth` checks revocation + user enabled + groups).
- When a project has **`mtls` + (`sso`, `token`, or `--public-path`)**: `mode verify_if_given`.
- When a project has **no `mtls`** (`sso` and/or `token` only): no `client_auth` block.
- When a project has **`sso`** and the SSO portal is enabled: `/_auth/logout` and `/_auth/callback` (6.4) are proxied to the daemon. When the SSO portal is disabled, `/_auth/logout` is omitted and the app-facing `reverse_proxy` removes `Authorization` so HTTP Basic Auth passwords never reach the app.
- When a project has **`sso`** but no `token` and the SSO portal is enabled: `request_header @basic_auth -Authorization` runs before `forward_auth`, for passwords the browser remembers from before the SSO portal.
- When a project has **`token`**: the app-facing `reverse_proxy` removes `Authorization`.
- Every project: `Aegis-Token` is removed. Public paths also lose `X-Original-URL` and `X-Rewrite-URL`, which some frameworks route by.
- Every site sends HSTS for one year, without `includeSubDomains`, unless the app sends its own value.
- `(aegis_errors)` and `(aegis_portal_errors)`, at the top of each file, hold the `handle_errors` page of 4.4.
- When a project is **`public`**: the same `request_header` strips, then `reverse_proxy` with `header_up X-Proxy-Secret`.
- When Caddy access logs are enabled (default): each rendered site also includes a rolling JSON `log` block writing to `/var/log/aegis/caddy/access.log` sized and retained according to the active log policy. `Aegis-Token` is filtered out of it (Caddy redacts `Authorization` and `Cookie` itself); the root Caddyfile's `log` option does the same for Caddy's error log.
- Every app-facing `reverse_proxy` (projects, public paths and the portal) removes the session cookies with two `header_up Cookie` replacements, omitted from the examples above.

### 6.3 Sync With Caddy

The database is the truth, and Caddy follows it. Every project / SSO / CA / log policy change:
1. Makes sure there is room on the disk; a full one refuses the change (`507`) before anything is touched.
2. Tries the change in a transaction that is undone again, and from it writes the new files (`00-sso.caddy`, `10-projects.caddy`, `ca.pem`) next to the present ones.
3. Renames them into place, reads `/etc/caddy/Caddyfile` and `POST`s it to `http://unix/load` over `/run/caddy/admin.sock` (`Content-Type: text/caddyfile`). A changed `ca.pem` needs a forced load (`Cache-Control: must-revalidate`): Caddy does not notice it otherwise.
4. Commits the change, together with its audit entry, once Caddy has it. If Caddy refuses, the former files are put back, nothing was committed, and the answer is Caddy's exact message (`502`). If the commit fails, Caddy gets the former files back.
5. If Caddy **cannot be reached**, or does not answer within 10 seconds, the change is saved and the new files stay: an older file could let in more people. The answer carries `X-Aegis-Caddy: waiting`. Only a change that brings a **new site** (a new or enabled project, another domain, a new panel or portal host) is refused then (`503`, `code: "caddy_down"`, `sites`): if the server's own Caddyfile has the same name, Caddy would not start any more, and every site would be down.
6. Runs to completion once started, even if the CLI or browser disconnects.

At every start, and for as long as Caddy is behind, the daemon writes the files from the database and forces Caddy to load them, with pauses growing from one second to one minute. Files that Caddy refuses then stay in place too. `GET /status` tells it as `caddy_sync`: `{"state":"in_step"}` or `{"state":"waiting","reason":"...","since":"..."}`. If Caddy does not run, the daemon has the `caddy` program read the files (`caddy adapt`), so that the reason names a fault in them, such as a site that is there twice, and what to do about it.

A change that has to wait more than 16 seconds for others before it is refused (`503`) with nothing saved: clients give up after 30 seconds, and by then they must know.

**Open connections:** Caddy asks for access only when a connection is opened. When somebody loses a way into a project (user disabled, deleted or signed out, credential revoked or replaced, group or method taken away), the daemon forces a reload, which closes the WebSockets of all managed sites; ordinary requests run to their end, and browsers with access connect again. Without such a loss, and when the change itself has made Caddy reload, there is no extra one. Several such changes in a row share one reload. A user's own sign-out does not do this. The same reload follows, within 15 minutes, when a certificate or token that opens something runs out. The end of an SSO session closes nothing by itself.

External sites written manually in `/etc/caddy/Caddyfile` are discovered read-only via `GET http://unix/config/apps/http/servers` and surfaced in both CLI and Panel.

### 6.4 Domains

- **Domains** (`domains`): the primary one (`settings.domain`) plus any others. None may contain another, because the session cookie of the outer one would reach the inner one.
- **Domains of a project** (`project_hosts`): 0..50 names, in no order. Without any, the project is left out of the Caddyfile. `projects.domain` is only there for older versions (a name that can not exist for a project on another server, which an older version would publish on this one; what an older version changed there is taken over at the next start); the API field `domain` (the first by the alphabet, or `""`) is for clients that know only one. They share one Caddy site block (`a.example.com, a.example.org {`). A name belongs to one project. Every name has to be under a domain of this server; a name that a project had before that rule may stay, except with SSO. Projects go by name or ID; any of their domains finds them too.
- **DNS** (`internal/dns`): `manual` domains are only looked up. For `cloudflare` ones Aegis keeps an A and an AAAA record per name in use, for the addresses of this server that are in use (below), marked in its comment with this server's `instance_id`; other records are never changed. A new name goes to Caddy only when all name servers of the domain know its record (after a minute at the latest), because a failed first try for a certificate costs another minute; Caddy checks the files with that name (`/adapt`) before the change is saved. Until then its state is `new`, and the project lists it in `new_domains`. It runs after every change and every 5 minutes, so a new public address of the server is followed too. The API token is stored in the database and never sent out again. Every round also asks Cloudflare what the token can do (`cloudflare` in the API: `ok`, `readonly`, `refused`, `pending` while the domain does not use Cloudflare's name servers, `unknown` without an answer; its zone and expiry). While it can't read, the names are looked up like those of `manual` domains. A token that can't edit is not accepted. `GET /domains/{d}` adds every DNS record of the domain, read from Cloudflare at that moment; Aegis shows them all and changes only its own. Without a `cloudflare` domain Aegis asks nobody in the background; `aegis domains` asks 1.1.1.1 for the server's own address.
- **Records by hand at Cloudflare** (`auto_dns: false`): Aegis writes and removes no address record there, and only looks where the names lead, like for a `manual` domain. What it made before stays, and stays marked: when `auto_dns` is turned on again, it takes those records up, corrects those of names in use and deletes the rest. No name is held back from Caddy, since nobody can say when its record comes. The proofs for certificates (below) are still written: `certificates: cloudflare` asks for them.
- **Addresses of this server** (`GET`/`PUT /addresses`, `settings.addresses`): for IPv4 and IPv6 each, `auto` (the one that 1.1.1.1 sees), `set` (typed) or `off`; one has to stay in use. A family that is not found any more keeps its last address for 20 minutes, and nothing is deleted while neither is found; then, or at once with `off`, Aegis removes its own records of that type. An address leads here (`here`) if a network interface has it, or if whoever answers at port 443 shows the same certificate for one of our sites as the local Caddy. A different certificate is `other`. No answer is `unconfirmed` and never called wrong: many networks do not let a machine reach itself from outside. The check decides nothing, it is only shown.
- **Certificates** (`internal/certs`, `certificates`): with `port80` Caddy gets them itself. With `cloudflare` the daemon asks Let's Encrypt (`golang.org/x/crypto/acme`), because stock Caddy has no plugin for DNS: one certificate for the domain, `*.<domain>` and every name in use that the wildcard does not cover (100 names at most). It proves the domain with TXT records at `_acme-challenge.<domain>`, waits until every name server of the domain has them, and deletes them whatever comes of it; what a killed daemon left is deleted at its next start. Choosing this accepts Let's Encrypt's terms, as Caddy does for its own certificates.
  - *Files:* `/var/lib/aegis/certs/<domain>-<hash>.crt` and `.key`, named in the site blocks as `tls <cert> <key>`, together with `client_auth`. Names of one project with different certificates get a block each. A renewal is a new file name, so Caddy's config changes and an ordinary load is enough; the former files go once Caddy has the new ones.
  - *Who can read the keys:* Caddy runs as another user, so its group has to: the files are `0640 aegis:caddy` in a directory `0710 aegis:caddy`, the group of `/var/lib/aegis`. Caddy opens the names from its config, but can neither change nor list them; nobody outside the group gets in. The account key and the notes about tries are in `/var/lib/aegis/acme` (`0700 aegis:aegis`), out of Caddy's reach.
  - *A site never waits for it:* until the first certificate is there, after one has run out, and when Caddy cannot read one, the sites have no `tls` files and Caddy gets certificates itself, through port 80. A certificate that Caddy refuses is taken back, kept, and tried again later without asking for another.
  - *When:* it is renewed when a third of its time is left. After a failure Aegis waits 15 minutes, then twice as long each time, up to 12 hours, or as long as Let's Encrypt says. It asks at most 4 times an hour for a domain and 4 times a week for the same names (Let's Encrypt allows 5). A try is noted on disk (`acme/tries.json`) before it begins, so a restart does not ask again. A new token, or turning the setting on, allows a try at once within those limits.
  - The newest certificate of a domain stays on disk until it runs out, also after a change back to `port80`, and goes with the domain. Certificates are not in backups: a restored server asks for new ones, and Caddy serves the sites meanwhile. On the same server the files are still there.
- **SSO on other domains** (`internal/sso/handoff.go`): `/internal/verify` sends the visitor to `/_auth/handoff` at the portal with a random state, which it also leaves in a cookie. A signed-in visitor comes back to `/_auth/callback` with a code that works once, for a minute, for that host and state, and gets a session cookie for that one host. The session is bound to the host (`host`), because the code passes through an address of the site, where its app could catch it: it opens no other site. Its cookie is `__Host-aegis_session`, and the mark is `__Host-aegis_handoff`: browsers take such a cookie only from the site itself, so a neighbouring site can't plant one. (On the portal's domain all sites share the cookie, so there a neighbour could sign a visitor in as somebody else, but never read a session.) Its row has the portal's as `parent_id`: signing out anywhere deletes the family. Sites on the primary domain get no codes. A callback that fails, as with two tabs opened at once, begins again once.

### 6.5 Other servers

```
visitor -> Caddy + forward_auth -> /run/aegis-tunnel/project-<id>.sock -> aegis-tunnel ==AmneziaWG/UDP==> aegis-agent -> 127.0.0.1:3000
            (main server)                                                 (main server)                    (other server)
```

- **`aegis-tunnel.service`** (`aegis tunnel run`, `internal/tunnel/hub.go`): the only part besides Caddy with a port open to the internet, so it runs as its own user without access to the database or the CA key. It keeps nothing on disk: the daemon sends it the whole config over `control.sock` (peer UID checked: root, `aegis`, itself), looks every 2 seconds, and sends it again when it differs. It goes on working while the daemon restarts.
- **`aegis-agent.service`** (`aegis agent run`, `internal/tunnel/agent.go`): on the other server, unprivileged. It dials out and accepts three requests from the main server: `ping`, `open <host:port>`, and `ssh <visitor> <host:port>`, the same for SSH. Its own allow list decides about the last two (default: loopback).
- **SSH** (`internal/tunnel/ssh.go`): `ssh -J hub.<domain>:2222 <user>@<server>.hub.<domain>` -> aegis-tunnel (jump host, TCP) ==AmneziaWG==> aegis-agent -> `servers.ssh` (default `127.0.0.1:22`). SSH tells only a jump host which server it wants, which is why one port is enough. It accepts everyone without a sign-in and opens nothing but port 22 of the servers by name (`direct-tcpip`); a shell, other addresses and listening are refused, and a missing server answers like one that is off. Sessions are encrypted up to the server's own SSH server. Limits: 256 visitors, 64 per address (a /64 in IPv6), 64 new ones at once and then one a second. Its host key is in the setting `tunnel`, and stays when SSH is turned off and on. A port that is taken is reported and tried again; projects go on. The agent connects from an address in `127.0.0.0/8` derived from the visitor's, so lockouts in the SSH server hit one visitor only. Visits are in the log as `ssh.open`, `ssh.close` and `ssh.fail` with the real address.
- **Wire:** AmneziaWG inside both programs, with a user-space TCP stack: no kernel module, network interface, route or root. Every main server has its own random disguise parameters.
- **Joining:** the token holds a one-time key, the main server's public key and the address. Over the tunnel the agent sends the public key it has made itself; the daemon stores that and drops the one-time key. Tokens last an hour.
- **Trust:** a compromised main server can open what the agents allow. A compromised other server can answer for its own projects only: it has no way to the main server but answering.

---

## 7. Storage, CA Rotation & Encrypted Backups

### 7.1 SQLite Schema (`/var/lib/aegis/aegis.db`, WAL mode, `0600 aegis:aegis`)

| Table | Columns |
|---|---|
| `settings` | `key` (PK), `value` (`domain`, `sso_enabled`, `sso_portal_waiting`, `sso_host`, `sso_session_ttl_sec`, `sso_portal_port`, `sso_portal_secret`, `internal_secret`, `backend_token`, `panel_group`, `panel_project_id`, `audit_ttl_days`, `audit_max_mb`, `log_ttl_days`, `log_max_size_mb`, `log_max_total_mb`, `caddy_access_logs`, `instance_id`, `public_ipv4`, `public_ipv6`, `addresses`, `everyone_made`) |
| `ca_keys` | `id`, `role` (`active` \| `retiring`), `cert_pem`, `key_path`, `fingerprint`, `serial`, `not_before`, `not_after`, `created_at` |
| `groups` | `name` (PK), `description`, `created_at`, `default_users`, `default_projects` |
| `users` | `id`, `username` (UNIQUE, `!= 'root'`), `enabled`, `note`, `version`, `created_at`, `updated_at` |
| `user_groups` | `user_id` (FK cascade), `group_name` (FK `groups`, composite PK) |
| `user_mtls` | `user_id` (PK, FK cascade — enforces 0..1), `ca_id` (FK `ca_keys`), `serial`, `fingerprint` (UNIQUE), `cert_pem`, `not_before`, `not_after`, `issued_at`, `last_used_at` |
| `user_tokens` | `user_id` (PK, FK cascade — enforces 0..1), `prefix`, `token_hash` (UNIQUE), `expires_at`, `issued_at`, `last_used_at` |
| `user_sso` | `user_id` (PK, FK cascade — enforces 0..1), `password_hash` (Argon2id), `updated_at`, `last_auth_at` |
| `sso_sessions` | `id`, `user_id` (FK cascade), `token_hash` (UNIQUE), `user_agent`, `ip`, `created_at`, `expires_at`, `last_seen_at`, `parent_id` and `host` (sessions on other domains, 6.4) |
| `projects` | `id`, `name`, `domain` (UNIQUE), `upstream`, `enabled`, `auth_mode` (`public`\|`protected`), `mtls_enabled`, `sso_enabled`, `token_enabled`, `groups_match` (`any`; `all` only in old projects), `rest_access` (`groups`\|`anyone`), `proxy_secret`, `note`, `version`, `server_id` (FK `servers`), `created_at`, `updated_at` |
| `domains` | `name` (PK), `dns` (`manual`\|`cloudflare`), `auto_dns`, `certificates` (`port80`\|`cloudflare`), `token` (Cloudflare API token), `zone_id`, `created_at` |
| `project_hosts` | `host` (PK), `project_id` (FK cascade) |
| `servers` | `id`, `name` (UNIQUE), `public_key`, `join_key` (one-time token), `join_expires`, `ssh` (where its SSH server is; empty: not reachable), `created_at` |
| `project_groups` | `project_id` (FK cascade), `group_name` (FK `groups`, composite PK) |
| `project_public_paths` | `project_id` (FK cascade), `pattern` (composite PK). For older versions of Aegis: the rules for anyone that stand above every rule for groups. What such a version changes here is taken over at the next start. |
| `project_rules` | `project_id` (FK cascade), `position` (composite PK), `pattern`, `access` (`groups` or `anyone`) |
| `project_rule_groups` | `project_id`, `position` (FK cascade), `group_name` (composite PK) |
| `audit_log` | `id`, `timestamp`, `actor` (`root` or `<username>`), `action`, `target_type`, `target_id`, `details_json` |

`version` goes up with every edit. `PUT` on a user or project changes only the fields it names. A client may send back the `version` it has seen: if that is no longer the present one, nothing is saved and the answer is `409` with `code: "changed"` and the present `user` or `project`.

`details_json` of an edit names every changed field with its old and new value: `{"upstream":{"from":"127.0.0.1:3000","to":"127.0.0.1:3001"}}`. Secrets are never in it.

### 7.2 CA Rotation (`aegis ca rotate`)
- **Planned rotation (default, dual-CA grace window):**
  1. `aegis ca rotate` generates a new Root CA (`role = active`), demotes the previous CA to `role = retiring`, writes **both** certs into `/var/lib/aegis/ca.pem`, and reloads Caddy. Existing client certs remain valid while operators rotate/reissue them.
  2. `aegis ca rotate --finish` removes the `retiring` CA from `ca.pem`, deletes its key, revokes any remaining certs signed by it, and reloads Caddy.
  3. A second rotation before that would drop the first CA and every certificate it signed. It is refused with `409` (`code: "rotation_open"`, `would_stop`: the users concerned) unless `"force": true` is sent. `aegis ca rotate --force` names those users and asks.
- **Emergency rotation (compromise):**
  - `aegis ca rotate --immediate` replaces `ca.pem` with only the new CA, deletes the old CA key, revokes **all** `user_mtls` certs and **all** `sso_sessions`, and reloads Caddy immediately, and once more after the change is saved. If Caddy refuses its config, nothing is changed (6.3): repair that first.
- A key that could not be deleted is logged (`ca.key.left`) and deleted at the next start.

### 7.3 Encrypted Backups (`aegis backup` / `aegis restore`)
- `aegis backup -o aegis-backup.enc` takes a consistent SQLite snapshot + `ca*.key` + `ca.pem` (not the certificates of sites, 6.4), prompts for a passphrase (or `--passphrase-file`), and writes an AEAD-encrypted archive (Argon2id `m=64 MiB, t=3, p=1` + XChaCha20-Poly1305).
- `aegis restore aegis-backup.enc` runs offline (stop `aegis.service` first). It decrypts the backup, brings its database up to date and checks it and its CA keys before it touches `/var/lib/aegis/`. If anything fails, or the restore is killed halfway, the former data is there again (after a kill, at the next start or restore). Nobody stays signed in: a session may have been ended since the backup was made. Certificates, tokens and passwords are those of the backup: what was revoked since then works again, and the CLI says so. The CLI refuses while the daemon runs, says what will be replaced and asks (`-y` for scripts), keeps the present data in `/var/lib/aegis-before-restore-<date>` with the same permissions, and at the end enables and starts `aegis.service`, which gives Caddy the restored state by itself.

---

## 8. 100% CLI ↔ Panel Feature Parity Matrix

**Full-screen app.** In a terminal, `sudo aegis` opens `aegis-ui` (`tui/`, Rust with ratcn): a separate program over the same socket and API, which runs `aegis modules ...` for modules. `aegis menu`, `TERM=dumb` or `AEGIS_ACCESSIBLE=1` give the plain menus.

**Interactive mode.** In a terminal, `aegis menu`, `aegis users`, `aegis projects` and `aegis groups` open menus, and most commands missing a name or a value ask for it. Each menu action runs the ordinary command and prints it first, so menus add no features of their own. Without a terminal, or with `--json`, nothing asks for a missing name or value: commands print help or fail naming the flag to pass. (In a terminal, `--json` still asks for a password and before something is deleted, unless `--yes` is given.) Projects can be given by domain, name, or first label (`grafana` for `grafana.example.com`) when only one matches.

Every command below hits the exact same `aegis` HTTP API (`/api/v1/*`) — via `/run/aegis/aegis.sock` (`actor = root`) for CLI, and via `aegis-frontend` (`actor = <panel user>`) for the web panel. All CLI commands support `--json`, except those that run until stopped or draw a screen (`serve`, `tunnel run`, `agent`, `menu`).

| Domain | CLI (`sudo aegis ...`) | REST API (`/api/v1/...`) | Panel Screen (`aegis-frontend`) |
|---|---|---|---|
| **Status & CA** | `status`, `ca info`, `ca export`, `ca rotate [--immediate \| --finish \| --force]` | `GET /status`, `GET /ca`, `GET /ca/cert`, `POST /ca/rotate` | **Overview** (health, KPIs, CA card + Rotate dialog) |
| **Setup** | `init [--domain ...]` | *(offline: database + CA on disk)* | — |
| **SSO Portal** | `init sso [--subdomain ...] [--port ...] [--ttl ...] [--no-wait]`, `sso status`, `sso env`, `sso remove` | `GET /sso` *(with `?reveal_secret=1` also the portal's .env lines)*, `PUT /sso` *(answers with them too; what is left out stays as it is)*, `DELETE /sso` | **Settings → SSO portal** |
| **Projects** | `projects list` *(incl. external)*, `projects show <name>`, `projects add`, `projects edit`, `projects enable\|disable`, `projects paths <p\> [set\|move\|remove ...]`, `projects remove`, `projects env <name>` *(app .env lines: AUTH_MODE, PROXY_SECRET)* | `GET /projects`, `POST /projects`, `GET/PUT/DELETE /projects/{id}` | **Projects** (table incl. external Caddyfile sites, create/edit form + live Caddyfile preview + Ashy env copy) |
| **Groups** | `groups list`, `groups <name>`, `groups new <name> [-d ...]`, `groups edit <name> [-d ...] [--default-users] [--default-projects]`, `groups delete <name> [--force]` | `GET/POST /groups`, `GET/PUT/DELETE /groups/{name}` | **Groups** (searchable table with bulk selection, create/edit/delete dialogs) |
| **Users** | `users list`, `users <u\>` *(= `users show <u\>`)*, `users new [<u\>] [--groups ...]` *(asks when not given)*, `users edit <u\> [--groups ...]`, `users enable\|disable <u\>`, `users remove <u\>`; shortcut `users <u\> --auth sso\|token\|mtls` for the three rows below | `GET/POST /users`, `GET/PUT/DELETE /users/{username}` | **Users** (table with auth-method badges & group chips; User detail screen) |
| **User mTLS (0..1)** | `users mtls issue <u\> [-o ...] [--days ...]`, `users mtls rotate <u\>`, `users mtls revoke <u\>` | `POST /users/{u}/mtls`, `POST /users/{u}/mtls/rotate`, `DELETE /users/{u}/mtls` | **User Detail → mTLS Card** (Issue / Rotate + one-time `.p12`/PEM download / Revoke) |
| **User Token (0..1)** | `users token issue <u\> [--custom-file ... \| --custom -] [--expires-days ...]`, `users token rotate <u\>`, `users token revoke <u\>` | `POST /users/{u}/token`, `POST /users/{u}/token/rotate`, `DELETE /users/{u}/token` | **User Detail → Token Card** (Issue / Rotate + one-time copy / Revoke) |
| **User SSO (0..1)** | `users sso set-password <u\>`, `users sso disable <u\>`, `users sessions <u\>`, `users logout <u\>` | `PUT/DELETE /users/{u}/sso`, `GET/DELETE /users/{u}/sessions` | **User Detail → SSO Card** (Set/Rotate password, active sessions list, Sign out / Disable) |
| **Audit & Logs** | `audit [--actor ...] [--limit ...] [--before ...]`, `logs policy`, `logs policy set ...`, `logs prune`, `logs tail [--limit ...]` | `GET /audit` *(500 entries at most; `before=<id>` goes on with older ones; `target_type` and `target_id` pick one target)*, `GET/PUT /logs/policy`, `POST /logs/prune`, `GET /logs/events` | **Logs & Audit** (Audit + Daemon events tabs) & **Settings → Log retention** |
| **Backup** | `backup -o <file>`, `restore <file> [-y]` *(offline)* | `POST /backup` *(encrypted download)* | **Settings → Backup** *(encrypted download)* |
| **Web panel** | `init webpanel [--subdomain ...] [--port ...] [--group ...]`, `webpanel status`, `webpanel remove` | `POST /frontend`, `DELETE /frontend` *(root CLI Unix socket only)* | *(Bootstrapped via CLI; once created, editable like any other project in **Projects** with self-lockout warnings)* |
| **Modules** | `modules list`, `modules install panel\|sso\|tunnel`, `modules update [<module>]`, `modules remove <module>` | *(none: the CLI drives Docker as root; the daemon never does)* | *(CLI and full-screen app only)* |
| **Domains** | `domains [list]`, `domains show <d>`, `domains add <d> [--manual\|--cloudflare [--token-file ...]]`, `domains edit <d> [--auto-dns] [--certificates port80\|cloudflare]`, `domains remove <d>`, `addresses [set ipv4\|ipv6 <address>\|auto\|off]`, `projects edit <p> --domains\|--add-domain\|--remove-domain ...` | `GET /domains` *(`?check=1` looks at the DNS first, `?check=0` never waits for it; `GET /addresses` too)*, `GET\|PUT\|DELETE /domains/{d}`, `GET\|PUT /addresses`; `domains` in `POST /projects`, `PUT /projects/{id}` | **Domains** *(a project's own list is in its form under **Projects**, the server's addresses in **Settings**)* |
| **Servers** | `servers [list]`, `servers add <s>`, `servers token <s>`, `servers ssh [<s>] [on\|off\|<address>]`, `servers remove <s>`; there: `agent join\|status\|allow\|deny\|leave` | `GET\|POST /servers`, `POST /servers/{s}/token`, `PATCH\|DELETE /servers/{s}`, `GET /tunnel`; `PUT\|DELETE /tunnel` *(root CLI only)* | **Servers** *(the tunnel itself is installed on the server: root CLI only)* |

---

## 9. Target Repository Layout & Implementation Roadmap

### Target Repo Layout (v2)
```
aegis/
├── cmd/aegis/               # Single Go entrypoint: `aegis serve` (daemon) + `aegis <cmd>` (CLI)
├── internal/
│   ├── ca/                  # ECDSA P-256 Root CA, leaf cert issuance, PKCS#12, rotation
│   ├── store/               # SQLite schema, migrations, queries, in-memory verify cache
│   ├── auth/                # Argon2id, SHA-256 tokens, SSO sessions, rate limiter, /internal/verify
│   ├── sso/                 # SSO login API (/_auth/login, /_auth/logout)
│   ├── caddy/               # Stock Caddyfile renderer, Admin API Unix-socket sync/rollback, site discovery
│   ├── api/                 # Management API (/api/v1/*) + SO_PEERCRED uid==0 Unix socket listener
│   ├── backup/              # Argon2id + XChaCha20-Poly1305 encrypted backup/restore
│   ├── logging/             # Size/TTL rotating JSONL daemon & auth logger (/var/log/aegis/aegis.log)
│   ├── daemon/              # Service lifecycle (Unix + loopback servers, periodic log pruner)
│   ├── dns/                 # Where names lead, records at Cloudflare, addresses of this server
│   ├── certs/               # Certificates from Let's Encrypt, proved by DNS at Cloudflare
│   ├── tunnel/              # Tunnel to other servers: hub and agent (AmneziaWG)
│   ├── peercred/            # Who is at the other end of a Unix socket
│   └── cli/                 # Cobra thin CLI client over /run/aegis/aegis.sock
├── tui/                     # aegis-ui, the full-screen app (Rust)
├── frontend/                # Optional Ashy Next.js 16 web panel + deploy/ (aegis-frontend image)
├── portal/                  # Optional Ashy Next.js 16 SSO login app + deploy/ (aegis-sso image)
├── scripts/
│   ├── install-agent.sh     # Installs the agent on another server
│   └── install.sh           # One-line SHA-256-verified installer (aegis + stock caddy + systemd)
├── docs/                    # Updated v2 documentation
└── .github/workflows/       # CI (go test -race, panel + portal lint/typecheck/build) + Release (binaries + GHCR images)
```

### Phased Implementation Plan

| Phase | Scope | Exit Criteria |
|---|---|---|
| **Phase 1 — Core Daemon, CA & SQLite** | `internal/ca`, `internal/store`, `internal/backup`, `internal/caddy` (stock Caddy renderer + Admin API sync/rollback). | `go test -race ./...` covering CA init/issue/PKCS#12/planned & immediate rotate, 0..1 credential constraints, encrypted backup/restore, Caddyfile rendering & rollback. |
| **Phase 2 — Auth Engine & Built-in SSO** | `internal/auth` (`/internal/verify`, mTLS fingerprint cache, Argon2id SSO sessions, token + Basic-token auth, rate limiting) + `internal/sso` (`/_auth/login` & `/_auth/logout`) + `portal/` (Ashy login app). | Full end-to-end Go integration tests across all 4 modes (`public`, `mtls`, `sso`, `token`), combos (`mtls,sso`), strict fail-closed groups, `--public-path` header stripping, CSRF & rate limits. |
| **Phase 3 — Unified API & Root-Only CLI** | `internal/api` (`/api/v1/*` + `SO_PEERCRED` Unix socket) + `internal/cli` (`cmd/aegis` complete command tree: `init`, `init webpanel`, `init sso`, `users`, `projects`). | Every feature works via `sudo aegis ...` with `--json`; non-root rejected; audit log attributes CLI ops to `root`. |
| **Phase 4 — Optional Panel (`frontend/`)** | Fresh Ashy v3.1.0 Next.js app: Overview/CA, Projects (incl. app env helper & external sites), Users (3 credential cards + sessions), Audit Log, Settings (SSO + encrypted backup). | Ashy DoD: `tsc`, `eslint`, tests, `next build`, Docker multi-arch image, browser check across themes/viewports. |
| **Phase 5 — Installer, CI/Release & Live Verification** | `scripts/install.sh` (stock Caddy + `aegis` + systemd), `frontend/deploy/` + `portal/deploy/`, updated `docs/`, GitHub Actions CI + Release workflow; full live verification on a fresh Linux VM (`/vm`). | One-line install works end-to-end on clean Ubuntu/Debian VM; mTLS, SSO, Token, Public, app headers & `/_auth/logout`, `aegis ca rotate`, and optional `/opt/aegis-frontend` all verified live. |
