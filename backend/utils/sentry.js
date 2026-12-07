// Small helpers around Sentry that do nothing when SENTRY_DSN is not set. (The SDK itself is started in ../instrument.js.)
const enabled = () => Boolean((process.env.SENTRY_DSN || '').trim());
const sdk = () => (enabled() ? require('@sentry/node') : null);

// Puts the request id (see utils/requestId.js) on the report, so an error in Sentry can be found in the PM2 log:
//   pm2 logs huntscard-api | grep <id>
function tagRequest(req, res, next) {
  const Sentry = sdk();
  if (Sentry && req.id) Sentry.getIsolationScope().setTag('request_id', req.id);
  next();
}

// Most routes catch their own errors and answer 500 themselves, so Sentry's Express handler never sees them.
// server.js calls this from the 5xx response wrapper: it reports the error text with the request id and the path (no query string).
function captureServerError(req, detail) {
  const Sentry = sdk();
  if (!Sentry) return;
  const text = detail instanceof Error ? detail : new Error(String(detail || 'Server error (no detail)').slice(0, 500));
  Sentry.withScope((scope) => {
    scope.setTag('request_id', req.id);
    scope.setTag('http_method', req.method);
    scope.setTag('http_path', String(req.originalUrl || req.url || '').split('?')[0]);
    scope.setFingerprint([req.method, String((req.route && req.route.path) || req.originalUrl || '').split('?')[0], String(text.message).slice(0, 80)]);
    Sentry.captureException(text);
  });
}

// Middleware: every 5xx answer of the form { error: ... } is logged with the request id and reported to Sentry.
// What the client receives is NOT changed. An error that Sentry's own handler already reported (res.locals.errorReported)
// is skipped, so it is not reported twice. capture and log are injectable for tests.
function makeReport5xx({ capture = captureServerError, log = console.error } = {}) {
  return (req, res, next) => {
    const send = res.json.bind(res);
    res.json = (body) => {
      if (res.statusCode >= 500 && !res.locals.errorReported && body && typeof body === 'object' && 'error' in body) {
        log('[5xx]', req.id, req.method, String(req.originalUrl || req.url || '').split('?')[0], '-', body.error);
        capture(req, body.error);
      }
      return send(body);
    };
    next();
  };
}
const report5xx = makeReport5xx();

// Reports errors that were thrown (not caught by a route). Add after the routes.
function setupErrorHandler(app) {
  const Sentry = sdk();
  if (Sentry) Sentry.setupExpressErrorHandler(app);
}

// Gives Sentry a moment to send what is waiting before the process exits.
function flush(ms = 2000) {
  const Sentry = sdk();
  return Sentry ? Sentry.flush(ms).catch(() => false) : Promise.resolve(true);
}

module.exports = { enabled, tagRequest, captureServerError, makeReport5xx, report5xx, setupErrorHandler, flush };
