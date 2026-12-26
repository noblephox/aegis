# Aegis v2

**Aegis** decides who can reach the sites behind one server's Caddy. It is a single static Go binary (**`aegis`**) next to **stock Caddy v2**, with two optional add-ons that each run as their own service: a **web panel** (`aegis-frontend`) and an **SSO portal** (`aegis-sso`), both built on Ashy.

## Core Design

- **1 server = 1 scope:** each server runs its own non-root `aegis` daemon, owning a local ECDSA P-256 CA (`ca.key` `0600`), its SQLite state and the Caddy config it generates.
- **Stock Caddy v2:** Caddy handles HTTPS/ACME and client certificates (`trust_pool file /var/lib/aegis/ca.pem`) and asks `aegis` about every request (`forward_auth /internal/verify`), so revocation and group changes apply at once.
- **First-class groups:** groups are managed as their own category (`aegis groups` / **Groups** page). A fresh server starts with zero groups; users with no groups cannot access any protected project, and `aegis init webpanel` creates `sudo` (or your `--group` override) automatically.
- **One user, up to three credentials:** every user has zero or more groups and at most one **client certificate** (mtls), one **API token** and one **SSO password**.
- **CLI (`root`) and web panel:** `sudo aegis ...` needs no credentials and is audited as `root`. The web panel is a normal, editable project (created with `aegis init webpanel` using mTLS + your chosen group, editable afterwards like any other project).
- **Projects:** `public`, or any mix of `mtls`, `sso` and `token`, allowed strictly by group (`any`), with `--public-path` exceptions (unusual paths, such as those with `..` or `//`, still need sign-in). SSO passwords never reach apps. Every app gets the same headers: `X-Proxy-Secret` on every request, plus `X-Forwarded-User`, `X-Forwarded-Groups` and `X-Auth-Method` (`mtls`, `sso`, `basic`, or `token`) once a user is signed in. `--auth sso` works out of the box via HTTP Basic Auth fallback (browser login prompt); adding the optional SSO portal upgrades all SSO projects to cookie-based sign-in with same-origin `POST /_auth/logout`.
- **Logs with retention:** SQLite audit log, rotating daemon/auth JSONL logs in `/var/log/aegis/aegis.log`, and Caddy rolling JSON access logs in `/var/log/aegis/caddy/access.log` — all governed by configurable max-size and TTL policies (`aegis logs policy` / **Settings**).
- **CLI = panel:** the CLI and the web panel are thin clients over the same `/api/v1/*` API.

## Quick Start

### 1. Install and set up the server

```sh
curl -fsSL https://github.com/noblephox/aegis/releases/latest/download/install.sh | sudo bash
sudo aegis init            # asks for your base domain, e.g. example.com
```

(`... | sudo bash -s -- --domain example.com` does both in one go.)

**Caddy is already on the server?** The installer never changes it. It needs version 2.10 or newer (the packages of Debian and Ubuntu are older). If something is missing for Aegis, the installer stops and lists the lines to add to your Caddyfile and to Caddy's service. Add them, then run it again.

**Own settings for a service** that Aegis installed belong in a drop-in, for example `sudo systemctl edit caddy.service`. The unit files themselves are replaced by updates.

### 2. Groups, users and projects

`sudo aegis` opens a menu for all of this: pick a user or project, then what to change. Any command that is missing a name or a value asks for it, for example `sudo aegis projects edit`. In scripts nothing asks; pass everything as below.

```sh
sudo aegis groups new ops                # create a group (fresh server starts with none)
sudo aegis users new                     # asks for the name and groups (optional)
sudo aegis users alice --auth mtls -o .  # client certificate (alice.p12)
sudo aegis users alice --auth sso        # SSO password (works via HTTP Basic Auth, or portal in step 4)
sudo aegis users alice --auth token      # API token

# An app on 127.0.0.1:3000, for SSO users in the ops group.
# Prints the app's .env lines (AUTH_MODE, PROXY_SECRET).
sudo aegis projects add grafana --host grafana.example.com --upstream 127.0.0.1:3000 --auth sso --groups ops

# Change how people sign in. --auth replaces the list, so this turns SSO off.
sudo aegis projects edit grafana --auth mtls
```

### 3. Optional: web panel (`/opt/aegis-frontend`)

```sh
sudo mkdir -p /opt/aegis-frontend && cd /opt/aegis-frontend
sudo curl -fsSL https://github.com/noblephox/aegis/releases/latest/download/webpanel-docker-compose.yml -o docker-compose.yml
sudo curl -fsSL https://github.com/noblephox/aegis/releases/latest/download/webpanel.env.example -o .env
sudo aegis init webpanel                 # asks for subdomain, port and the group allowed in (default sudo)
sudo docker compose up -d
```

### 4. Optional: SSO portal (`/opt/aegis-sso`)

```sh
sudo mkdir -p /opt/aegis-sso && cd /opt/aegis-sso
sudo curl -fsSL https://github.com/noblephox/aegis/releases/latest/download/sso-docker-compose.yml -o docker-compose.yml
sudo curl -fsSL https://github.com/noblephox/aegis/releases/latest/download/sso.env.example -o .env
sudo aegis init sso                      # asks for subdomain (default auth) and port
sudo docker compose up -d
```

People keep the browser's password prompt until the portal answers for the first time. It then takes over by itself.

The panel and the portal are completely optional and independent: core Aegis (including `--auth sso` via HTTP Basic Auth fallback) works without either, and any custom web app implementing the backend contract can replace `aegis-sso`. `aegis webpanel status|remove` and `aegis sso status|remove` show or undo them; `aegis sso env` prints the portal's `.env` lines again.

### Behind Cloudflare or a load balancer

Caddy then sees the address of that service instead of the visitor's. Tell it whom to believe, in the global options of `/etc/caddy/Caddyfile`, or all visitors share one limit for wrong passwords:

```caddyfile
{
    servers {
        trusted_proxies static 10.0.0.0/8   # the addresses of your load balancer
        trusted_proxies_strict
    }
}
```

`trusted_proxies_strict` matters: without it a visitor can invent an address. List only addresses that really belong to that service. Aegis decides by the site name of the request itself, never by `X-Forwarded-Host`.

## Upgrade, back up, restore

### Upgrade

Make a backup first, then run the installer again. Everything you set up stays.

```sh
sudo aegis backup -o aegis-backup.enc    # asks for a passphrase
curl -fsSL https://github.com/noblephox/aegis/releases/latest/download/install.sh | sudo bash
```

If you use the web panel or the SSO portal, update them too:

```sh
cd /opt/aegis-frontend && sudo docker compose pull && sudo docker compose up -d
cd /opt/aegis-sso && sudo docker compose pull && sudo docker compose up -d
```

To go back to an older version, name it. The installer then prints how to bring the panel and the portal to the same one; a newer panel does not work with an older server.

```sh
curl -fsSL https://github.com/noblephox/aegis/releases/latest/download/install.sh | sudo bash -s -- --version v2.1.1
```

### Back up

```sh
sudo aegis backup -o aegis-backup.enc
```

The file holds the users, groups, projects, settings and the CA, encrypted with your passphrase. Without the passphrase nobody can open it, you included. Keep both away from this server. Your own sites in `/etc/caddy/Caddyfile` are not in it.

### Restore on the same server

```sh
sudo systemctl stop aegis                # protected sites are closed until it runs again
sudo aegis restore aegis-backup.enc      # says what it replaces, and asks
```

This starts Aegis again. The data from before is kept in a dated folder, `/var/lib/aegis-before-restore-...`. Everybody has to sign in again.

### Restore on a new server

1. Copy `aegis-backup.enc` to the new server.
2. Install Aegis there, without `aegis init`, and restore:

   ```sh
   curl -fsSL https://github.com/noblephox/aegis/releases/latest/download/install.sh | sudo bash
   sudo aegis restore aegis-backup.enc
   ```

3. If you use the web panel or the SSO portal, do steps 3 and 4 from above again. `aegis init webpanel` and `aegis init sso` keep the restored settings and write the new `.env`.
4. Start your apps, then point the domains to the new server.

Client certificates, passwords and API tokens go on working.

## Documentation

- [docs/V2_SPEC.md](docs/V2_SPEC.md) — Architecture, threat model, SQLite schema, generated Caddy config, the app header contract, the SSO portal, and the CLI ↔ panel parity matrix.
- [docs/SSO_PORTAL_CONTRACT.md](docs/SSO_PORTAL_CONTRACT.md) — Backend contract for building or plugging in an optional SSO portal or management web panel, plus HTTP Basic Auth fallback behavior.

## License

MIT — see [LICENSE](LICENSE).
