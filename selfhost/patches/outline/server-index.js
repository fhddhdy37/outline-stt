/* oxlint-disable @typescript-eslint/no-misused-promises */ /* oxlint-disable import/order */ "use strict";
Object.defineProperty(exports, "__esModule", {
    value: true
});
const _error = require("../shared/utils/error");
const _env = /*#__PURE__*/ _interop_require_default(require("./env"));
require("./logging/tracer");
const _nodehttp = /*#__PURE__*/ _interop_require_default(require("node:http"));
const _nodehttps = /*#__PURE__*/ _interop_require_default(require("node:https"));
const _koa = /*#__PURE__*/ _interop_require_default(require("koa"));
const _koahelmet = /*#__PURE__*/ _interop_require_default(require("koa-helmet"));
const _koalogger = /*#__PURE__*/ _interop_require_default(require("koa-logger"));
const _koarouter = /*#__PURE__*/ _interop_require_default(require("koa-router"));
const _stoppable = /*#__PURE__*/ _interop_require_default(require("stoppable"));
const _throng = /*#__PURE__*/ _interop_require_default(require("throng"));
const _compat = require("es-toolkit/compat");
const _Logger = /*#__PURE__*/ _interop_require_default(require("./logging/Logger"));
const _services = /*#__PURE__*/ _interop_require_default(require("./services"));
const _args = require("./utils/args");
const _ssl = require("./utils/ssl");
const _rateLimiter = require("./middlewares/rateLimiter");
const _startup = require("./utils/startup");
const _updates = require("./utils/updates");
const _onerror = /*#__PURE__*/ _interop_require_default(require("./onerror"));
const _ShutdownHelper = /*#__PURE__*/ _interop_require_wildcard(require("./utils/ShutdownHelper"));
const _database = require("./storage/database");
const _redis = /*#__PURE__*/ _interop_require_default(require("./storage/redis"));
const _Metrics = /*#__PURE__*/ _interop_require_default(require("./logging/Metrics"));
const _CacheHelper = require("./utils/CacheHelper");
const _RedisPrefixHelper = require("./utils/RedisPrefixHelper");
const _PluginManager = require("./utils/PluginManager");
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
// The number of processes to run, defaults to the number of CPU's available
// for the web service, and 1 for collaboration unless REDIS_COLLABORATION_URL is set.
let webProcessCount = _env.default.WEB_CONCURRENCY;
if (_env.default.SERVICES.includes("collaboration") && !_env.default.REDIS_COLLABORATION_URL) {
    if (webProcessCount !== 1) {
        _Logger.default.info("lifecycle", "Note: Restricting process count to 1 due to use of collaborative service without REDIS_COLLABORATION_URL");
    }
    webProcessCount = 1;
}
// This function will only be called once in the original process
async function master() {
    await (0, _database.checkConnection)(_database.sequelize);
    await (0, _startup.checkPendingMigrations)();
    await (0, _startup.printEnv)();
    if (_env.default.TELEMETRY && _env.default.isProduction) {
        void (0, _updates.checkUpdates)();
        setInterval(_updates.checkUpdates, 24 * 3600 * 1000).unref();
    }
}
// This function will only be called in each forked process
async function start(_id, disconnect) {
    // Ensure plugins are loaded
    _PluginManager.PluginManager.loadPlugins();
    // Clear unfurl cache in development so code changes take effect immediately
    if (_env.default.isDevelopment) {
        void _CacheHelper.CacheHelper.clearData(_RedisPrefixHelper.RedisPrefixHelper.getUnfurlKey(""));
    }
    // Find if SSL certs are available
    const ssl = (0, _ssl.getSSLOptions)();
    const useHTTPS = !!ssl.key && !!ssl.cert;
    // If a --port flag is passed then it takes priority over the env variable
    const normalizedPort = (0, _args.getArg)("port", "p") || _env.default.PORT;
    const app = new _koa.default();
    const server = (0, _stoppable.default)(useHTTPS ? _nodehttps.default.createServer(ssl, app.callback()) : _nodehttp.default.createServer(app.callback()), _ShutdownHelper.default.connectionGraceTimeout);
    const router = new _koarouter.default();
    // install basic middleware shared by all services
    if (_env.default.DEBUG.includes("http")) {
        app.use((0, _koalogger.default)((str)=>_Logger.default.info("http", str)));
    }
    app.use((0, _koahelmet.default)());
    // catch errors in one place, automatically set status and response headers
    (0, _onerror.default)(app);
    // Apply default rate limit to all routes
    app.use((0, _rateLimiter.defaultRateLimiter)());
    /** Perform a redirect on the browser so that the user's auth cookies are included in the request. */ app.context.redirectOnClient = function(/** The URL to redirect to */ url, /**
     * The HTTP method to use for the redirect. Use POST when preventing links in emails from being
     * clicked by bots. Otherwise, use GET.
     */ method = "GET") {
        this.type = "text/html";
        if (method === "POST") {
            // For POST method, create a form that auto-submits
            const urlObj = new URL(url);
            const configuredUrl = new URL(_env.default.URL);
            const formAction = configuredUrl.origin + urlObj.pathname;
            const searchParams = urlObj.searchParams;
            let formFields = "";
            searchParams.forEach((value, key)=>{
                formFields += `<input type="hidden" name="${(0, _compat.escape)(key)}" value="${(0, _compat.escape)(value)}" />`;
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
<meta http-equiv="refresh" content="0;URL='${(0, _compat.escape)(url)}'" />
</head>
</html>`;
        }
    };
    // Add a health check endpoint to all services
    router.get("/_health", async (ctx)=>{
        try {
            await _database.sequelize.query("SELECT 1");
        } catch (err) {
            _Logger.default.error("Database connection failed", (0, _error.toError)(err));
            ctx.status = 500;
            return;
        }
        try {
            await _redis.default.defaultClient.ping();
        } catch (err) {
            _Logger.default.error("Redis ping failed", (0, _error.toError)(err));
            ctx.status = 500;
            return;
        }
        ctx.body = "OK";
    });
    // Desktop-first login launcher. The sign-in email's button links here
    // (see plugins/email/server/auth/email.js) instead of straight to
    // /auth/email.callback. This page first tries to open the Electron client
    // through the `outline-electron://` deep link and, if the app is not
    // installed (the tab never loses focus), falls back to the browser login.
    // It does NOT consume the sign-in token — it only forwards it.
    router.get("/desktop-login", async (ctx)=>{
        const token = typeof ctx.query.token === "string" ? ctx.query.token : "";
        if (!token) {
            ctx.redirect("/?notice=auth-error&description=Missing%20token");
            return;
        }
        const base = String(_env.default.URL).replace(/\/+$/, "");
        // Always sign in as `client=web`: whether the callback ends up loading in
        // the Electron client's webview or the plain browser, we only want the
        // cookie-and-redirect-to-home flow. client=desktop would instead bounce
        // through /desktop-redirect → outline:// (the official desktop app's
        // custom protocol), which this wrapped webview does not use.
        const callbackUrl = base + "/auth/email.callback?token=" + encodeURIComponent(token) + "&client=web";
        const deepLink = "outline-electron://auth?url=" + encodeURIComponent(callbackUrl);
        const nonce = require("node:crypto").randomBytes(16).toString("base64");
        const callbackJson = JSON.stringify(callbackUrl);
        const deepLinkJson = JSON.stringify(deepLink);
        ctx.type = "text/html";
        // This inline-script page runs before the web service mounts, so the
        // default helmet CSP (script-src 'self') applies — override it with a
        // per-request nonce so our launcher script is allowed to run.
        ctx.set("Content-Security-Policy", `default-src 'self'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; img-src 'self' data:; base-uri 'none'`);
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
    for (const name of _env.default.SERVICES){
        if (!Object.keys(_services.default).includes(name)) {
            throw new Error(`Unknown service ${name}`);
        }
        _Logger.default.info("lifecycle", `Starting ${name} service`);
        const { default: init } = await _services.default[name]();
        await Promise.resolve(init(app, server, _env.default.SERVICES));
    }
    server.on("error", (err)=>{
        if ("code" in err && err.code === "EADDRINUSE") {
            _Logger.default.error(`Port ${normalizedPort} is already in use. Exiting…`, err);
            process.exit(0);
        }
        if ("code" in err && err.code === "EACCES") {
            _Logger.default.error(`Port ${normalizedPort} requires elevated privileges. Exiting…`, err);
            process.exit(0);
        }
        throw err;
    });
    server.on("listening", ()=>{
        const address = server.address();
        const port = address.port;
        _Logger.default.info("lifecycle", `Listening on ${useHTTPS ? "https" : "http"}://localhost:${port} / ${_env.default.URL}`);
    });
    server.listen(normalizedPort);
    server.setTimeout(_env.default.REQUEST_TIMEOUT);
    _ShutdownHelper.default.add("server", _ShutdownHelper.ShutdownOrder.last, ()=>new Promise((resolve, reject)=>{
            // Calling stop prevents new connections from being accepted and waits for
            // existing connections to close for the grace period before forcefully
            // closing them.
            server.stop((err, gracefully)=>{
                disconnect();
                if (err) {
                    reject(err);
                } else {
                    resolve(gracefully);
                }
            });
        }));
    _ShutdownHelper.default.add("metrics", _ShutdownHelper.ShutdownOrder.last, ()=>_Metrics.default.flush());
    // Handle uncaught promise rejections
    process.on("unhandledRejection", (error)=>{
        _Logger.default.error("Unhandled promise rejection", error, {
            stack: error.stack
        });
    });
    // Handle shutdown signals
    process.once("SIGTERM", ()=>_ShutdownHelper.default.execute());
    process.once("SIGINT", ()=>_ShutdownHelper.default.execute());
}
const isWebProcess = _env.default.SERVICES.includes("web") || _env.default.SERVICES.includes("api") || _env.default.SERVICES.includes("collaboration");
const isWorkerProcess = _env.default.SERVICES.length === 1 && _env.default.SERVICES.includes("worker");
void (0, _throng.default)({
    master,
    worker: start,
    count: isWorkerProcess ? 1 : isWebProcess ? webProcessCount : undefined
});
