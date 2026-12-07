// Sentry error reporting. server.js loads this file FIRST (before express), as Sentry needs.
// OFF unless SENTRY_DSN is set in .env, so local runs and tests never send anything.
// Errors only: no tracing, no profiling, no logs, no metrics. Personal data is removed in utils/sentryScrub.js before sending.
require('dotenv').config({ quiet: true });

const dsn = (process.env.SENTRY_DSN || '').trim();
if (dsn) {
  const Sentry = require('@sentry/node');
  const { scrubEvent } = require('./utils/sentryScrub');
  Sentry.init({
    dsn,
    environment: process.env.SENTRY_ENVIRONMENT || process.env.NODE_ENV || 'production',
    release: process.env.SENTRY_RELEASE || undefined,
    sendDefaultPii: false,
    // tells the reports of this app apart when one Sentry project is shared with another app
    initialScope: { tags: { app: process.env.SENTRY_APP_NAME || 'huntscard-backend' } },
    // tracesSampleRate is left out on purpose: that keeps performance tracing off
    // Left out on purpose:
    //  - Console: console lines can hold personal data, so they must not become breadcrumbs
    //  - ContextLines: would send the lines of OUR SOURCE CODE around each stack frame
    //  - LocalVariablesAsync: would send the values of local variables
    // The report keeps the stack (file, line, function), which is enough to find the bug.
    integrations: (defaults) =>
      defaults.filter((i) => !['Console', 'ContextLines', 'LocalVariablesAsync'].includes(i.name)),
    beforeSend: scrubEvent,
  });
}
