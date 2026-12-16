#!/bin/sh
set -eu

# Load auto-generated PROXY_SECRET & BACKEND_TOKEN shared read-only from panel-api
# unless already provided explicitly via environment variables.
if [ -f /shared/web.env ]; then
  while IFS='=' read -r k v || [ -n "$k" ]; do
    case "$k" in
      PROXY_SECRET)
        if [ -z "${PROXY_SECRET:-}" ]; then
          export PROXY_SECRET="$v"
        fi
        ;;
      BACKEND_TOKEN)
        if [ -z "${BACKEND_TOKEN:-}" ]; then
          export BACKEND_TOKEN="$v"
        fi
        ;;
    esac
  done < /shared/web.env
fi

if [ "${NODE_ENV:-}" = "production" ] && [ "${ALLOW_UNAUTHENTICATED_PROXY:-}" != "1" ]; then
  if [ -z "${PROXY_SECRET:-}" ] || [ -z "${BACKEND_TOKEN:-}" ]; then
    echo "aegis-panel-web: ERROR PROXY_SECRET and BACKEND_TOKEN are required in production (expected /shared/web.env from panel-api or explicit env)" >&2
    exit 1
  fi
fi

exec node server.js
