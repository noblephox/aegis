# Packaging & Deployment Guide

This document describes how `aegis` and `caddy-aegis` are built, published to GitHub Releases, installed on a Linux host, and operated in production.

---

## 1. GitHub Releases Pipeline

Tagged releases (`git tag v0.1.0 && git push origin v0.1.0`) trigger `.github/workflows/release.yml`, which builds and attaches:

1. **Custom `caddy` binaries** (built via `xcaddy` pinning a specific Caddy v2 release + `./caddy` module):
   - `linux/amd64`, `linux/arm64`, `darwin/amd64`, `darwin/arm64`
2. **`aegis` CLI binaries** (Rust `--release`, stripped):
   - `linux/amd64`, `linux/arm64`, `darwin/amd64`, `darwin/arm64`
3. **`SHA256SUMS`** covering every archive.

---

## 2. Installing `caddy-aegis` on a Linux Server

### Direct Download from GitHub Releases

```sh
ARCH=$(uname -m | sed 's/x86_64/amd64/;s/aarch64/arm64/')
VERSION=latest   # or e.g. v0.1.0

curl -fsSL "https://github.com/noblephox/aegis/releases/${VERSION}/download/caddy-aegis_linux_${ARCH}.tar.gz" \
  -o /tmp/caddy-aegis.tar.gz

tar -xzf /tmp/caddy-aegis.tar.gz -C /tmp
sudo install -m 0755 /tmp/caddy /usr/local/bin/caddy
rm -f /tmp/caddy-aegis.tar.gz /tmp/caddy

# Verify module registration
caddy version
caddy list-modules | grep aegis
```

*(Phase 4 will also include a checksum-verifying `scripts/install-caddy.sh` helper hosted in the repository.)*

### Capabilities & Systemd Service

Create a dedicated non-root user and directories:

```sh
sudo groupadd --system caddy
sudo useradd --system --gid caddy --create-home --home-dir /var/lib/caddy \
  --shell /usr/sbin/nologin caddy

sudo mkdir -p /etc/caddy /etc/aegis
sudo chown root:caddy /etc/aegis
sudo chmod 0750 /etc/aegis
```

Standard hardened systemd unit (`/etc/systemd/system/caddy.service`):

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
TimeoutStopSec=5s
LimitNOFILE=1048576
PrivateTmp=true
ProtectSystem=full
AmbientCapabilities=CAP_NET_BIND_SERVICE

[Install]
WantedBy=multi-user.target
```

---

## 3. Provisioning a Scope onto Caddy

### Step 1: Initialize Scope Locally (Operator Workstation)

```sh
aegis scope init <scope>
aegis export --scope <scope> -o ./aegis-bundle --caddy-snippet
```

This creates:
- `./aegis-bundle/ca.pem` (public Scope Root CA certificate)
- `./aegis-bundle/crl.pem` (signed X.509 v2 CRL)
- `./aegis-bundle/aegis.caddy` (ready-to-import Caddy snippet)

### Step 2: Upload Public Bundle to the Server

```sh
scp ./aegis-bundle/ca.pem ./aegis-bundle/crl.pem ./aegis-bundle/aegis.caddy <user>@<host>:/tmp/
ssh <user>@<host> '
  sudo install -o root -g caddy -m 0640 /tmp/ca.pem /etc/aegis/ca.pem
  sudo install -o root -g caddy -m 0640 /tmp/crl.pem /etc/aegis/crl.pem
  sudo install -o root -g caddy -m 0644 /tmp/aegis.caddy /etc/caddy/aegis.caddy
  rm -f /tmp/ca.pem /tmp/crl.pem /tmp/aegis.caddy
'
```

> **Important:** Only `ca.pem` and `crl.pem` ever touch the server. `<scope>.aegis` and the Root CA private key stay exclusively on the operator's workstation.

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

# Example 1: any valid user in this scope
whoami.example.com {
    import aegis
    respond "Hello {http.aegis.user} (groups: {http.aegis.groups})" 200
}

# Example 2: restricted to `admin` or `ops`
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

## 4. Operational Runbook

### Issuing a New User Certificate
```sh
aegis new --scope <scope> --username alice --groups admin,ops -o ./alice-cert
```
Verify from CLI with `curl`:
```sh
# Should succeed (200)
curl --cert ./alice-cert/alice.crt --key ./alice-cert/alice.key https://admin.example.com

# Without client cert: TLS handshake rejected (require_and_verify) or 401 (verify_if_given)
curl https://admin.example.com
```

### Revoking a Certificate & Updating CRL Without Restarting Caddy
```sh
# 1. Revoke locally and export updated crl.pem
aegis revoke --scope <scope> <serial> --reason key-compromise -o ./crl-update

# 2. Atomically replace /etc/aegis/crl.pem on the server
scp ./crl-update/crl.pem <user>@<host>:/tmp/crl.pem.new
ssh <user>@<host> '
  sudo chown root:caddy /tmp/crl.pem.new
  sudo chmod 0640 /tmp/crl.pem.new
  sudo mv -f /tmp/crl.pem.new /etc/aegis/crl.pem
'
```
Within `reload_interval` (default `5s`), `caddy-aegis` detects the new CRL, verifies its CA signature and monotonic `crlNumber`, swaps the revocation map atomically, and begins returning `403 Forbidden` even on existing HTTP/2 connections.

### Backing Up Scopes
Back up `$AEGIS_HOME/scopes/*.aegis` anywhere safe (encrypted cloud storage, offline drive). Because each `.aegis` file is already AEAD-encrypted with Argon2id + XChaCha20-Poly1305, backups do not leak CA keys or user records as long as scope passphrases remain strong and stored separately (e.g., in a password manager).
