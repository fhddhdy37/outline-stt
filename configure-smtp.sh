#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
ENV_FILE="$SCRIPT_DIR/outline.env"

usage() {
  cat <<'EOU'
Configure real outbound SMTP for Outline invitation and magic-link emails.

Usage:
  ./configure-smtp.sh gmail EMAIL APP_PASSWORD 'Outline <EMAIL>'
  ./configure-smtp.sh sendgrid SENDGRID_API_KEY 'Outline <noreply@example.com>'
  ./configure-smtp.sh custom HOST PORT USER PASSWORD 'Outline <noreply@example.com>' [secure]

Examples:
  ./configure-smtp.sh gmail admin@example.com 'abcd efgh ijkl mnop' 'Outline <admin@example.com>'
  ./configure-smtp.sh sendgrid 'SG.xxxxxx' 'Outline <noreply@example.com>'
  ./configure-smtp.sh custom smtp.example.com 587 smtp-user smtp-pass 'Outline <noreply@example.com>' false

Notes:
  secure=false is typical for port 587 with STARTTLS.
  secure=true is typical for port 465 with implicit TLS.
EOU
}

set_env() {
  local key="$1"
  local value="$2"
  KEY="$key" VALUE="$value" perl -0pi -e 'BEGIN { $k=$ENV{KEY}; $v=$ENV{VALUE}; } if ($_ =~ /^\Q$k\E=/m) { s/^\Q$k\E=.*/$k=$v/m; } else { $_ .= "\n$k=$v\n"; }' "$ENV_FILE"
}

restart_outline() {
  local compose=(docker compose --project-directory "$SCRIPT_DIR" --env-file "$ENV_FILE" -f "$SCRIPT_DIR/docker-compose.yaml")
  "${compose[@]}" up -d --force-recreate outline
}

provider="${1:-}"
case "$provider" in
  -h|--help|"")
    usage
    exit 0
    ;;
  gmail)
    [[ $# -eq 4 ]] || { usage >&2; exit 1; }
    username="$2"
    password="${3// /}"
    from="$4"
    set_env SMTP_SERVICE Gmail
    set_env SMTP_HOST ""
    set_env SMTP_PORT ""
    set_env SMTP_SECURE ""
    set_env SMTP_DISABLE_STARTTLS false
    set_env SMTP_USERNAME "$username"
    set_env SMTP_PASSWORD "$password"
    set_env SMTP_FROM_EMAIL "$from"
    ;;
  sendgrid)
    [[ $# -eq 3 ]] || { usage >&2; exit 1; }
    api_key="$2"
    from="$3"
    set_env SMTP_SERVICE ""
    set_env SMTP_HOST smtp.sendgrid.net
    set_env SMTP_PORT 587
    set_env SMTP_SECURE false
    set_env SMTP_DISABLE_STARTTLS false
    set_env SMTP_USERNAME apikey
    set_env SMTP_PASSWORD "$api_key"
    set_env SMTP_FROM_EMAIL "$from"
    ;;
  custom)
    [[ $# -ge 6 && $# -le 7 ]] || { usage >&2; exit 1; }
    host="$2"
    port="$3"
    username="$4"
    password="$5"
    from="$6"
    secure="${7:-false}"
    set_env SMTP_SERVICE ""
    set_env SMTP_HOST "$host"
    set_env SMTP_PORT "$port"
    set_env SMTP_SECURE "$secure"
    set_env SMTP_DISABLE_STARTTLS false
    set_env SMTP_USERNAME "$username"
    set_env SMTP_PASSWORD "$password"
    set_env SMTP_FROM_EMAIL "$from"
    ;;
  *)
    echo "error: unknown provider: $provider" >&2
    usage >&2
    exit 1
    ;;
esac

restart_outline

echo "SMTP configured for provider: $provider"
echo "Send a test with: ./send-test-login-email.sh you@example.com"
