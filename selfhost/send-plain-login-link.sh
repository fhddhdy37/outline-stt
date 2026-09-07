#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
EMAIL="${1:-}"
REQUEST_IP="${2:-}"

if [[ -z "$EMAIL" || -z "$REQUEST_IP" || "$EMAIL" == "-h" || "$EMAIL" == "--help" ]]; then
  cat <<'EOU'
Usage:
  ./send-plain-login-link.sh user@example.com request-ip

Sends a simple plain HTML/text Outline login link email through the configured
SMTP account. Outline login tokens are tied to request-ip, so use the IP of the
browser/laptop that will open the link.
EOU
  exit 0
fi

COMPOSE=(docker compose --project-directory "$SCRIPT_DIR" --env-file "$SCRIPT_DIR/outline.env" -f "$SCRIPT_DIR/docker-compose.yaml")
"${COMPOSE[@]}" exec -T \
  -e LOGIN_EMAIL="$EMAIL" \
  -e REQUEST_IP="$REQUEST_IP" \
  outline node <<'JS'
const nodemailer = require('nodemailer');
const env = require('./build/server/env').default;
const { sequelize } = require('./build/server/storage/database');
const { User } = require('./build/server/models');

function smtpOptions() {
  if (env.SMTP_SERVICE) {
    return {
      service: env.SMTP_SERVICE,
      auth: {
        user: env.SMTP_USERNAME,
        pass: env.SMTP_PASSWORD,
      },
    };
  }
  return {
    host: env.SMTP_HOST,
    port: env.SMTP_PORT,
    secure: env.SMTP_SECURE,
    ignoreTLS: env.SMTP_DISABLE_STARTTLS,
    auth: env.SMTP_USERNAME ? {
      user: env.SMTP_USERNAME,
      pass: env.SMTP_PASSWORD,
    } : undefined,
  };
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

async function main() {
  const email = process.env.LOGIN_EMAIL.trim().toLowerCase();
  const requestIp = process.env.REQUEST_IP.trim();
  const user = await User.scope('withTeam').findOne({ where: { email } });
  if (!user) {
    throw new Error(`No Outline user found for ${email}`);
  }
  const token = user.getEmailSigninToken({ request: { ip: requestIp } });
  const teamUrl = user.team.url;
  const link = `${teamUrl}/auth/email.callback?token=${token}&client=web`;
  const transporter = nodemailer.createTransport(smtpOptions());

  await transporter.sendMail({
    from: env.SMTP_FROM_EMAIL,
    replyTo: env.SMTP_REPLY_EMAIL || env.SMTP_FROM_EMAIL,
    to: email,
    subject: 'Outline login link',
    text: `Open this Outline login link from ${requestIp}:\n\n${link}\n\nThis link expires in 10 minutes.`,
    html: `<p>Open this Outline login link from <strong>${escapeHtml(requestIp)}</strong>:</p><p><a href="${escapeHtml(link)}">Sign in to Outline</a></p><p>${escapeHtml(link)}</p><p>This link expires in 10 minutes.</p>`,
  });

  console.log(JSON.stringify({ ok: true, to: email, requestIp, teamUrl }));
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
