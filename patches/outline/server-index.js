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
