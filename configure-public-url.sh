#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
ENV_FILE="$SCRIPT_DIR/outline.env"
URL_VALUE="${1:-}"

usage() {
  cat <<'EOU'
Usage:
  ./configure-public-url.sh http://100.111.42.33:8081
  ./configure-public-url.sh https://wiki.example.com

The URL must be the exact address users open in their browser.
EOU
}

if [[ -z "$URL_VALUE" || "$URL_VALUE" == "-h" || "$URL_VALUE" == "--help" ]]; then
  usage
  exit 0
fi

if [[ ! "$URL_VALUE" =~ ^https?:// ]]; then
  echo "error: URL must start with http:// or https://" >&2
  exit 1
fi

set_env() {
  local key="$1"
  local value="$2"
  KEY="$key" VALUE="$value" perl -0pi -e 'BEGIN { $k=$ENV{KEY}; $v=$ENV{VALUE}; } if ($_ =~ /^\Q$k\E=/m) { s/^\Q$k\E=.*/$k=$v/m; } else { $_ .= "\n$k=$v\n"; }' "$ENV_FILE"
}

set_env URL "$URL_VALUE"
if [[ "$URL_VALUE" == https://* ]]; then
  set_env FORCE_HTTPS true
else
  set_env FORCE_HTTPS false
fi

COMPOSE=(docker compose --project-directory "$SCRIPT_DIR" --env-file "$ENV_FILE" -f "$SCRIPT_DIR/docker-compose.yaml")
"${COMPOSE[@]}" up -d --force-recreate outline gateway

echo "Configured Outline URL: $URL_VALUE"
