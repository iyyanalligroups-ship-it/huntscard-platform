require('./instrument'); // Sentry: must be the first thing loaded; does nothing unless SENTRY_DSN is set
require('dotenv').config();
const path = require('path');
const express = require('express');
const cors = require('cors');
const connectDB = require('./db');

const authRoutes = require('./routes/auth');
const profileRoutes = require('./routes/profile');
const contactsRoutes = require('./routes/contacts');
const appointmentsRoutes = require('./routes/appointments');
const notificationsRoutes = require('./routes/notifications');
const chatRoutes = require('./routes/chat');
const supportTicketsRoutes = require('./routes/supportTickets');
const activityRoutes = require('./routes/activity');
const publicRoutes = require('./routes/public');
const adminAuthRoutes = require('./routes/adminAuth');
const adminActivityRoutes = require('./routes/adminActivity');
const adminActivityBackupRoutes = require('./routes/adminActivityBackup');
const adminRoutes = require('./routes/admin');
const { createSitemapHandler } = require('./utils/sitemap');
const couponRoutes = require('./routes/coupon'); // HuntsWorld free-card coupon claim -- separate feature

async function main() {
  await connectDB();

  const app = express();
  // Running behind nginx as a reverse proxy on the VPS -- without this,
  // express-rate-limit throws a validation error on every single request
  // (nginx adds an X-Forwarded-For header that Express doesn't trust by
  // default), and the app can't correctly identify real client IPs for
  // rate limiting either. '1' means trust exactly one hop -- the nginx
  // proxy immediately in front of this process, not an arbitrary chain.
  app.set('trust proxy', 1);
  // Request ID on every request (X-Request-Id header + log lines) and one log line per request, see utils/requestId.js
  app.use(require('./utils/requestId').requestId);
  app.use(require('./utils/requestId').accessLog());
  app.use(require('./utils/sentry').tagRequest); // same id on error reports (no-op without SENTRY_DSN)
  // Many routes answer failures themselves with res.status(5xx).json({ error }). Sentry would never see those, so every
  // 5xx answer is logged with the request id and reported here. What the client receives is NOT changed.
  app.use(require('./utils/sentry').report5xx);
  app.use(cors());
  // JSON bodies: 1mb limit (JSON_BODY_LIMIT in .env), see middleware/bodyParsers.js
  app.use(require('./middleware/bodyParsers').createBodyParsers());
  // Removes "$..." keys (NoSQL injection) from the body and the query string, see middleware/sanitizeInput.js
  app.use(require('./middleware/sanitizeInput').sanitizeInput);
  // Private uploads (contact photos, custom card designs) are sent with signed, short-lived links (middleware/privateFiles.js)
  app.use(require('./middleware/privateFiles').signPrivateFiles);

  // 200 when MongoDB answers, 503 when it does not or while shutting down (utils/lifecycle.js). Still has "ok" as before.
  app.get('/health', require('./utils/lifecycle').createHealthHandler({ mongoose: require('mongoose') }));

  // Sitemap built from the real public pages + database content, cached ~10 minutes.
  // nginx sends /sitemap.xml here (see client-app/deploy/nginx-seo.conf.example).
  app.get('/sitemap.xml', createSitemapHandler());

  // Uploaded client photos -- backend/uploads/photos/*, referenced by
  // Client.photoUrl. Public and unauthenticated on purpose, same as any
  // profile photo on a public tap page.
  // Contact photos and custom card designs open only with a signed link; the rest stays public.
  app.use('/uploads', require('./middleware/privateFiles').requireSignedLink);
  app.use('/uploads', express.static(path.join(__dirname, 'uploads')));

  // Public tap/QR page -- what a phone opens when it taps the physical
  // card. clientId is read client-side from the URL path itself (see
  // public-tap/index.html), so the same static file works for every
  // client -- no per-client server-side templating needed.
  app.get('/c/:clientId', (req, res) => {
    res.sendFile(path.join(__dirname, 'public-tap', 'index.html'));
  });

  app.use('/api/auth', authRoutes);
  app.use('/api/profile', profileRoutes);
  app.use('/api/profile', contactsRoutes);
  app.use('/api/profile', appointmentsRoutes);
  app.use('/api/profile', notificationsRoutes);
  app.use('/api/profile', chatRoutes);
  app.use('/api/profile', supportTicketsRoutes);
  app.use('/api/profile', activityRoutes);
  app.use('/api/profile/coupon', couponRoutes);
  app.use('/api/caller-id', require('./routes/callerId'));
  app.use('/api/public', publicRoutes);
  app.use('/api/public', require('./routes/publicMind'));
  app.use('/api/admin/auth', adminAuthRoutes);
  app.use('/api/admin/activity', adminActivityRoutes);
  app.use('/api/admin/activity-backup', adminActivityBackupRoutes);
  app.use('/api/admin', adminRoutes);

  // Basic 404 + error handlers so the app doesn't crash on unexpected input
  app.use((req, res) => res.status(404).json({ error: 'Not found' }));
  // Reports errors that were thrown and not caught by a route (no-op without SENTRY_DSN). Must come after the routes.
  require('./utils/sentry').setupErrorHandler(app);
  // that error is now reported, so the 5xx wrapper above must not report the generic answer a second time
  app.use((err, req, res, next) => { res.locals.errorReported = true; next(err); });
  app.use((err, req, res, next) => {
    // Body too big / not valid JSON: the client's mistake -> 413 / 400, not a 500
    const bodyErr = require('./middleware/bodyParsers').bodyErrorResponse(err);
    if (bodyErr) return res.status(bodyErr.status).json({ error: bodyErr.error });
    // Upload rejections (oversize / wrong type) that a route didn't catch itself: a clear 400, not a 500.
    if (err && err.name === 'MulterError') {
      const msg = err.code === 'LIMIT_FILE_SIZE' ? 'File is too large.' : err.message;
      return res.status(400).json({ error: msg });
    }
    if (err && /^Only .* allowed/.test(err.message || '')) return res.status(400).json({ error: err.message });
    console.error(`[unhandled] ${req.id || '-'} ${req.method} ${String(req.originalUrl || req.url || '').split('?')[0]}`, err);
    res.status(500).json({ error: 'Internal server error' });
  });

  const port = process.env.PORT || 4000;
  const server = app.listen(port, () => console.log(`[server] huntsTAG backend listening on port ${port}`));
  // Hourly check for the activity backup (and the 120-day clean-up). Set ACTIVITY_BACKUP_SCHEDULER=off to switch it off.
  if (process.env.ACTIVITY_BACKUP_SCHEDULER !== 'off') require('./utils/activityBackup').startScheduler();
  // Hourly: delete the accounts whose consent-withdrawal cooling-off period is over (utils/withdrawal.js). WITHDRAWAL_PURGE_SCHEDULER=off switches it off.
  if (process.env.WITHDRAWAL_PURGE_SCHEDULER !== 'off') require('./utils/withdrawal').startPurgeScheduler();

  // One JSON line a minute in the pm2 log: memory and event-loop delay (utils/runtimeStats.js). Off with RUNTIME_STATS_INTERVAL_MS=0.
  const rs = require('./utils/runtimeStats');
  const runtimeStats = rs.createRuntimeStats({ rssWarnMB: rs.rssWarnFromEnv() });
  runtimeStats.start(rs.intervalFromEnv());

  // pm2 restart / deploy sends SIGTERM: finish the running requests, stop the backup timer, close MongoDB, then exit.
  // An error nobody handled is logged and the process exits with code 1, so pm2 starts a fresh one.
  // Needs pm2 kill_timeout a little above SHUTDOWN_TIMEOUT_MS (default 10s), see the A1 notes.
  const { createShutdown, installProcessHandlers } = require('./utils/lifecycle');
  const shutdown = createShutdown({
    server,
    mongoose: require('mongoose'),
    before: async () => { runtimeStats.stop(); require('./utils/activityBackup').stopScheduler(); },
    timeoutMs: Number(process.env.SHUTDOWN_TIMEOUT_MS) || 10000,
    flush: () => require('./utils/sentry').flush(2000), // send waiting error reports before exit
  });
  installProcessHandlers({ shutdown });
}

main().catch((err) => {
  console.error('[startup] failed to start server:', err.message);
  process.exit(1);
});
