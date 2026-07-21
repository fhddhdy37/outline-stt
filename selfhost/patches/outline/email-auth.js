"use strict";
Object.defineProperty(exports, "__esModule", {
    value: true
});
Object.defineProperty(exports, "default", {
    enumerable: true,
    get: function() {
        return _default;
    }
});
const _koarouter = /*#__PURE__*/ _interop_require_default(require("koa-router"));
const _error = require("../../../../shared/utils/error");
const _types = require("../../../../shared/types");
const _domains = require("../../../../shared/utils/domains");
const _InviteAcceptedEmail = /*#__PURE__*/ _interop_require_default(require("../../../../server/emails/templates/InviteAcceptedEmail"));
const _SigninEmail = /*#__PURE__*/ _interop_require_default(require("../../../../server/emails/templates/SigninEmail"));
const _WelcomeEmail = /*#__PURE__*/ _interop_require_default(require("../../../../server/emails/templates/WelcomeEmail"));
const _env = /*#__PURE__*/ _interop_require_default(require("../../../../server/env"));
const _errors = require("../../../../server/errors");
const _Logger = /*#__PURE__*/ _interop_require_default(require("../../../../server/logging/Logger"));
const _rateLimiter = require("../../../../server/middlewares/rateLimiter");
const _validate = /*#__PURE__*/ _interop_require_default(require("../../../../server/middlewares/validate"));
const _models = require("../../../../server/models");
const _RateLimiter = require("../../../../server/utils/RateLimiter");
const _VerificationCode = require("../../../../server/utils/VerificationCode");
const _authentication = require("../../../../server/utils/authentication");
const _jwt = require("../../../../server/utils/jwt");
const _passport = require("../../../../server/utils/passport");
const _schema = /*#__PURE__*/ _interop_require_wildcard(require("./schema"));
const _constants = require("../../../../shared/constants");
function _interop_require_default(obj) {
    return obj && obj.__esModule ? obj : {
        default: obj
    };
}
function _getRequireWildcardCache(nodeInterop) {
    if (typeof WeakMap !== "function") return null;
    var cacheBabelInterop = new WeakMap();
    var cacheNodeInterop = new WeakMap();
    return (_getRequireWildcardCache = function(nodeInterop) {
        return nodeInterop ? cacheNodeInterop : cacheBabelInterop;
    })(nodeInterop);
}
function _interop_require_wildcard(obj, nodeInterop) {
    if (!nodeInterop && obj && obj.__esModule) {
        return obj;
    }
    if (obj === null || typeof obj !== "object" && typeof obj !== "function") {
        return {
            default: obj
        };
    }
    var cache = _getRequireWildcardCache(nodeInterop);
    if (cache && cache.has(obj)) {
        return cache.get(obj);
    }
    var newObj = {
        __proto__: null
    };
    var hasPropertyDescriptor = Object.defineProperty && Object.getOwnPropertyDescriptor;
    for(var key in obj){
        if (key !== "default" && Object.prototype.hasOwnProperty.call(obj, key)) {
            var desc = hasPropertyDescriptor ? Object.getOwnPropertyDescriptor(obj, key) : null;
            if (desc && (desc.get || desc.set)) {
                Object.defineProperty(newObj, key, desc);
            } else {
                newObj[key] = obj[key];
            }
        }
    }
    newObj.default = obj;
    if (cache) {
        cache.set(obj, newObj);
    }
    return newObj;
}
const _nodemailer = /*#__PURE__*/ _interop_require_default(require("nodemailer"));
function simpleSmtpOptions() {
    if (_env.default.SMTP_SERVICE) {
        return {
            service: _env.default.SMTP_SERVICE,
            auth: {
                user: _env.default.SMTP_USERNAME,
                pass: _env.default.SMTP_PASSWORD
            }
        };
    }
    return {
        host: _env.default.SMTP_HOST,
        port: _env.default.SMTP_PORT,
        secure: _env.default.SMTP_SECURE,
        ignoreTLS: _env.default.SMTP_DISABLE_STARTTLS,
        auth: _env.default.SMTP_USERNAME ? {
            user: _env.default.SMTP_USERNAME,
            pass: _env.default.SMTP_PASSWORD
        } : undefined
    };
}
function escapeHtml(value) {
    return String(value)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
}
async function sendSimpleSigninEmail({ to, token, teamUrl, client, verificationCode }) {
    const transporter = _nodemailer.default.createTransport(simpleSmtpOptions());
    const link = token ? teamUrl + "/auth/email.callback?token=" + encodeURIComponent(token) + "&client=" + encodeURIComponent(client || "web") : undefined;
    // The visible button points at the desktop-first launcher (see the
    // /desktop-login route in server/index.js) which tries to open the Electron
    // client via the outline-electron:// deep link and falls back to the browser
    // login (`link`) when the app is not installed. `link` itself stays the
    // guaranteed browser-only path used by the plaintext and copy-paste fallback.
    const appLink = token ? teamUrl + "/desktop-login?token=" + encodeURIComponent(token) + "&client=" + encodeURIComponent(client || "web") : undefined;
    const subject = token ? "Outline login link" : "Outline sign-in code";
    const headerLogo = '<img alt="Outline" src="cid:header-image" height="48" width="48" style="display:block;border:0;outline:none;text-decoration:none" />';
    const button = appLink ? '<a href="' + escapeHtml(appLink) + '" style="display:inline-block;padding:10px 20px;color:#fff;background:#000;border:1px solid #000;border-radius:4px;font-weight:500;text-decoration:none">로그인</a>' : "";
    const text = token
        ? "Open this Outline login link:\n\n" + link + "\n\nThis link expires in 10 minutes."
        : "Enter this Outline verification code:\n\n" + verificationCode + "\n\nOpen Outline here: " + teamUrl;
    const html = token
        ? '<div style="font-family:Arial,sans-serif;font-size:16px;line-height:1.5;color:#111"><div style="margin-bottom:32px">' + headerLogo + '</div><h2>Outline login link</h2><p>Open this link to sign in to Outline:</p><p>' + button + '</p><p>If the button does not work, copy and paste this URL:</p><p style="word-break:break-all"><a href="' + escapeHtml(link) + '">' + escapeHtml(link) + '</a></p><p>This link expires in 10 minutes.</p></div>'
        : '<div style="font-family:Arial,sans-serif;font-size:16px;line-height:1.5;color:#111"><div style="margin-bottom:32px">' + headerLogo + '</div><h2>Outline sign-in code</h2><p>Enter this verification code:</p><p style="font-size:24px;font-weight:bold;letter-spacing:4px">' + escapeHtml(verificationCode) + '</p><p>Open Outline here: <a href="' + escapeHtml(teamUrl) + '">' + escapeHtml(teamUrl) + '</a></p></div>';
    _Logger.default.info("email", 'Sending simple email "' + subject + '" to ' + to);
    await transporter.sendMail({
        from: _env.default.SMTP_FROM_EMAIL,
        replyTo: _env.default.SMTP_REPLY_EMAIL || _env.default.SMTP_FROM_EMAIL,
        to,
        subject,
        text,
        html,
        attachments: [
            {
                filename: "header-logo.png",
                path: process.cwd() + "/public/email/header-logo.png",
                cid: "header-image"
            }
        ]
    });
}
const router = new _koarouter.default();
router.post("email", (0, _rateLimiter.rateLimiter)(_RateLimiter.RateLimiterStrategy.TenPerHour), (0, _validate.default)(_schema.EmailSchema), async (ctx)=>{
    const { email, client, preferOTP } = ctx.input.body;
    const domain = (0, _domains.parseDomain)(ctx.request.hostname);
    let team;
    if (!_env.default.isCloudHosted) {
        team = await _models.Team.scope("withAuthenticationProviders").findOne();
    } else if (domain.custom) {
        team = await _models.Team.scope("withAuthenticationProviders").findOne({
            where: {
                domain: domain.host.toLowerCase()
            }
        });
    } else if (domain.teamSubdomain) {
        team = await _models.Team.scope("withAuthenticationProviders").findOne({
            where: {
                subdomain: domain.teamSubdomain
            }
        });
    }
    if (!team?.emailSigninEnabled) {
        throw (0, _errors.AuthorizationError)();
    }
    const normalizedEmail = email.toLowerCase();
    let user = await _models.User.scope("withAuthentications").findOne({
        where: {
            teamId: team.id,
            email: normalizedEmail
        }
    });
    if (!user) {
        await _models.User.create({
            name: normalizedEmail.split("@")[0],
            email: normalizedEmail,
            role: "member",
            teamId: team.id,
            lastActiveAt: new Date(),
            lastActiveIp: ctx.request.ip
        });
        user = await _models.User.scope("withAuthentications").findOne({
            where: {
                teamId: team.id,
                email: normalizedEmail
            }
        });
    }
    // If the user matches an email address associated with an SSO
    // provider then just forward them directly to that sign-in page
    if (user.authentications.length) {
        const authenticationProvider = user.authentications[0].authenticationProvider;
        ctx.body = {
            redirect: `${team.url}/auth/${authenticationProvider?.name}`
        };
        return;
    }
    // Generate both a link token and a 6-digit verification code
    const token = preferOTP ? undefined : user.getEmailSigninToken(ctx);
    const verificationCode = preferOTP ? await user.getEmailVerificationCode() : undefined;
    // Send a simple visible email body instead of the default rich template.
    await sendSimpleSigninEmail({
        to: user.email,
        token,
        teamUrl: team.url,
        client,
        verificationCode
    });
    user.lastSigninEmailSentAt = new Date();
    await user.save();
    // respond with success regardless of whether an email was sent
    ctx.body = {
        success: true
    };
});
const emailCallback = async (ctx)=>{
    const { query, body } = ctx.input;
    const token = query?.token || body?.token;
    const client = query?.client || body?.client || _types.Client.Web;
    const follow = query?.follow || body?.follow;
    const code = query?.code || body?.code;
    const email = query?.email || body?.email;
    // The link in the email does not include the follow query param, this
    // is to help prevent anti-virus, and email clients from pre-fetching the link
    // and spending the token before the user clicks on it. Instead we redirect
    // to the same URL with the follow query param added from the client side.
    if (!follow) {
        const csrfToken = ctx.cookies.get(_constants.CSRF.cookieName);
        // Parse the current URL to extract existing query parameters
        const url = new URL(ctx.request.href);
        const searchParams = url.searchParams;
        // Add new parameters
        searchParams.set("follow", "true");
        if (csrfToken) {
            searchParams.set(_constants.CSRF.fieldName, csrfToken);
        }
        // Reconstruct the URL with merged parameters
        url.search = searchParams.toString();
        return ctx.redirectOnClient(url.toString(), "POST");
    }
    let user = null;
    try {
        if (token) {
            user = await (0, _jwt.getUserForEmailSigninToken)(ctx, token);
        } else if (code && email) {
            const team = await (0, _passport.getTeamFromContext)(ctx);
            if (!team) {
                ctx.redirect("/?notice=auth-error&description=Unknown%20team");
                return;
            }
            user = await _models.User.scope("withTeam").findOne({
                where: {
                    teamId: team.id,
                    email: email.trim().toLowerCase()
                }
            });
            if (!user || !await _VerificationCode.VerificationCode.verify(team.id, email, code)) {
                ctx.redirect(`/?notice=invalid-code`);
                return;
            }
            // Delete the code after successful verification
            await _VerificationCode.VerificationCode.delete(team.id, email);
        } else {
            ctx.redirect("/?notice=auth-error&description=Missing%20token");
            return;
        }
    } catch (err) {
        const message = (0, _error.errToString)(err);
        _Logger.default.debug("authentication", message);
        return ctx.redirect(`/?notice=auth-error&description=${encodeURIComponent(message)}`);
    }
    if (!user) {
        return ctx.redirect(`/?notice=invalid-code`);
    }
    if (!user.team.emailSigninEnabled) {
        return ctx.redirect("/?notice=auth-error&description=Disabled%20signin%20method");
    }
    if (user.isSuspended) {
        return ctx.redirect("/?notice=user-suspended");
    }
    if (user.isInvited) {
        await new _WelcomeEmail.default({
            to: user.email,
            language: user.language,
            role: user.role,
            teamUrl: user.team.url
        }).schedule();
        const inviter = await user.$get("invitedBy");
        if (inviter?.subscribedToEventType(_types.NotificationEventType.InviteAccepted)) {
            await new _InviteAcceptedEmail.default({
                to: inviter.email,
                language: inviter.language,
                inviterId: inviter.id,
                invitedName: user.name,
                teamUrl: user.team.url
            }).schedule();
        }
    }
    // set cookies on response and redirect to team subdomain
    await (0, _authentication.signIn)(ctx, "email", {
        user,
        team: user.team,
        isNewTeam: false,
        isNewUser: false,
        client
    });
};
router.get("email.callback", (0, _rateLimiter.rateLimiter)(_RateLimiter.RateLimiterStrategy.FivePerMinute), (0, _validate.default)(_schema.EmailCallbackSchema), emailCallback);
router.post("email.callback", (0, _rateLimiter.rateLimiter)(_RateLimiter.RateLimiterStrategy.FivePerMinute), (0, _validate.default)(_schema.EmailCallbackSchema), emailCallback);
const _default = router;
