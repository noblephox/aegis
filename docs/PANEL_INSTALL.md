# Aegis Panel Addon — Installation Guide (`/opt/aegis-panel`)

**Aegis Panel** is an **optional** self-hosted web UI and multi-method auth addon for `caddy-aegis`. Core `aegis` CLI and `caddy-aegis` continue working 100% standalone without it.

When enabled, Aegis Panel:
- Automatically binds to `https://<AEGIS_PANEL_SUBDOMAIN>.<DOMAIN>` via Caddy, protected strictly by **mTLS (`require_and_verify`) + `AEGIS_PANEL_GROUPS`** (empty = any valid cert in the Caddy scope).
- Displays **all** sites registered in Caddy (panel-managed projects + external manual Caddyfile sites).
- Manages projects (`domain -> upstream`) with **Public (no auth)** or any combination (**OR** semantics) of:
  - **mTLS + required groups** (empty = all groups allowed)
  - **Login & Password** (plain HTTP Basic Auth, Argon2id hashed)
  - **Tokens** (`Authorization: Bearer <token>` or `Aegis-Token: <token>`, SHA-256 hashed)

---

## 1. Prerequisites

1. `caddy-aegis` (`>= v0.2.0`) installed and running on the host (see [DEPLOYMENT.md](./DEPLOYMENT.md)).
2. Docker + Docker Compose v2 (`docker compose version`) on the host.
3. DNS `A`/`AAAA` record pointing `<AEGIS_PANEL_SUBDOMAIN>.<DOMAIN>` (and any project domains you manage) to this server.

---

## 2. Prepare Host Caddy (One-Time)

### 2.1 Create the managed snippet directory

```sh
sudo mkdir -p /etc/caddy/aegis-panel
sudo chown root:caddy /etc/caddy/aegis-panel
sudo chmod 2770 /etc/caddy/aegis-panel
```

### 2.2 Enable Caddy's Unix Admin Socket in systemd

Edit `/etc/systemd/system/caddy.service` so Caddy creates `/run/caddy/` and allows writing there:

```ini
[Service]
RuntimeDirectory=caddy
RuntimeDirectoryMode=0750
RuntimeDirectoryPreserve=yes
ReadWritePaths=/var/lib/caddy /run/caddy
```

> **`RuntimeDirectoryPreserve=yes`** ensures systemd keeps the `/run/caddy` directory inode across `systemctl restart caddy` so Docker's `/run/caddy` bind mount stays connected to the new admin socket automatically.

Reload systemd:

```sh
sudo systemctl daemon-reload
```

### 2.3 Add two lines to `/etc/caddy/Caddyfile`

Add `admin unix//run/caddy/admin.sock|0660` inside the global block and `import /etc/caddy/aegis-panel/*.caddy` at the bottom:

```caddyfile
{
    admin unix//run/caddy/admin.sock|0660
    aegis {
        scope prod
        ca_cert /etc/aegis/ca.pem
        crl /etc/aegis/crl.pem
    }
}

import /etc/aegis/aegis.caddy
import /etc/caddy/aegis-panel/*.caddy
```

Ensure `/etc/caddy/Caddyfile` is readable by the `caddy` group:

```sh
sudo chown root:caddy /etc/caddy/Caddyfile
sudo chmod 0640 /etc/caddy/Caddyfile
sudo systemctl restart caddy
```

Verify the Unix socket exists and is group-accessible:

```sh
ls -la /run/caddy/admin.sock
# srw-rw---- 1 caddy caddy ... /run/caddy/admin.sock
```

---

## 3. Install Aegis Panel in `/opt/aegis-panel`

```sh
sudo mkdir -p /opt/aegis-panel
cd /opt/aegis-panel

sudo curl --proto '=https' --tlsv1.2 -fsSL \
  https://raw.githubusercontent.com/noblephox/aegis/main/panel/deploy/docker-compose.yml \
  -o docker-compose.yml

sudo curl --proto '=https' --tlsv1.2 -fsSL \
  https://raw.githubusercontent.com/noblephox/aegis/main/panel/deploy/.env.example \
  -o .env
```

Find the host `caddy` group GID and edit `/opt/aegis-panel/.env`:

```sh
getent group caddy | cut -d: -f3
```

```env
DOMAIN=example.com
AEGIS_PANEL_SUBDOMAIN=aegis
# Comma-separated mTLS groups allowed into the panel.
# WARNING: Leaving empty grants full panel admin access to ANY valid cert in this scope.
AEGIS_PANEL_GROUPS=admin
CADDY_GID=998
AEGIS_PANEL_VERSION=v0.2.2
# Optional: external 64-hex-char AES-256 vault key (openssl rand -hex 32) kept outside /data
AEGIS_VAULT_KEY=
```

Start the stack:

```sh
sudo docker compose up -d
sudo docker compose logs -f panel-api
```

On first boot, `panel-api`:
1. Auto-generates all internal secrets (`proxy_secret`, `backend_token`, `internal_auth_secret`, `cache_hmac_key`, and `vault_key_hex` unless `AEGIS_VAULT_KEY` is provided externally) in its persistent `/data/secrets.json` (`0600`).
2. Listens with split ports: `127.0.0.1:${AEGIS_AUTH_PORT}` serves **only** `/internal/verify` for Caddy `forward_auth`, while `/api/*` is exposed solely on the internal Docker network (`panel-api:8082`).
3. Writes `/etc/caddy/aegis-panel/00-panel.caddy` (`0640`) and reloads Caddy via `/run/caddy/admin.sock`.
4. Brings up `https://<AEGIS_PANEL_SUBDOMAIN>.<DOMAIN>` protected strictly by mTLS + `AEGIS_PANEL_GROUPS`.

Open `https://<AEGIS_PANEL_SUBDOMAIN>.<DOMAIN>` in a browser with your `.p12` client certificate imported!

---

## 4. Upgrading & Removing

### Upgrade to a new release

```sh
cd /opt/aegis-panel
sudo docker compose pull
sudo docker compose up -d
```

### Uninstall (returning to standalone `caddy-aegis`)

```sh
cd /opt/aegis-panel
sudo docker compose down
sudo rm -f /etc/caddy/aegis-panel/*.caddy
sudo systemctl reload caddy
```

Core `aegis` CLI and `caddy-aegis` remain completely unaffected.
