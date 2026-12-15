# Packaging & Deployment Guide

This document describes the GitHub Releases pipeline for `aegis` and `caddy-aegis`, stable download URLs, server filesystem layout & permissions, systemd setup, and day-to-day operations.

---

## 1. GitHub Releases Pipeline & Download URLs

### Why Unified `vX.Y.Z` Releases with Version-less Asset Names
On GitHub, `https://github.com/noblephox/aegis/releases/latest/download/<asset>` always redirects to `<asset>` in the most recent non-prerelease GitHub Release.
To guarantee **both** `caddy-aegis` and `aegis` binaries are always downloadable from evergreen `latest` URLs (as well as version-pinned URLs):

- Pushing a tag `vX.Y.Z` (e.g., `v0.1.0`) triggers `.github/workflows/release.yml` (using `GITHUB_TOKEN` with `contents: write`).
- One workflow builds **both** components in parallel matrix jobs and attaches all archives + `SHA256SUMS` to the same GitHub Release:
  - **Custom Caddy binary** (via `xcaddy` pinning a specific Caddy v2 version + `./caddy`):
    - `caddy-aegis-linux-amd64.tar.gz`
    - `caddy-aegis-linux-arm64.tar.gz`
    - `caddy-aegis-darwin-amd64.tar.gz`
    - `caddy-aegis-darwin-arm64.tar.gz`
  - **Rust `aegis` CLI binary** (`cargo build --release`, stripped):
    - `aegis-linux-amd64.tar.gz`
    - `aegis-linux-arm64.tar.gz`
    - `aegis-darwin-amd64.tar.gz`
    - `aegis-darwin-arm64.tar.gz`
  - **`SHA256SUMS`** covering all 8 tarballs.

### Direct Download URLs

| Artifact | Evergreen Latest URL | Version-Pinned URL |
|---|---|---|
| `caddy-aegis` binary | `https://github.com/noblephox/aegis/releases/latest/download/caddy-aegis-<os>-<arch>.tar.gz` | `https://github.com/noblephox/aegis/releases/download/vX.Y.Z/caddy-aegis-<os>-<arch>.tar.gz` |
| `aegis` CLI binary | `https://github.com/noblephox/aegis/releases/latest/download/aegis-<os>-<arch>.tar.gz` | `https://github.com/noblephox/aegis/releases/download/vX.Y.Z/aegis-<os>-<arch>.tar.gz` |
| Checksums | `https://github.com/noblephox/aegis/releases/latest/download/SHA256SUMS` | `https://github.com/noblephox/aegis/releases/download/vX.Y.Z/SHA256SUMS` |
| Install script (Caddy) | `https://raw.githubusercontent.com/noblephox/aegis/main/scripts/install-caddy.sh` | `https://raw.githubusercontent.com/noblephox/aegis/vX.Y.Z/scripts/install-caddy.sh` |
| Install script (Aegis CLI) | `https://raw.githubusercontent.com/noblephox/aegis/main/scripts/install-aegis.sh` | `https://raw.githubusercontent.com/noblephox/aegis/vX.Y.Z/scripts/install-aegis.sh` |

*(Binaries are served via GitHub Releases CDN — not `raw.githubusercontent.com`, which is for source files like the lightweight installer scripts.)*

---

## 2. Installing `caddy-aegis` on a Linux Server

### Option A: One-Line Installer (verifies SHA-256)
```sh
curl --proto '=https' --tlsv1.2 -fsSL https://raw.githubusercontent.com/noblephox/aegis/main/scripts/install-caddy.sh | sudo sh
```

### Option B: Direct Download from GitHub Releases
```sh
ARCH=$(uname -m | sed 's/x86_64/amd64/;s/aarch64/arm64/')
ASSET="caddy-aegis-linux-${ARCH}.tar.gz"
BASE="https://github.com/noblephox/aegis/releases/latest/download"
TMP_DIR=$(mktemp -d)

curl --proto '=https' --tlsv1.2 -fsSL "${BASE}/${ASSET}" -o "${TMP_DIR}/${ASSET}"
curl --proto '=https' --tlsv1.2 -fsSL "${BASE}/SHA256SUMS" -o "${TMP_DIR}/SHA256SUMS"
(cd "${TMP_DIR}" && awk -v asset="${ASSET}" '$2 == asset { print $1 "  " $2; exit }' SHA256SUMS | sha256sum -c -)

tar -xzf "${TMP_DIR}/${ASSET}" -C "${TMP_DIR}"
sudo install -o root -g root -m 0755 "${TMP_DIR}/caddy" /usr/local/bin/.caddy.new
sudo mv -f /usr/local/bin/.caddy.new /usr/local/bin/caddy
rm -rf "${TMP_DIR}"

# Verify module registration
caddy version
caddy list-modules | grep -E '^(aegis|http\.handlers\.aegis|tls\.ca_pool\.source\.aegis)$'
```

---

## 3. Server Filesystem Layout & Permissions

Caddy handles **server-side HTTPS certificates** normally (default ACME Let's Encrypt/ZeroSSL, Cloudflare DNS-01, etc.). Aegis files live separately under `/etc/aegis/` and contain **only public verification material** (`ca.pem` and signed `crl.pem`).

| Path | Owner | Permissions | Purpose |
|---|---|---|---|
| `/usr/local/bin/caddy` | `root:root` | `0755` | Custom `caddy-aegis` binary. |
| `/etc/aegis/` | `root:caddy` | `0750` | Scope verification directory (readable by `caddy`, writable only by `root`). |
| `/etc/aegis/ca.pem` | `root:caddy` | `0640` | Scope Root CA **public** cert exported by `aegis export`. Never a private key. |
| `/etc/aegis/crl.pem` | `root:caddy` | `0640` | Signed X.509 v2 CRL exported by `aegis export` / `aegis revoke`. Watched & hot-reloaded by Caddy. |
| `/etc/caddy/` | `root:caddy` | `0750` | Caddy configuration directory. |
| `/etc/caddy/Caddyfile` | `root:caddy` | `0640` | Main Caddyfile (keep `0640` if using ACME/DNS tokens or env refs). |
| `/etc/caddy/aegis.caddy` | `root:caddy` | `0644` | Optional `(aegis)` reusable snippet from `aegis export --caddy-snippet`. |
| `/var/lib/caddy/` | `caddy:caddy` | `0700` | Caddy's own runtime state & ACME server TLS certs/keys (managed automatically by Caddy). |

> **Security note:** Keeping `/etc/aegis/*` owned by `root:caddy` with mode `0640` ensures the unprivileged `caddy` daemon can read `ca.pem` and hot-reload `crl.pem`, while preventing a compromised `caddy` process from modifying its own trust root or erasing revocations.

### Creating the User, Directories & Systemd Unit

```sh
sudo groupadd --system caddy
sudo useradd --system --gid caddy --create-home --home-dir /var/lib/caddy \
  --shell /usr/sbin/nologin caddy
sudo chmod 0700 /var/lib/caddy

sudo install -d -o root -g caddy -m 0750 /etc/caddy /etc/aegis
```

Hardened systemd unit (`/etc/systemd/system/caddy.service`):

```ini
[Unit]
Description=Caddy (with Aegis mTLS module)
After=network.target network-online.target
Requires=network-online.target

[Service]
Type=notify
User=caddy
Group=caddy
ExecStart=/usr/local/bin/caddy run --environ --config /etc/caddy/Caddyfile
ExecReload=/usr/local/bin/caddy reload --config /etc/caddy/Caddyfile --force
Restart=on-failure
RestartSec=5s
TimeoutStopSec=5s
LimitNOFILE=1048576
NoNewPrivileges=true
PrivateTmp=true
ProtectHome=true
ProtectSystem=strict
ReadWritePaths=/var/lib/caddy
CapabilityBoundingSet=CAP_NET_BIND_SERVICE
AmbientCapabilities=CAP_NET_BIND_SERVICE

[Install]
WantedBy=multi-user.target
```

---

## 4. Provisioning a Scope onto Caddy (`scp` + `ssh`)

### Step 1: Initialize Scope & Export Bundle Locally

```sh
aegis scope init <scope>
aegis export --scope <scope> -o ./aegis-bundle --caddy-snippet
```

### Step 2: Stream Public Bundle to the Server (No `/tmp/` Staging)

Stream directly over SSH stdin into `/etc/aegis/` and `/etc/caddy/` (avoids predictable world-writable `/tmp/` staging on multi-user hosts):

```sh
ssh <user>@<host> 'sudo install -o root -g caddy -m 0640 /dev/stdin /etc/aegis/ca.pem' < ./aegis-bundle/ca.pem
ssh <user>@<host> 'sudo install -o root -g caddy -m 0640 /dev/stdin /etc/aegis/crl.pem' < ./aegis-bundle/crl.pem
ssh <user>@<host> 'sudo install -o root -g caddy -m 0644 /dev/stdin /etc/caddy/aegis.caddy' < ./aegis-bundle/aegis.caddy
```

> **Never copy `<scope>.aegis` or any CA private key to the server.**

### Step 3: Configure `/etc/caddy/Caddyfile`

```caddyfile
{
    aegis {
        scope <scope>
        ca_cert /etc/aegis/ca.pem
        crl /etc/aegis/crl.pem
        reload_interval 5s
    }
}

import /etc/caddy/aegis.caddy

# Any valid user in this scope (no groups indicated = all groups allowed)
whoami.example.com {
    import aegis
    respond "Hello {http.aegis.user} (groups: {http.aegis.groups})" 200
}

# Restricted to `admin` or `ops`
admin.example.com {
    import aegis admin ops
    reverse_proxy 127.0.0.1:8080
}
```

Validate and start:
```sh
sudo caddy validate --config /etc/caddy/Caddyfile
sudo systemctl enable --now caddy
```

---

## 5. Operational Runbook

### Issuing a New User Certificate
```sh
# For browser / OS keychain users (recommended: emits only encrypted .p12, no unencrypted .key on disk)
aegis new --scope <scope> --username alice --groups admin,ops --format p12 -o ./alice-cert

# For CLI / curl / service clients needing raw PEM files too (default: --format all)
aegis new --scope <scope> --username ci-bot --groups ops -o ./ci-bot-cert
```

Verify from CLI with `curl`:
```sh
# Succeeds (200)
curl --cert ./ci-bot-cert/ci-bot.crt --key ./ci-bot-cert/ci-bot.key https://admin.example.com

# Without client cert: rejected at TLS handshake (require_and_verify) or 401 (verify_if_given)
curl https://admin.example.com
```

### Revoking a Certificate & Hot-Reloading CRL (Zero Downtime)
```sh
# 1. Revoke locally and export updated crl.pem
aegis revoke --scope <scope> <serial> --reason key-compromise -o ./crl-update

# 2. Stream over SSH stdin and atomically replace /etc/aegis/crl.pem (no /tmp/ staging)
ssh <user>@<host> '
  sudo install -o root -g caddy -m 0640 /dev/stdin /etc/aegis/.crl.pem.new &&
  sudo mv -f /etc/aegis/.crl.pem.new /etc/aegis/crl.pem
' < ./crl-update/crl.pem
```
Within `reload_interval` (default `5s`), `caddy-aegis` detects the new CRL, verifies its signature against `ca.pem` and monotonic `crlNumber`, swaps the revocation map atomically, and begins returning `403 Forbidden` even on active HTTP/2 connections.

### Backing Up Scopes
Back up `$AEGIS_HOME/scopes/*.aegis` anywhere safe. Every `.aegis` file is already AEAD-encrypted with Argon2id + XChaCha20-Poly1305; keep scope passphrases stored separately (e.g., in a password manager).
