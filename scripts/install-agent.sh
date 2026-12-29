#!/usr/bin/env bash
set -euo pipefail

# Connects this machine to an Aegis on another server. That server prints the
# whole command, with its token: sudo aegis servers add <name>
#
#   curl -fsSL https://github.com/noblephox/aegis/releases/latest/download/install-agent.sh \
#     | sudo bash -s -- <token>
#
# Without a token it updates the agent that is here.

REPO="${AEGIS_REPO:-noblephox/aegis}"
AEGIS_VERSION="${AEGIS_VERSION:-latest}"

die() { echo "error: $*" >&2; exit 1; }

[ "$(id -u)" -eq 0 ] || die "run this as root (use sudo)"
[ "$(uname -s)" = Linux ] || die "the agent runs on Linux only"
case "$(uname -m)" in
  x86_64|amd64) ARCH=amd64 ;;
  aarch64|arm64) ARCH=arm64 ;;
  *) die "unsupported architecture: $(uname -m)" ;;
esac
for bin in curl tar sha256sum systemctl; do
  command -v "$bin" >/dev/null 2>&1 || die "required command not found: $bin"
done
if [ $# -eq 0 ] && [ ! -e /var/lib/aegis-agent/agent.json ]; then
  die "no token given. On the main server, run: sudo aegis servers add <name>"
fi

BASE="https://github.com/${REPO}/releases/latest/download"
[ "$AEGIS_VERSION" = latest ] || BASE="https://github.com/${REPO}/releases/download/${AEGIS_VERSION}"
TAR="aegis-linux-${ARCH}.tar.gz"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

echo "==> Downloading Aegis (${AEGIS_VERSION}, linux/${ARCH})..."
curl --proto '=https' --tlsv1.2 -fsSL "${BASE}/${TAR}" -o "${TMP}/${TAR}"
curl --proto '=https' --tlsv1.2 -fsSL "${BASE}/SHA256SUMS" -o "${TMP}/SHA256SUMS"
(cd "$TMP" && grep "  ${TAR}\$" SHA256SUMS | sha256sum -c - >/dev/null) || die "the download is damaged"
tar -C "$TMP" -xzf "${TMP}/${TAR}" aegis
install -o root -g root -m 0755 "${TMP}/aegis" /usr/local/bin/aegis

if [ $# -gt 0 ]; then
  /usr/local/bin/aegis agent join "$@" # not exec: the trap above has to run
  exit
fi
systemctl restart aegis-agent.service
echo "Updated: $(/usr/local/bin/aegis --version)"
