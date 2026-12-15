#!/bin/sh
# Install the prebuilt caddy-aegis binary from GitHub Releases with SHA-256 verification.
#
# Usage:
#   curl -fsSL https://raw.githubusercontent.com/noblephox/aegis/main/scripts/install-caddy.sh | sudo sh
#   VERSION=v0.1.0 curl -fsSL https://raw.githubusercontent.com/noblephox/aegis/main/scripts/install-caddy.sh | sudo sh
set -eu

REPO="noblephox/aegis"
VERSION="${VERSION:-latest}"
INSTALL_DIR="${INSTALL_DIR:-/usr/local/bin}"

os=$(uname -s | tr '[:upper:]' '[:lower:]')
case "$os" in
  linux|darwin) ;;
  *) echo "error: unsupported OS: $os" >&2; exit 1 ;;
esac

arch=$(uname -m)
case "$arch" in
  x86_64|amd64) arch="amd64" ;;
  aarch64|arm64) arch="arm64" ;;
  *) echo "error: unsupported architecture: $arch" >&2; exit 1 ;;
esac

ASSET="caddy-aegis-${os}-${arch}.tar.gz"
if [ "$VERSION" = "latest" ]; then
  BASE_URL="https://github.com/${REPO}/releases/latest/download"
else
  BASE_URL="https://github.com/${REPO}/releases/download/${VERSION}"
fi

TMP_DIR=$(mktemp -d)
trap 'rm -rf "$TMP_DIR"' EXIT INT TERM

echo "Downloading ${ASSET} (${VERSION})..."
curl -fsSL "${BASE_URL}/${ASSET}" -o "${TMP_DIR}/${ASSET}"
curl -fsSL "${BASE_URL}/SHA256SUMS" -o "${TMP_DIR}/SHA256SUMS"

expected=$(grep "  ${ASSET}\$" "${TMP_DIR}/SHA256SUMS" | awk '{print $1}' || true)
if [ -z "$expected" ]; then
  expected=$(grep " ${ASSET}\$" "${TMP_DIR}/SHA256SUMS" | awk '{print $1}' || true)
fi
if [ -z "$expected" ]; then
  echo "error: checksum for ${ASSET} not found in SHA256SUMS" >&2
  exit 1
fi

if command -v sha256sum >/dev/null 2>&1; then
  actual=$(sha256sum "${TMP_DIR}/${ASSET}" | awk '{print $1}')
elif command -v shasum >/dev/null 2>&1; then
  actual=$(shasum -a 256 "${TMP_DIR}/${ASSET}" | awk '{print $1}')
else
  echo "error: neither sha256sum nor shasum found" >&2
  exit 1
fi

if [ "$actual" != "$expected" ]; then
  echo "error: SHA-256 mismatch for ${ASSET}" >&2
  echo "  expected: ${expected}" >&2
  echo "  actual:   ${actual}" >&2
  exit 1
fi
echo "SHA-256 verified (${actual})."

tar -xzf "${TMP_DIR}/${ASSET}" -C "${TMP_DIR}"
mkdir -p "${INSTALL_DIR}"
install -m 0755 "${TMP_DIR}/caddy" "${INSTALL_DIR}/caddy"

echo "Installed caddy-aegis to ${INSTALL_DIR}/caddy"
"${INSTALL_DIR}/caddy" version
"${INSTALL_DIR}/caddy" list-modules | grep -E '^(aegis|http\.handlers\.aegis|tls\.ca_pool\.source\.aegis)' || true
