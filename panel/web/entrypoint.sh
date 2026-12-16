#!/bin/sh
set -eu

# Load auto-generated PROXY_SECRET & BACKEND_TOKEN shared read-only from panel-api
# unless already provided explicitly via environment variables.
if [ -f /shared/web.env ]; then
  while IFS='=' read -r k v; do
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

exec node server.js
