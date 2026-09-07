#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
COMPOSE=(docker compose --project-directory "$SCRIPT_DIR" --env-file "$SCRIPT_DIR/outline.env" -f "$SCRIPT_DIR/docker-compose.yaml")

EMAIL=""
NAME=""
ROLE="member"
INVITER_EMAIL=""
TEAM_NAME=""
SUPPRESS_EMAIL="0"

usage() {
  cat <<'EOF'
Invite one account to the bundled Outline-only stack.

Usage:
  ./invite-account.sh user@example.com [options]

Options:
  --name NAME             Display name for the invited user
  --role ROLE             Outline role: admin, member, viewer (default: member)
  --inviter EMAIL         Existing Outline admin email to send the invite as
  --team-name NAME        Team name, only needed if this install has multiple teams
  --no-email              Create the invite/user record without sending email
  -h, --help              Show this help

Examples:
  ./invite-account.sh alice@example.com --name "Alice Kim"
  ./invite-account.sh bob@example.com --role viewer --inviter admin@example.com
EOF
}

die() {
  echo "error: $*" >&2
  exit 1
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    -h|--help)
      usage
      exit 0
      ;;
    --name)
      [[ $# -ge 2 ]] || die "--name requires a value"
      NAME="$2"
      shift 2
      ;;
    --role)
      [[ $# -ge 2 ]] || die "--role requires a value"
      ROLE="$2"
      shift 2
      ;;
    --inviter)
      [[ $# -ge 2 ]] || die "--inviter requires a value"
      INVITER_EMAIL="$2"
      shift 2
      ;;
    --team-name)
      [[ $# -ge 2 ]] || die "--team-name requires a value"
      TEAM_NAME="$2"
      shift 2
      ;;
    --no-email)
      SUPPRESS_EMAIL="1"
      shift
      ;;
    --*)
      die "unknown option: $1"
      ;;
    *)
      [[ -z "$EMAIL" ]] || die "only one email address can be invited at a time"
      EMAIL="$1"
      shift
      ;;
  esac
done

[[ -f "$SCRIPT_DIR/outline.env" ]] || die "outline.env is missing"
[[ -n "$EMAIL" ]] || die "email address is required"
[[ "$EMAIL" == *@* ]] || die "invalid email address: $EMAIL"

if [[ -z "$NAME" ]]; then
  NAME="${EMAIL%%@*}"
fi

case "$ROLE" in
  admin|member|viewer) ;;
  *) die "invalid Outline role: $ROLE" ;;
esac

"${COMPOSE[@]}" exec -T \
  -e INVITE_EMAIL="$EMAIL" \
  -e INVITE_NAME="$NAME" \
  -e INVITER_EMAIL="$INVITER_EMAIL" \
  -e OUTLINE_ROLE="$ROLE" \
  -e OUTLINE_TEAM_NAME="$TEAM_NAME" \
  -e SUPPRESS_EMAIL="$SUPPRESS_EMAIL" \
  outline node <<'JS'
const { sequelize } = require("./build/server/storage/database");
const { createContext } = require("./build/server/context");
const { AuthenticationType } = require("./build/server/types");
const { Team, User } = require("./build/server/models");
const userInviter = require("./build/server/commands/userInviter").default;

async function main() {
  const email = process.env.INVITE_EMAIL.trim().toLowerCase();
  const name = process.env.INVITE_NAME || email.split("@")[0];
  const role = process.env.OUTLINE_ROLE;
  const inviterEmail = (process.env.INVITER_EMAIL || "").trim().toLowerCase();
  const teamName = (process.env.OUTLINE_TEAM_NAME || "").trim();
  const suppressEmail = process.env.SUPPRESS_EMAIL === "1";

  let teams;
  if (teamName) {
    teams = await Team.findAll({ where: { name: teamName } });
  } else {
    teams = await Team.findAll();
  }

  if (teams.length !== 1) {
    const names = teams.map(team => team.name).join(", ") || "(none)";
    throw new Error(`Expected exactly one Outline team, found ${teams.length}: ${names}`);
  }
  const team = teams[0];

  let actor;
  if (inviterEmail) {
    actor = await User.findOne({ where: { teamId: team.id, email: inviterEmail } });
  } else {
    actor = await User.findOne({ where: { teamId: team.id, role: "admin" } });
  }
  if (!actor) {
    throw new Error("No Outline inviter found; pass --inviter with an existing Outline admin email");
  }
  if (!actor.isAdmin) {
    throw new Error(`${actor.email} is not an Outline admin`);
  }

  const response = await sequelize.transaction(async transaction => {
    const ctx = createContext({
      user: actor,
      authType: AuthenticationType.APP,
      ip: "127.0.0.1",
      transaction,
    });
    return userInviter(ctx, {
      invites: [{ email, name, role }],
      suppressEmail,
    });
  });

  const sent = response.sent ? response.sent.length : 0;
  const status = sent > 0 ? "invited" : "already_exists";
  console.log(JSON.stringify({
    app: "outline",
    status,
    email,
    team: team.name,
    email_sent: status === "invited" && !suppressEmail,
  }));
}

main()
  .catch(error => {
    console.error(error.message || error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await sequelize.close();
    process.exit(process.exitCode || 0);
  });
JS
