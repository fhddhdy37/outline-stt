#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
COMPOSE=(docker compose --project-directory "$SCRIPT_DIR" --env-file "$SCRIPT_DIR/outline.env" -f "$SCRIPT_DIR/docker-compose.yaml")

EMAIL=""
NAME=""
TEAM_NAME="Outline"
SUBDOMAIN="outline"
INVITE_REQUIRED="1"

usage() {
  cat <<'EOU'
Bootstrap an Outline team and an admin user for email sign-in.

Usage:
  ./bootstrap-admin.sh admin@example.com [options]

Options:
  --name NAME             Admin display name
  --team-name NAME        Team name to create or update (default: Outline)
  --subdomain SUBDOMAIN   Team subdomain slug stored by Outline (default: outline)
  --allow-oauth-signup    Do not require invites for future OAuth sign-ins
  -h, --help              Show this help

Examples:
  ./bootstrap-admin.sh admin@example.com --name "Admin"
  ./bootstrap-admin.sh me@company.com --team-name "Company Wiki"
EOU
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
    --team-name)
      [[ $# -ge 2 ]] || die "--team-name requires a value"
      TEAM_NAME="$2"
      shift 2
      ;;
    --subdomain)
      [[ $# -ge 2 ]] || die "--subdomain requires a value"
      SUBDOMAIN="$2"
      shift 2
      ;;
    --allow-oauth-signup)
      INVITE_REQUIRED="0"
      shift
      ;;
    --*)
      die "unknown option: $1"
      ;;
    *)
      [[ -z "$EMAIL" ]] || die "only one admin email address can be bootstrapped at a time"
      EMAIL="$1"
      shift
      ;;
  esac
done

[[ -f "$SCRIPT_DIR/outline.env" ]] || die "outline.env is missing"
[[ -n "$EMAIL" ]] || die "admin email address is required"
[[ "$EMAIL" == *@* ]] || die "invalid email address: $EMAIL"

if [[ -z "$NAME" ]]; then
  NAME="${EMAIL%%@*}"
fi

"${COMPOSE[@]}" exec -T \
  -e ADMIN_EMAIL="$EMAIL" \
  -e ADMIN_NAME="$NAME" \
  -e TEAM_NAME="$TEAM_NAME" \
  -e TEAM_SUBDOMAIN="$SUBDOMAIN" \
  -e INVITE_REQUIRED="$INVITE_REQUIRED" \
  outline node <<'JS'
const { sequelize } = require("./build/server/storage/database");
const { createContext } = require("./build/server/context");
const { Team, User } = require("./build/server/models");

async function main() {
  const email = process.env.ADMIN_EMAIL.trim().toLowerCase();
  const name = process.env.ADMIN_NAME || email.split("@")[0];
  const teamName = process.env.TEAM_NAME || "Outline";
  const subdomain = process.env.TEAM_SUBDOMAIN || "outline";
  const inviteRequired = process.env.INVITE_REQUIRED === "1";

  const result = await sequelize.transaction(async transaction => {
    const ctx = createContext({
      ip: "127.0.0.1",
      transaction,
    });

    let team = await Team.findOne({
      where: { name: teamName },
      transaction,
    });
    let teamStatus = "existing";

    if (!team) {
      const teamCount = await Team.count({ transaction });
      if (teamCount > 0) {
        throw new Error(
          `No team named "${teamName}" exists, and this install already has ${teamCount} team(s). Pass --team-name with an existing team.`
        );
      }
      team = await Team.createWithCtx(ctx, {
        name: teamName,
        subdomain,
        guestSignin: true,
        inviteRequired,
      });
      teamStatus = "created";
    } else {
      await team.update({
        guestSignin: true,
        inviteRequired,
      }, { transaction });
    }

    let user = await User.findOne({
      where: { teamId: team.id, email },
      transaction,
    });
    let userStatus = "existing";

    if (!user) {
      user = await User.createWithCtx(ctx, {
        name,
        email,
        role: "admin",
        teamId: team.id,
        lastActiveAt: new Date(),
        lastActiveIp: "127.0.0.1",
      });
      userStatus = "created";
    } else {
      await user.update({
        name,
        role: "admin",
        lastActiveAt: user.lastActiveAt || new Date(),
        lastActiveIp: user.lastActiveIp || "127.0.0.1",
      }, { transaction });
    }

    return {
      team: team.name,
      teamStatus,
      email: user.email,
      userStatus,
      emailSigninEnabled: team.emailSigninEnabled,
      inviteRequired: team.inviteRequired,
    };
  });

  console.log(JSON.stringify({
    app: "outline",
    status: "bootstrapped",
    ...result,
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
