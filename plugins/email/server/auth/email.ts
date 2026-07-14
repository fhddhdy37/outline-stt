import Router from "koa-router";
import nodemailer from "nodemailer";
import type SMTPTransport from "nodemailer/lib/smtp-transport";
import { errToString } from "@shared/utils/error";
import { Client, NotificationEventType, UserRole } from "@shared/types";
import { parseDomain } from "@shared/utils/domains";
import InviteAcceptedEmail from "@server/emails/templates/InviteAcceptedEmail";
import WelcomeEmail from "@server/emails/templates/WelcomeEmail";
import env from "@server/env";
import { AuthorizationError } from "@server/errors";
import Logger from "@server/logging/Logger";
import { rateLimiter } from "@server/middlewares/rateLimiter";
import validate from "@server/middlewares/validate";
import { User, Team } from "@server/models";
import type { APIContext } from "@server/types";
import { RateLimiterStrategy } from "@server/utils/RateLimiter";
import { VerificationCode } from "@server/utils/VerificationCode";
import { signIn } from "@server/utils/authentication";
import { getUserForEmailSigninToken } from "@server/utils/jwt";
import { getTeamFromContext } from "@server/utils/passport";
import * as T from "./schema";
import { CSRF } from "@shared/constants";

interface SimpleSigninEmailOptions {
  /** The recipient email address. */
  to: string;
  /** The short-lived sign-in link token, if a magic link is being sent. */
  token?: string;
  /** The team's base URL used to build the sign-in links. */
  teamUrl: string;
  /** The client that requested the sign-in. */
  client?: Client;
  /** The 6-digit verification code, if an OTP is being sent. */
  verificationCode?: string;
}

/**
 * Build the SMTP transport options from the configured environment, mirroring
 * the default mailer configuration but limited to the fields needed for the
 * plain sign-in email.
 *
 * @returns the SMTP transport options.
 */
function simpleSmtpOptions(): SMTPTransport.Options {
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
    auth: env.SMTP_USERNAME
      ? {
          user: env.SMTP_USERNAME,
          pass: env.SMTP_PASSWORD,
        }
      : undefined,
  };
}

/**
 * Escape a string for safe interpolation into HTML attribute and text content.
 *
 * @param value - the value to escape.
 * @returns the escaped string.
 */
function escapeHtml(value: string | undefined): string {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * Send a plain sign-in email directly over SMTP instead of using the default
 * rich template. When a link token is supplied the visible button points at
 * the desktop-first launcher (`/desktop-login`) which tries to open the
 * Electron client before falling back to the browser callback; the plaintext
 * and copy-paste fallback always use the guaranteed browser-only callback URL.
 *
 * @param options - the recipient, token, team URL, client and verification code.
 * @returns a promise that resolves once the email has been handed to SMTP.
 */
async function sendSimpleSigninEmail({
  to,
  token,
  teamUrl,
  client,
  verificationCode,
}: SimpleSigninEmailOptions): Promise<void> {
  const transporter = nodemailer.createTransport(simpleSmtpOptions());
  const link = token
    ? teamUrl +
      "/auth/email.callback?token=" +
      encodeURIComponent(token) +
      "&client=" +
      encodeURIComponent(client || "web")
    : undefined;
  // The visible button points at the desktop-first launcher (see the
  // /desktop-login route in server/index.ts) which tries to open the Electron
  // client via the outline-electron:// deep link and falls back to the browser
  // login (`link`) when the app is not installed. `link` itself stays the
  // guaranteed browser-only path used by the plaintext and copy-paste fallback.
  const appLink = token
    ? teamUrl +
      "/desktop-login?token=" +
      encodeURIComponent(token) +
      "&client=" +
      encodeURIComponent(client || "web")
    : undefined;
  const subject = token ? "Outline login link" : "Outline sign-in code";
  const headerLogo =
    '<img alt="Outline" src="cid:header-image" height="48" width="48" style="display:block;border:0;outline:none;text-decoration:none" />';
  const button = appLink
    ? '<a href="' +
      escapeHtml(appLink) +
      '" style="display:inline-block;padding:10px 20px;color:#fff;background:#000;border:1px solid #000;border-radius:4px;font-weight:500;text-decoration:none">로그인</a>'
    : "";
  const text = token
    ? "Open this Outline login link:\n\n" +
      link +
      "\n\nThis link expires in 10 minutes."
    : "Enter this Outline verification code:\n\n" +
      verificationCode +
      "\n\nOpen Outline here: " +
      teamUrl;
  const html = token
    ? '<div style="font-family:Arial,sans-serif;font-size:16px;line-height:1.5;color:#111"><div style="margin-bottom:32px">' +
      headerLogo +
      "</div><h2>Outline login link</h2><p>Open this link to sign in to Outline:</p><p>" +
      button +
      "</p><p>If the button does not work, copy and paste this URL:</p><p style=\"word-break:break-all\"><a href=\"" +
      escapeHtml(link) +
      '">' +
      escapeHtml(link) +
      "</a></p><p>This link expires in 10 minutes.</p></div>"
    : '<div style="font-family:Arial,sans-serif;font-size:16px;line-height:1.5;color:#111"><div style="margin-bottom:32px">' +
      headerLogo +
      "</div><h2>Outline sign-in code</h2><p>Enter this verification code:</p><p style=\"font-size:24px;font-weight:bold;letter-spacing:4px\">" +
      escapeHtml(verificationCode) +
      '</p><p>Open Outline here: <a href="' +
      escapeHtml(teamUrl) +
      '">' +
      escapeHtml(teamUrl) +
      "</a></p></div>";

  Logger.info("email", 'Sending simple email "' + subject + '" to ' + to);

  await transporter.sendMail({
    from: env.SMTP_FROM_EMAIL,
    replyTo: env.SMTP_REPLY_EMAIL || env.SMTP_FROM_EMAIL,
    to,
    subject,
    text,
    html,
    attachments: [
      {
        filename: "header-logo.png",
        path: process.cwd() + "/public/email/header-logo.png",
        cid: "header-image",
      },
    ],
  });
}

const router = new Router();

router.post(
  "email",
  rateLimiter(RateLimiterStrategy.TenPerHour),
  validate(T.EmailSchema),
  async (ctx: APIContext<T.EmailReq>) => {
    const { email, client, preferOTP } = ctx.input.body;

    const domain = parseDomain(ctx.request.hostname);

    let team: Team | null | undefined;
    if (!env.isCloudHosted) {
      team = await Team.scope("withAuthenticationProviders").findOne();
    } else if (domain.custom) {
      team = await Team.scope("withAuthenticationProviders").findOne({
        where: { domain: domain.host.toLowerCase() },
      });
    } else if (domain.teamSubdomain) {
      team = await Team.scope("withAuthenticationProviders").findOne({
        where: { subdomain: domain.teamSubdomain },
      });
    }

    if (!team?.emailSigninEnabled) {
      throw AuthorizationError();
    }

    const normalizedEmail = email.toLowerCase();
    let user = await User.scope("withAuthentications").findOne({
      where: {
        teamId: team.id,
        email: normalizedEmail,
      },
    });

    if (!user) {
      await User.create({
        name: normalizedEmail.split("@")[0],
        email: normalizedEmail,
        role: UserRole.Member,
        teamId: team.id,
        lastActiveAt: new Date(),
        lastActiveIp: ctx.request.ip,
      });
      user = await User.scope("withAuthentications").findOne({
        where: {
          teamId: team.id,
          email: normalizedEmail,
        },
      });
    }

    // Guard against the (unreachable) case where the just-created user cannot
    // be reloaded, keeping the handler type-safe under strictNullChecks.
    if (!user) {
      ctx.body = {
        success: true,
      };
      return;
    }

    // If the user matches an email address associated with an SSO
    // provider then just forward them directly to that sign-in page
    if (user.authentications.length) {
      const authenticationProvider =
        user.authentications[0].authenticationProvider;
      ctx.body = {
        redirect: `${team.url}/auth/${authenticationProvider?.name}`,
      };
      return;
    }

    // Generate both a link token and a 6-digit verification code
    const token = preferOTP ? undefined : user.getEmailSigninToken(ctx);
    const verificationCode = preferOTP
      ? await user.getEmailVerificationCode()
      : undefined;

    // respond with success regardless of whether an email was sent
    if (!user.email) {
      ctx.body = {
        success: true,
      };
      return;
    }

    // Send a simple visible email body instead of the default rich template.
    await sendSimpleSigninEmail({
      to: user.email,
      token,
      teamUrl: team.url,
      client,
      verificationCode,
    });

    user.lastSigninEmailSentAt = new Date();
    await user.save();

    // respond with success regardless of whether an email was sent
    ctx.body = {
      success: true,
    };
  }
);

const emailCallback = async (ctx: APIContext<T.EmailCallbackReq>) => {
  const { query, body } = ctx.input;
  const token = query?.token || body?.token;
  const client = query?.client || body?.client || Client.Web;
  const follow = query?.follow || body?.follow;
  const code = query?.code || body?.code;
  const email = query?.email || body?.email;

  // The link in the email does not include the follow query param, this
  // is to help prevent anti-virus, and email clients from pre-fetching the link
  // and spending the token before the user clicks on it. Instead we redirect
  // to the same URL with the follow query param added from the client side.
  if (!follow) {
    const csrfToken = ctx.cookies.get(CSRF.cookieName);

    // Parse the current URL to extract existing query parameters
    const url = new URL(ctx.request.href);
    const searchParams = url.searchParams;

    // Add new parameters
    searchParams.set("follow", "true");
    if (csrfToken) {
      searchParams.set(CSRF.fieldName, csrfToken);
    }

    // Reconstruct the URL with merged parameters
    url.search = searchParams.toString();

    return ctx.redirectOnClient(url.toString(), "POST");
  }

  let user: User | null = null;

  try {
    if (token) {
      user = await getUserForEmailSigninToken(ctx, token as string);
    } else if (code && email) {
      const team = await getTeamFromContext(ctx);

      if (!team) {
        ctx.redirect("/?notice=auth-error&description=Unknown%20team");
        return;
      }

      user = await User.scope("withTeam").findOne({
        where: {
          teamId: team.id,
          email: email.trim().toLowerCase(),
        },
      });

      if (!user || !(await VerificationCode.verify(team.id, email, code))) {
        ctx.redirect(`/?notice=invalid-code`);
        return;
      }

      // Delete the code after successful verification
      await VerificationCode.delete(team.id, email);
    } else {
      ctx.redirect("/?notice=auth-error&description=Missing%20token");
      return;
    }
  } catch (err) {
    const message = errToString(err);
    Logger.debug("authentication", message);
    return ctx.redirect(
      `/?notice=auth-error&description=${encodeURIComponent(message)}`
    );
  }

  if (!user) {
    return ctx.redirect(`/?notice=invalid-code`);
  }

  if (!user.team.emailSigninEnabled) {
    return ctx.redirect(
      "/?notice=auth-error&description=Disabled%20signin%20method"
    );
  }

  if (user.isSuspended) {
    return ctx.redirect("/?notice=user-suspended");
  }

  if (user.isInvited) {
    await new WelcomeEmail({
      to: user.email,
      language: user.language,
      role: user.role,
      teamUrl: user.team.url,
    }).schedule();

    const inviter = await user.$get("invitedBy");
    if (inviter?.subscribedToEventType(NotificationEventType.InviteAccepted)) {
      await new InviteAcceptedEmail({
        to: inviter.email,
        language: inviter.language,
        inviterId: inviter.id,
        invitedName: user.name,
        teamUrl: user.team.url,
      }).schedule();
    }
  }

  // set cookies on response and redirect to team subdomain
  await signIn(ctx, "email", {
    user,
    team: user.team,
    isNewTeam: false,
    isNewUser: false,
    client,
  });
};
router.get(
  "email.callback",
  rateLimiter(RateLimiterStrategy.FivePerMinute),
  validate(T.EmailCallbackSchema),
  emailCallback
);
router.post(
  "email.callback",
  rateLimiter(RateLimiterStrategy.FivePerMinute),
  validate(T.EmailCallbackSchema),
  emailCallback
);

export default router;
