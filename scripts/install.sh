#!/usr/bin/env bash
set -euo pipefail

# Aegis v2 one-line server installer
# Usage:
#   curl -fsSL https://github.com/noblephox/aegis/releases/latest/download/install.sh \
#     | sudo bash -s -- --domain example.com

REPO="${AEGIS_REPO:-noblephox/aegis}"
AEGIS_VERSION="${AEGIS_VERSION:-latest}"
CADDY_VERSION="${CADDY_VERSION:-2.11.9}"
# The oldest Caddy that takes the files Aegis writes and the daemon's calls on
# its admin socket (2.9 answers them with "host not allowed").
MIN_CADDY="2.10.0"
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

Run it again to update Aegis. A Caddy that was here before Aegis is never
changed: the installer checks it and says what is missing.
EOF
}

die() {
  echo "error: $1" >&2
  shift
  if [ $# -gt 0 ]; then printf '%s\n' "$@" >&2; fi
  exit 1
}

while [ $# -gt 0 ]; do
  case "$1" in
    --domain)
      [ -n "${2:-}" ] || die "--domain needs a value"
      DOMAIN="$2"
      shift 2
      ;;
    --version)
      [ -n "${2:-}" ] || die "--version needs a value"
      AEGIS_VERSION="$2"
      shift 2
      ;;
    --caddy-version)
      [ -n "${2:-}" ] || die "--caddy-version needs a value"
      CADDY_VERSION="$2"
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

CADDYFILE=/etc/caddy/Caddyfile
CADDY_SOCK=/run/caddy/admin.sock
ADMIN_LINE="admin unix/${CADDY_SOCK}|0660"
IMPORT_LINE="import /etc/caddy/aegis/*.caddy"

# Whose Caddy is it? A caddy.service without "managed by Aegis" belongs to the
# owner of this server and is only looked at.
OWN_CADDY=0 # 1: the server's own Caddy, not ours
CADDY_UNIT=/etc/systemd/system/caddy.service
if [ "$(readlink -f "$CADDY_UNIT")" = /dev/null ]; then
  # Masked: by the owner, or left behind when a Caddy package was removed.
  for f in /lib/systemd/system/caddy.service /usr/lib/systemd/system/caddy.service /usr/local/lib/systemd/system/caddy.service; do
    [ ! -e "$f" ] || die "caddy.service is switched off on this server (masked). Nothing was changed." \
      "To use this Caddy with Aegis, run: sudo systemctl unmask caddy.service"
  done
  CADDY_UNIT=""
fi
[ -z "$CADDY_UNIT" ] || [ -e "$CADDY_UNIT" ] || CADDY_UNIT="$(systemctl show -p FragmentPath --value caddy.service 2>/dev/null || true)"
if [ -n "$CADDY_UNIT" ] && ! grep -qs "managed by Aegis" "$CADDY_UNIT"; then
  OWN_CADDY=1
  CADDY_BIN="$(systemctl show -p ExecStart --value caddy.service | sed -n 's/.*path=\([^ ;]*\).*/\1/p' | head -n 1)"
else
  CADDY_UNIT=/etc/systemd/system/caddy.service
  CADDY_BIN="$(command -v caddy || true)"
fi

old_caddy() { # old_caddy <version>: is it older than MIN_CADDY?
  [ "$(printf '%s\n%s\n' "$MIN_CADDY" "$1" | sort -V | head -n 1)" != "$MIN_CADDY" ]
}
if [ -n "$CADDY_BIN" ]; then
  [ -x "$CADDY_BIN" ] || die "caddy.service starts ${CADDY_BIN}, which is not there. Nothing was changed."
  HAVE_CADDY="$("$CADDY_BIN" version 2>/dev/null | sed -nE 's/^v?([0-9]+\.[0-9]+\.[0-9]+).*/\1/p' | head -n 1 || true)"
  if [ -z "$HAVE_CADDY" ]; then
    echo "==> Could not read the version of ${CADDY_BIN}; Aegis needs Caddy ${MIN_CADDY} or newer."
  elif old_caddy "$HAVE_CADDY"; then
    die "the Caddy on this server is too old for Aegis: ${CADDY_BIN} is ${HAVE_CADDY}, Aegis needs ${MIN_CADDY} or newer." \
      "Nothing was changed. Do one of these, then run this installer again:" \
      "  - Update your Caddy from its own packages: https://caddyserver.com/docs/install" \
      "    (the ones that Debian and Ubuntu ship are too old)." \
      "  - Or remove it (for example: sudo apt remove caddy) and let this installer bring" \
      "    a new one. Your ${CADDYFILE} stays."
  fi
elif [ "$OWN_CADDY" -eq 1 ]; then
  die "${CADDY_UNIT} does not say which Caddy it starts. Nothing was changed."
elif [ "$SKIP_CADDY_INSTALL" -eq 1 ]; then
  die "--skip-caddy was given, but there is no Caddy on this server. Nothing was changed."
elif old_caddy "$CADDY_VERSION"; then
  die "Aegis needs Caddy ${MIN_CADDY} or newer (got --caddy-version ${CADDY_VERSION}). Nothing was changed."
fi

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

tar -C "$TMPDIR" -xzf "${TMPDIR}/${AEGIS_TAR}"
install -o root -g root -m 0755 "${TMPDIR}/aegis" /usr/local/bin/aegis
# The full-screen app is always of the same version. Older versions have none.
if [ -f "${TMPDIR}/aegis-ui" ]; then
  install -o root -g root -m 0755 "${TMPDIR}/aegis-ui" /usr/local/bin/aegis-ui
else
  rm -f /usr/local/bin/aegis-ui
fi

RESTART_CADDY=0
if [ -z "$CADDY_BIN" ]; then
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
  RESTART_CADDY=1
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
CADDY_USER=caddy
if [ "$OWN_CADDY" -eq 1 ]; then
  CADDY_USER="$(systemctl show -p User --value caddy.service)"
  CADDY_USER="${CADDY_USER:-root}"
  [ -d /etc/caddy ] || install -d -o root -g caddy -m 0750 /etc/caddy
else
  install -d -o caddy -g caddy -m 0750 /var/lib/caddy
  install -d -o root  -g caddy -m 0750 /etc/caddy
fi
install -d -o "$CADDY_USER" -g caddy -m 0750 /var/log/aegis/caddy
install -d -o aegis -g caddy -m 2750 /etc/caddy/aegis

# A server's own Caddy may read another file: then a new one here would replace
# its sites as soon as Aegis loads it. check_caddy says so instead.
if [ ! -e "$CADDYFILE" ] && [ "$OWN_CADDY" -eq 0 ]; then
  cat <<EOF > "$CADDYFILE"
{
    ${ADMIN_LINE}
    # Caddy's error log includes request headers: keep API tokens out of it.
    log {
        format filter {
            request>headers>Aegis-Token delete
            wrap json
        }
    }
}

${IMPORT_LINE}
EOF
  chown root:caddy "$CADDYFILE"
  chmod 0640 "$CADDYFILE"
elif [ -e "$CADDYFILE" ] && ! grep -q "Aegis-Token" "$CADDYFILE"; then
  echo "==> Your ${CADDYFILE} is kept as it is. To keep API tokens out of Caddy's"
  echo "    error log, add this to its global options:"
  echo "    log {"
  echo "        format filter {"
  echo "            request>headers>Aegis-Token delete"
  echo "            wrap json"
  echo "        }"
  echo "    }"
fi

# install_unit <name>: writes the unit on stdin if it differs from the present
# one, which is then kept beside it. Sets UNIT_CHANGED and UNIT_KEPT.
install_unit() {
  local file="/etc/systemd/system/$1" new="${TMPDIR}/$1" gone
  cat > "$new"
  UNIT_CHANGED=0
  UNIT_KEPT=""
  if [ "$(readlink -f "$file")" = /dev/null ]; then rm "$file"; fi # a removed package's mask
  if cmp -s "$new" "$file"; then return 0; fi
  if [ -e "$file" ]; then
    UNIT_KEPT="${file}.before-$(date -u +%Y%m%d-%H%M%S)"
    cp -p "$file" "$UNIT_KEPT"
    echo "==> Updated ${file}. The former one is kept as ${UNIT_KEPT}"
    gone="$(grep -vxFf "$new" "$file" || true)"
    if [ -n "$gone" ]; then
      echo "    These lines are no longer in it:"
      printf '%s\n' "$gone" | sed 's/^/      /'
      echo "    If any of them is yours, put it in a drop-in, which Aegis never touches:"
      echo "      sudo systemctl edit $1"
    fi
  fi
  install -o root -g root -m 0644 "$new" "$file"
  UNIT_CHANGED=1
}

echo "==> Installing systemd units..."
if [ "$OWN_CADDY" -eq 1 ]; then
  echo "==> ${CADDY_UNIT} is not from Aegis: left as it is."
else
  install_unit caddy.service <<EOF
# Written by the Aegis installer, which replaces it on updates. Put your own
# lines in a drop-in, which stays: sudo systemctl edit caddy.service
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
  systemctl daemon-reload
  systemctl enable caddy.service
  if [ "$UNIT_CHANGED" -eq 1 ] || [ "$RESTART_CADDY" -eq 1 ] || ! systemctl is-active --quiet caddy.service; then
    systemctl reset-failed caddy.service 2>/dev/null || true # a crash loop would block the start
    if ! systemctl restart caddy.service; then
      journalctl -u caddy.service -n 5 --no-pager -o cat >&2 || true
      if [ -n "$UNIT_KEPT" ]; then
        mv "$UNIT_KEPT" "$CADDY_UNIT"
        systemctl daemon-reload
        systemctl reset-failed caddy.service 2>/dev/null || true
        systemctl restart caddy.service || true
        die "Caddy does not start with the new ${CADDY_UNIT}, so the former one is back." \
          "Put your own lines in a drop-in (sudo systemctl edit caddy.service), then run this installer again."
      fi
      die "Caddy does not start. See: sudo journalctl -u caddy -n 50"
    fi
  fi
fi

install_unit aegis.service <<'EOF'
# Written by the Aegis installer, which replaces it on updates. Put your own
# lines in a drop-in, which stays: sudo systemctl edit aegis.service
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

as_aegis() { runuser -u aegis -- "$@"; }

# as_caddy runs a command with the rights of the running Caddy, in its sandbox.
as_caddy() {
  local pid uid gid groups
  pid="$(systemctl show -p MainPID --value caddy.service)"
  uid="$(awk '/^Uid:/ {print $3}' "/proc/${pid}/status")"
  gid="$(awk '/^Gid:/ {print $3}' "/proc/${pid}/status")"
  groups="$(awk '/^Groups:/ {$1=""; gsub(/^ +| +$/, ""); gsub(/ +/, ","); print}' "/proc/${pid}/status")"
  nsenter -t "$pid" -m -- setpriv --reuid "$uid" --regid "$gid" --groups "${groups:-$gid}" -- "$@"
}

# may asks whether as_aegis or as_caddy has access: may as_aegis -r FILE. It is
# bash's own test, because /usr/bin/test of Ubuntu 26.04 (uutils) ignores a
# user's additional groups, and so denies what the group caddy allows.
may() { "$1" bash -c 'test "$1" "$2"' _ "$2" "$3"; }

# has_import: does the Caddyfile, or a file it imports, import Aegis's files?
has_import() {
  local want='^[[:space:]]*import[[:space:]]+"?(/etc/caddy/)?aegis/\*' line f
  if grep -Eq "$want" "$CADDYFILE"; then return 0; fi
  while read -r line; do
    case "$line" in /*) ;; *) line="/etc/caddy/${line}" ;; esac
    for f in $line; do # a pattern: let it expand
      if [ -f "$f" ] && grep -Eq "$want" "$f"; then return 0; fi
    done
  done < <(sed -nE 's/^[[:space:]]*import[[:space:]]+"?([^"[:space:]]+).*/\1/p' "$CADDYFILE")
  return 1
}

# check_caddy fills PROBLEMS with what keeps Aegis from working with Caddy, and
# DROPIN with the lines its unit needs.
check_caddy() {
  local config
  PROBLEMS=()
  DROPIN=()
  if [ "$OWN_CADDY" -eq 1 ]; then
    config="$(systemctl show -p ExecStart --value caddy.service | sed -n 's/.*--config[= ]\([^ ;]*\).*/\1/p' | head -n 1)"
    if [ "$(readlink -f "${config:-/none}")" != "$(readlink -f "$CADDYFILE")" ]; then
      PROBLEMS+=("Aegis loads ${CADDYFILE}, but your Caddy is started with ${config:-no --config}. Start it with --config ${CADDYFILE}, or make that name a link to your file: sudo ln -s <your file> ${CADDYFILE}")
      return
    fi
  fi
  if [ ! -e "$CADDYFILE" ]; then
    PROBLEMS+=("There is no ${CADDYFILE}. Create it with at least: { ${ADMIN_LINE} } and, below that, ${IMPORT_LINE}")
    return
  fi
  if ! has_import; then
    PROBLEMS+=("${CADDYFILE} needs this line at its end: ${IMPORT_LINE}")
  fi
  if ! may as_aegis -r "$CADDYFILE"; then
    PROBLEMS+=("The user aegis may not read ${CADDYFILE}. Allow it: sudo chgrp caddy /etc/caddy ${CADDYFILE} && sudo chmod g+rX /etc/caddy ${CADDYFILE}")
  fi
  if ! grep -Eq '^[[:space:]]*admin[[:space:]]+"?unix//run/caddy/admin\.sock\|0?66' "$CADDYFILE"; then
    PROBLEMS+=("${CADDYFILE} needs this line in its global options, the { } block at the top: ${ADMIN_LINE}")
  fi
  if [ ! -d /run/caddy ]; then
    DROPIN+=("RuntimeDirectory=caddy" "RuntimeDirectoryMode=0750" "RuntimeDirectoryPreserve=yes")
  fi
  if ! systemctl is-active --quiet caddy.service; then
    PROBLEMS+=("Caddy is not running. Start it: sudo systemctl enable --now caddy")
  elif ! may as_caddy -r /etc/caddy/aegis || ! may as_caddy -x /var/lib/aegis; then
    DROPIN+=("Group=caddy")
  elif ! may as_caddy -w /var/log/aegis/caddy; then
    DROPIN+=("ReadWritePaths=/var/log/aegis/caddy")
  fi
  if [ ${#PROBLEMS[@]} -gt 0 ] || [ ${#DROPIN[@]} -gt 0 ]; then return; fi

  # The same call the daemon makes, as the daemon's user.
  if [ "$(as_aegis curl -s -m 5 -o /dev/null -w '%{http_code}' --unix-socket "$CADDY_SOCK" http://unix/config/ || true)" = 200 ]; then
    return
  fi
  if [ ! -S "$CADDY_SOCK" ]; then
    PROBLEMS+=("Caddy has not made ${CADDY_SOCK}, so it still runs with an older Caddyfile.")
  elif ! may as_aegis -w "$CADDY_SOCK"; then
    PROBLEMS+=("The user aegis may not use ${CADDY_SOCK} ($(stat -c '%U:%G, mode %a' "$CADDY_SOCK")).")
    DROPIN+=("Group=caddy")
  else
    PROBLEMS+=("Caddy does not answer on ${CADDY_SOCK}. See: sudo journalctl -u caddy -n 50")
  fi
}

check_caddy

VERSION_TEXT="$(/usr/local/bin/aegis --version | sed 's/.*version //')"
systemctl try-restart aegis-tunnel.service 2>/dev/null || true # the same program
RUNNING=0
if systemctl is-active --quiet aegis.service; then
  echo "==> Restarting aegis.service with the new version..."
  systemctl restart aegis.service
  for _ in $(seq 100); do
    if /usr/local/bin/aegis status >/dev/null 2>&1; then RUNNING=1; break; fi
    sleep 0.2
  done
  [ "$RUNNING" -eq 1 ] || die "aegis.service does not answer after the update. See: sudo journalctl -u aegis -n 50"
fi

echo ""
if [ ${#PROBLEMS[@]} -gt 0 ] || [ ${#DROPIN[@]} -gt 0 ]; then
  {
    echo "Aegis ${VERSION_TEXT} is installed, but it cannot work with the Caddy on this server yet."
    echo "The installer never changes your own Caddy files. Please do this:"
    n=0
    for p in ${PROBLEMS[@]+"${PROBLEMS[@]}"}; do
      n=$((n + 1))
      echo ""
      echo "  ${n}. ${p}"
    done
    if [ ${#DROPIN[@]} -gt 0 ]; then
      echo ""
      echo "  $((n + 1)). Caddy's service needs these lines. Add them with: sudo systemctl edit caddy.service"
      echo ""
      echo "       [Service]"
      printf '       %s\n' "${DROPIN[@]}"
    fi
    echo ""
    echo "Then restart Caddy (sudo systemctl restart caddy) and run this installer again."
  } >&2
  exit 1
fi

# update_images says how to bring the panel and the portal to the same version:
# "latest", or the tag given with --version, which has to stay in their .env.
update_images() {
  local dir have pin
  # An older version answers --help for a command it doesn't have, too.
  if /usr/local/bin/aegis --help 2>/dev/null | grep -q '^  modules '; then
    if [ -d /opt/aegis-frontend ] || [ -d /opt/aegis-sso ]; then
      echo "Update the web panel and the SSO portal too: sudo aegis modules update"
    fi
    return
  fi
  for dir in /opt/aegis-frontend /opt/aegis-sso; do
    [ -d "$dir" ] || continue
    have="$(sed -n 's/^IMAGE_TAG=//p' "${dir}/.env" 2>/dev/null | tail -n 1 || true)"
    pin=""
    if [ "${have:-latest}" != "$AEGIS_VERSION" ]; then
      pin="sudo sed -i -e '\$a IMAGE_TAG=${AEGIS_VERSION}' -e '/^IMAGE_TAG=/d' .env && "
    fi
    echo "Update this too: cd ${dir} && ${pin}sudo docker compose pull && sudo docker compose up -d"
  done
}

if [ -n "$DOMAIN" ]; then
  # Creates the database and CA, hands them to the aegis user, starts aegis.service.
  /usr/local/bin/aegis init --domain "${DOMAIN}"
elif [ "$RUNNING" -eq 1 ]; then
  echo "Aegis is updated to ${VERSION_TEXT} and running."
  update_images
elif [ -e /var/lib/aegis/aegis.db ]; then
  echo "Aegis ${VERSION_TEXT} is installed. It is set up, but not running. Start it with:"
  echo ""
  echo "  sudo systemctl enable --now aegis"
  update_images
else
  echo "Aegis ${VERSION_TEXT} is installed. Set it up with:"
  echo ""
  echo "  sudo aegis init               # asks for your base domain"
  echo ""
  echo "Then, as needed:"
  echo "  sudo aegis users new          # add a user"
  echo "  sudo aegis modules install panel   # optional web panel"
  echo "  sudo aegis modules install sso     # optional SSO portal"
fi
