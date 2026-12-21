#!/usr/bin/env bash
set -euo pipefail

# Aegis v2 one-line server installer
# Usage:
#   curl -fsSL https://github.com/noblephox/aegis/releases/latest/download/install.sh \
#     | sudo bash -s -- --domain example.com

REPO="${AEGIS_REPO:-noblephox/aegis}"
AEGIS_VERSION="${AEGIS_VERSION:-latest}"
CADDY_VERSION="${CADDY_VERSION:-2.11.9}"
DOMAIN=""
SKIP_CADDY_INSTALL=0

usage() {
  cat <<'EOF'
Usage: install.sh [--domain <example.com>] [options]

Options:
  --domain <fqdn>        Base domain; runs `aegis init` right away (otherwise
                         run `sudo aegis init` yourself afterwards)
  --version <tag|latest> Aegis release tag to install (default: latest)
  --caddy-version <ver>  Stock Caddy version if not already installed (default: 2.11.9)
  --skip-caddy           Do not download stock Caddy binary (use existing caddy)
  -h, --help             Show this help
EOF
}

while [ $# -gt 0 ]; do
  case "$1" in
    --domain)
      DOMAIN="${2:-}"
      shift 2
      ;;
    --version)
      AEGIS_VERSION="${2:-latest}"
      shift 2
      ;;
    --caddy-version)
      CADDY_VERSION="${2:-2.11.9}"
      shift 2
      ;;
    --skip-caddy)
      SKIP_CADDY_INSTALL=1
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "error: unknown option: $1" >&2
      usage >&2
      exit 1
      ;;
  esac
done

if [ "$(id -u)" -ne 0 ]; then
  echo "error: install.sh must be run as root (use sudo)" >&2
  exit 1
fi

OS="$(uname -s | tr '[:upper:]' '[:lower:]')"
if [ "$OS" != "linux" ]; then
  echo "error: Aegis v2 server installer supports Linux only (detected: $OS)" >&2
  exit 1
fi

RAW_ARCH="$(uname -m)"
case "$RAW_ARCH" in
  x86_64|amd64) ARCH="amd64" ;;
  aarch64|arm64) ARCH="arm64" ;;
  *)
    echo "error: unsupported architecture: $RAW_ARCH" >&2
    exit 1
    ;;
esac

for bin in curl tar sha256sum sha512sum systemctl; do
  if ! command -v "$bin" >/dev/null 2>&1; then
    echo "error: required command not found: $bin" >&2
    exit 1
  fi
done

TMPDIR="$(mktemp -d)"
trap 'rm -rf "$TMPDIR"' EXIT

if [ "$AEGIS_VERSION" = "latest" ]; then
  AEGIS_BASE_URL="https://github.com/${REPO}/releases/latest/download"
else
  AEGIS_BASE_URL="https://github.com/${REPO}/releases/download/${AEGIS_VERSION}"
fi

AEGIS_TAR="aegis-linux-${ARCH}.tar.gz"
echo "==> Downloading Aegis (${AEGIS_VERSION}, linux/${ARCH})..."
curl --proto '=https' --tlsv1.2 -fsSL "${AEGIS_BASE_URL}/${AEGIS_TAR}" -o "${TMPDIR}/${AEGIS_TAR}"
curl --proto '=https' --tlsv1.2 -fsSL "${AEGIS_BASE_URL}/SHA256SUMS" -o "${TMPDIR}/SHA256SUMS"

echo "==> Verifying Aegis SHA-256 checksum..."
(
  cd "$TMPDIR"
  grep "  ${AEGIS_TAR}\$" SHA256SUMS | sha256sum -c -
)

tar -C "$TMPDIR" -xzf "${TMPDIR}/${AEGIS_TAR}" aegis
install -o root -g root -m 0755 "${TMPDIR}/aegis" /usr/local/bin/aegis

CADDY_BIN="$(command -v caddy || true)"
if [ "$SKIP_CADDY_INSTALL" -eq 0 ] && [ -z "$CADDY_BIN" ]; then
  CADDY_TAR="caddy_${CADDY_VERSION}_linux_${ARCH}.tar.gz"
  CADDY_SUMS="caddy_${CADDY_VERSION}_checksums.txt"
  CADDY_BASE="https://github.com/caddyserver/caddy/releases/download/v${CADDY_VERSION}"

  echo "==> Downloading official stock Caddy v${CADDY_VERSION} (linux/${ARCH})..."
  curl --proto '=https' --tlsv1.2 -fsSL "${CADDY_BASE}/${CADDY_TAR}" -o "${TMPDIR}/${CADDY_TAR}"
  curl --proto '=https' --tlsv1.2 -fsSL "${CADDY_BASE}/${CADDY_SUMS}" -o "${TMPDIR}/${CADDY_SUMS}"

  echo "==> Verifying Caddy SHA-512 checksum..."
  (
    cd "$TMPDIR"
    grep "  ${CADDY_TAR}\$" "${CADDY_SUMS}" | sha512sum -c -
  )

  tar -C "$TMPDIR" -xzf "${TMPDIR}/${CADDY_TAR}" caddy
  install -o root -g root -m 0755 "${TMPDIR}/caddy" /usr/local/bin/caddy
  CADDY_BIN="/usr/local/bin/caddy"
fi

if [ -z "$CADDY_BIN" ]; then
  CADDY_BIN="/usr/local/bin/caddy"
fi

echo "==> Creating system users and directories..."
if ! getent group caddy >/dev/null 2>&1; then
  groupadd --system caddy
fi
if ! id -u caddy >/dev/null 2>&1; then
  useradd --system --gid caddy --create-home --home-dir /var/lib/caddy --shell /usr/sbin/nologin caddy
fi
if ! getent group aegis >/dev/null 2>&1; then
  groupadd --system aegis
fi
if ! id -u aegis >/dev/null 2>&1; then
  useradd --system --gid aegis --groups caddy --no-create-home --home-dir /var/lib/aegis --shell /usr/sbin/nologin aegis
else
  usermod -a -G caddy aegis
fi

install -d -o aegis -g caddy -m 0710 /var/lib/aegis
install -d -o aegis -g caddy -m 0750 /var/log/aegis
install -d -o caddy -g caddy -m 0750 /var/log/aegis/caddy
install -d -o caddy -g caddy -m 0750 /var/lib/caddy
install -d -o root  -g caddy -m 0750 /etc/caddy
install -d -o aegis -g caddy -m 2750 /etc/caddy/aegis

if [ ! -f /etc/caddy/Caddyfile ]; then
  cat <<'EOF' > /etc/caddy/Caddyfile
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
EOF
  chown root:caddy /etc/caddy/Caddyfile
  chmod 0640 /etc/caddy/Caddyfile
else
  echo "==> Existing /etc/caddy/Caddyfile preserved; ensure it contains:"
  echo "    admin unix//run/caddy/admin.sock|0660"
  echo "    import /etc/caddy/aegis/*.caddy"
  echo "  and, to keep API tokens out of Caddy's error log, in the global options:"
  echo "    log {"
  echo "        format filter {"
  echo "            request>headers>Aegis-Token delete"
  echo "            wrap json"
  echo "        }"
  echo "    }"
fi

echo "==> Installing systemd units..."
cat <<EOF > /etc/systemd/system/caddy.service
[Unit]
Description=Caddy (managed by Aegis)
After=network.target network-online.target
Requires=network-online.target

[Service]
Type=notify
User=caddy
Group=caddy
ExecStart=${CADDY_BIN} run --environ --config /etc/caddy/Caddyfile
ExecReload=${CADDY_BIN} reload --config /etc/caddy/Caddyfile --force
TimeoutStopSec=5s
LimitNOFILE=1048576
RuntimeDirectory=caddy
RuntimeDirectoryMode=0750
RuntimeDirectoryPreserve=yes
PrivateTmp=true
ProtectSystem=full
ReadWritePaths=/var/lib/caddy /var/log/aegis/caddy
AmbientCapabilities=CAP_NET_ADMIN CAP_NET_BIND_SERVICE

[Install]
WantedBy=multi-user.target
EOF

cat <<'EOF' > /etc/systemd/system/aegis.service
[Unit]
Description=Aegis v2 Control Plane Daemon
After=network-online.target caddy.service
Wants=caddy.service

[Service]
Type=simple
User=aegis
Group=aegis
SupplementaryGroups=caddy
RuntimeDirectory=aegis
RuntimeDirectoryMode=0750
ExecStart=/usr/local/bin/aegis serve \
  --data-dir /var/lib/aegis \
  --log-dir /var/log/aegis \
  --socket /run/aegis/aegis.sock \
  --listen 127.0.0.1:18081 \
  --caddyfile /etc/caddy/Caddyfile \
  --caddy-dir /etc/caddy/aegis \
  --caddy-admin-sock /run/caddy/admin.sock
Restart=on-failure
RestartSec=2s
NoNewPrivileges=true
UMask=0077
PrivateTmp=true
ProtectSystem=strict
ReadWritePaths=/var/lib/aegis /var/log/aegis /etc/caddy/aegis -/run/caddy

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable caddy.service
systemctl restart caddy.service

echo ""
if [ -n "$DOMAIN" ]; then
  # Creates the database and CA, hands them to the aegis user, starts aegis.service.
  /usr/local/bin/aegis init --domain "${DOMAIN}"
else
  if systemctl is-active --quiet aegis.service; then
    echo "==> Restarting running aegis.service with the updated binary..."
    systemctl restart aegis.service
  fi
  echo "Aegis is installed. Set it up with:"
  echo ""
  echo "  sudo aegis init               # asks for your base domain"
  echo ""
  echo "Then, as needed:"
  echo "  sudo aegis users new          # add a user"
  echo "  sudo aegis init webpanel      # optional web panel"
  echo "  sudo aegis init sso           # optional SSO login portal"
fi
