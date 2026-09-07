#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
ENV_FILE="$SCRIPT_DIR/outline.env"
EMAIL="${1:-}"
REQUEST_IP="${2:-}"

if [[ -z "$EMAIL" || "$EMAIL" == "-h" || "$EMAIL" == "--help" ]]; then
  cat <<'EOU'
Usage:
  ./send-test-login-email.sh user@example.com [request-ip]

This asks Outline to send an email magic-link using the SMTP settings in
outline.env. Outline email tokens are tied to the requesting IP address.

Best: request the email from the browser you will use to sign in.
For server-side testing, pass the laptop's Tailscale/LAN IP as request-ip.
EOU
  exit 0
fi

URL_VALUE="$(grep -E '^URL=' "$ENV_FILE" | head -n1 | cut -d= -f2-)"
[[ -n "$URL_VALUE" ]] || { echo "error: URL is not configured" >&2; exit 1; }

json_email=${EMAIL//\\/\\\\}
json_email=${json_email//"/\\"}

args=(
  -fsS
  -X POST "$URL_VALUE/auth/email"
  -H 'content-type: application/json'
)

if [[ -n "$REQUEST_IP" ]]; then
  args+=(
    -H "X-Forwarded-For: $REQUEST_IP"
    -H "X-Real-IP: $REQUEST_IP"
  )
fi

curl "${args[@]}" --data "{\"email\":\"$json_email\"}"

echo
