#!/usr/bin/env bash
# Render the gateway nginx configs from their *.template files, substituting
# GATEWAY_DOMAIN and UPSTREAM_ORIGIN from .env (kept out of git). Run this on the
# gateway PC before copying the output into /etc/nginx/conf.d/.
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
ENV_FILE="${1:-$SCRIPT_DIR/../.env}"

if [[ -f "$ENV_FILE" ]]; then
  set -a
  # shellcheck disable=SC1090
  . "$ENV_FILE"
  set +a
fi

: "${GATEWAY_DOMAIN:?set GATEWAY_DOMAIN in $ENV_FILE}"
: "${UPSTREAM_ORIGIN:?set UPSTREAM_ORIGIN in $ENV_FILE}"

for template in "$SCRIPT_DIR"/*.template; do
  [[ -e "$template" ]] || continue
  out="${template%.template}"
  envsubst '${GATEWAY_DOMAIN} ${UPSTREAM_ORIGIN}' < "$template" > "$out"
  echo "rendered $(basename "$out")"
done
