/* oxlint-disable @typescript-eslint/no-misused-promises */
/* oxlint-disable import/order */
import { toError } from "@shared/utils/error";
import env from "./env";

import "./logging/tracer"; // must come before importing any instrumented module

import crypto from "node:crypto";
import http from "node:http";
import https from "node:https";
import type { Context } from "koa";
import Koa from "koa";
import helmet from "koa-helmet";
import logger from "koa-logger";
import Router from "koa-router";
import type { AddressInfo } from "node:net";
import stoppable from "stoppable";
import throng from "throng";
import { escape } from "es-toolkit/compat";
import Logger from "./logging/Logger";
import services from "./services";
import { getArg } from "./utils/args";
import { getSSLOptions } from "./utils/ssl";
import { defaultRateLimiter } from "@server/middlewares/rateLimiter";
import { printEnv, checkPendingMigrations } from "./utils/startup";
import { checkUpdates } from "./utils/updates";
import onerror from "./onerror";
import ShutdownHelper, { ShutdownOrder } from "./utils/ShutdownHelper";
import { checkConnection, sequelize } from "./storage/database";
import Redis from "@server/storage/redis";
import Metrics from "@server/logging/Metrics";
import { CacheHelper } from "./utils/CacheHelper";
import { RedisPrefixHelper } from "./utils/RedisPrefixHelper";
import { PluginManager } from "./utils/PluginManager";

// The number of processes to run, defaults to the number of CPU's available
// for the web service, and 1 for collaboration unless REDIS_COLLABORATION_URL is set.
let webProcessCount = env.WEB_CONCURRENCY;

if (env.SERVICES.includes("collaboration") && !env.REDIS_COLLABORATION_URL) {
  if (webProcessCount !== 1) {
    Logger.info(
      "lifecycle",
      "Note: Restricting process count to 1 due to use of collaborative service without REDIS_COLLABORATION_URL"
    );
  }

  webProcessCount = 1;
}

// This function will only be called once in the original process
async function master() {
  await checkConnection(sequelize);
  await checkPendingMigrations();
  await printEnv();

  if (env.TELEMETRY && env.isProduction) {
    void checkUpdates();
    setInterval(checkUpdates, 24 * 3600 * 1000).unref();
  }
}

// This function will only be called in each forked process
async function start(_id: number, disconnect: () => void) {
  // Ensure plugins are loaded
  PluginManager.loadPlugins();

  // Clear unfurl cache in development so code changes take effect immediately
  if (env.isDevelopment) {
    void CacheHelper.clearData(RedisPrefixHelper.getUnfurlKey(""));
  }

  // Find if SSL certs are available
  const ssl = getSSLOptions();
  const useHTTPS = !!ssl.key && !!ssl.cert;

  // If a --port flag is passed then it takes priority over the env variable
  const normalizedPort = getArg("port", "p") || env.PORT;
  const app = new Koa();
  const server = stoppable(
    useHTTPS
      ? https.createServer(ssl, app.callback())
      : http.createServer(app.callback()),
    ShutdownHelper.connectionGraceTimeout
  );
  const router = new Router();

  // install basic middleware shared by all services
  if (env.DEBUG.includes("http")) {
    app.use(logger((str) => Logger.info("http", str)));
  }

  app.use(helmet());

  // catch errors in one place, automatically set status and response headers
  onerror(app);

  // Apply default rate limit to all routes
  app.use(defaultRateLimiter());

  /** Perform a redirect on the browser so that the user's auth cookies are included in the request. */
  app.context.redirectOnClient = function (
    this: Context,
    /** The URL to redirect to */
    url: string,
    /**
     * The HTTP method to use for the redirect. Use POST when preventing links in emails from being
     * clicked by bots. Otherwise, use GET.
     */
    method: "GET" | "POST" = "GET"
  ) {
    this.type = "text/html";

    if (method === "POST") {
      // For POST method, create a form that auto-submits
      const urlObj = new URL(url);
      const configuredUrl = new URL(env.URL);
      const formAction = configuredUrl.origin + urlObj.pathname;
      const searchParams = urlObj.searchParams;

      let formFields = "";
      searchParams.forEach((value, key) => {
        formFields += `<input type="hidden" name="${escape(
          key
        )}" value="${escape(value)}" />`;
      });

      if (this.userAgent.isBot) {
        formFields += `
          <p>If you are not redirected automatically, please click the button below.</p>
          <input type="submit" value="Continue" />
        `;
      }

      this.body = `
<html lang="en">
<head>
  <title>Redirecting…</title>
</head>
<body>
  <form id="redirect-form" method="POST" action="${formAction}">
    ${formFields}
  </form>
  <script nonce="${this.state.cspNonce}">
    ${!this.userAgent.isBot} && document.getElementById('redirect-form').submit();
  </script>
</body>
</html>`;
    } else {
      // Default GET method using meta refresh
      this.body = `
<html lang="en">
<head>
<meta http-equiv="refresh" content="0;URL='${escape(url)}'" />
</head>
</html>`;
    }
  };

  // Add a health check endpoint to all services
  router.get("/_health", async (ctx) => {
    try {
      await sequelize.query("SELECT 1");
    } catch (err) {
      Logger.error("Database connection failed", toError(err));
      ctx.status = 500;
      return;
    }

    try {
      await Redis.defaultClient.ping();
    } catch (err) {
      Logger.error("Redis ping failed", toError(err));
      ctx.status = 500;
      return;
    }

    ctx.body = "OK";
  });

  // Desktop-first login launcher. The sign-in email's button links here
  // (see plugins/email/server/auth/email.ts) instead of straight to
  // /auth/email.callback. This page first tries to open the Electron client
  // through the `outline-electron://` deep link and, if the app is not
  // installed (the tab never loses focus), falls back to the browser login.
  // It does NOT consume the sign-in token — it only forwards it.
  router.get("/desktop-login", async (ctx) => {
    const token = typeof ctx.query.token === "string" ? ctx.query.token : "";
    if (!token) {
      ctx.redirect("/?notice=auth-error&description=Missing%20token");
      return;
    }

    const base = String(env.URL).replace(/\/+$/, "");
    // Always sign in as `client=web`: whether the callback ends up loading in
    // the Electron client's webview or the plain browser, we only want the
    // cookie-and-redirect-to-home flow. client=desktop would instead bounce
    // through /desktop-redirect → outline:// (the official desktop app's
    // custom protocol), which this wrapped webview does not use.
    const callbackUrl =
      base +
      "/auth/email.callback?token=" +
      encodeURIComponent(token) +
      "&client=web";
    const deepLink = "outline-electron://auth?url=" + encodeURIComponent(
      callbackUrl
    );
    const nonce = crypto.randomBytes(16).toString("base64");
    const callbackJson = JSON.stringify(callbackUrl);
    const deepLinkJson = JSON.stringify(deepLink);

    ctx.type = "text/html";
    // This inline-script page runs before the web service mounts, so the
    // default helmet CSP (script-src 'self') applies — override it with a
    // per-request nonce so our launcher script is allowed to run.
    ctx.set(
      "Content-Security-Policy",
      `default-src 'self'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; img-src 'self' data:; base-uri 'none'`
    );
    ctx.body = `<!DOCTYPE html>
<html lang="ko">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Outline 로그인</title>
<style>
  body{font-family:Arial,Helvetica,sans-serif;background:#f6f6f7;color:#111;margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center}
  .card{background:#fff;max-width:420px;width:90%;padding:32px;border-radius:12px;box-shadow:0 2px 14px rgba(0,0,0,.08);text-align:center;box-sizing:border-box}
  h1{font-size:20px;margin:0 0 12px}
  p{font-size:14px;line-height:1.6;color:#444;margin:0 0 8px}
  .btn{display:block;width:100%;box-sizing:border-box;padding:12px 16px;margin-top:12px;border-radius:8px;font-weight:600;text-decoration:none;font-size:15px;border:1px solid #000}
  .btn.primary{background:#000;color:#fff}
  .btn.secondary{background:#fff;color:#000}
  .muted{font-size:12px;color:#999;margin-top:18px}
</style>
</head>
<body>
  <div class="card">
    <h1>Outline 앱으로 로그인</h1>
    <p id="status">데스크톱 앱을 여는 중입니다…<br />앱이 자동으로 열리지 않으면 아래 <b>앱으로 열기</b>를 눌러 주세요.</p>
    <a class="btn primary" id="app" href="#">앱으로 열기</a>
    <a class="btn secondary" id="web" href="#">앱이 없어요 · 브라우저로 로그인</a>
    <p class="muted">Chrome은 처음 한 번 "앱으로 열기"를 눌러 확인창에서 허용해야 합니다.</p>
  </div>
  <script nonce="${nonce}">
    (function(){
      var callback = ${callbackJson};
      var deep = ${deepLinkJson};
      document.getElementById('app').setAttribute('href', deep);
      document.getElementById('web').setAttribute('href', callback);
      // Try to auto-open the desktop app. Browsers that allow programmatic
      // navigation to a custom scheme (e.g. Windows, some Linux browsers) will
      // launch the app immediately. Chrome blocks this without a user gesture,
      // so the user taps "앱으로 열기" below. We intentionally do NOT auto-fall
      // back to the browser on a timer — a short timeout races the app-open
      // confirmation dialog and logs the user into the browser by mistake.
      // Instead the user explicitly chooses via the two buttons.
      try { window.location.href = deep; } catch (e) {}
    })();
  </script>
</body>
</html>`;
  });

  app.use(router.routes());

  // loop through requested services at startup
  for (const name of env.SERVICES) {
    if (!Object.keys(services).includes(name)) {
      throw new Error(`Unknown service ${name}`);
    }

    Logger.info("lifecycle", `Starting ${name} service`);
    const { default: init } = await services[name as keyof typeof services]();
    await Promise.resolve(init(app, server as https.Server, env.SERVICES));
  }

  server.on("error", (err) => {
    if ("code" in err && err.code === "EADDRINUSE") {
      Logger.error(`Port ${normalizedPort} is already in use. Exiting…`, err);
      process.exit(0);
    }

    if ("code" in err && err.code === "EACCES") {
      Logger.error(
        `Port ${normalizedPort} requires elevated privileges. Exiting…`,
        err
      );
      process.exit(0);
    }

    throw err;
  });
  server.on("listening", () => {
    const address = server.address();
    const port = (address as AddressInfo).port;

    Logger.info(
      "lifecycle",
      `Listening on ${useHTTPS ? "https" : "http"}://localhost:${port} / ${
        env.URL
      }`
    );
  });

  server.listen(normalizedPort);
  server.setTimeout(env.REQUEST_TIMEOUT);

  ShutdownHelper.add(
    "server",
    ShutdownOrder.last,
    () =>
      new Promise((resolve, reject) => {
        // Calling stop prevents new connections from being accepted and waits for
        // existing connections to close for the grace period before forcefully
        // closing them.
        server.stop((err, gracefully) => {
          disconnect();

          if (err) {
            reject(err);
          } else {
            resolve(gracefully);
          }
        });
      })
  );

  ShutdownHelper.add("metrics", ShutdownOrder.last, () => Metrics.flush());

  // Handle uncaught promise rejections
  process.on("unhandledRejection", (error: Error) => {
    Logger.error("Unhandled promise rejection", error, {
      stack: error.stack,
    });
  });

  // Handle shutdown signals
  process.once("SIGTERM", () => ShutdownHelper.execute());
  process.once("SIGINT", () => ShutdownHelper.execute());
}

const isWebProcess =
  env.SERVICES.includes("web") ||
  env.SERVICES.includes("api") ||
  env.SERVICES.includes("collaboration");

const isWorkerProcess =
  env.SERVICES.length === 1 && env.SERVICES.includes("worker");

void throng({
  master,
  worker: start,
  count: isWorkerProcess ? 1 : isWebProcess ? webProcessCount : undefined,
});
