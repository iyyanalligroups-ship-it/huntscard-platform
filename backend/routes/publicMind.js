// GET /api/public/magic-mind -- a ready-made mind-ar tracking file for the
// Magic Camera gallery (every active Magic Art + Magic Business Card +
// Street Art target together).
//
// Why: the browser used to build this file itself on every phone's first
// visit (a minute or more with a dozen targets, fully blocking the camera).
// Here it is built ONCE on the server, in a low-priority child process, and
// every phone just downloads it.
//
// Purely additive: the response only says whether a file is ready. When it
// is not (still building, failed, anything odd) the client compiles locally
// exactly as before, so nothing depends on this route being healthy.
const express = require('express');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { fork } = require('child_process');
const publicRouter = require('./public');

const router = express.Router();

const UPLOADS_DIR = path.join(__dirname, '..', 'uploads');
const MIND_DIR = path.join(UPLOADS_DIR, 'mind');
const KEEP_FILES = 3;
const BUILD_TIMEOUT_MS = 20 * 60 * 1000;
const FAIL_COOLDOWN_MS = 10 * 60 * 1000;
const TARGETS_CACHE_MS = 30 * 1000;
const ALGO_VERSION = 'v1'; // bump to force a rebuild after changing the builder

// Must stay identical to client-app/src/pages/MagicCamera.jsx
// (MAX_TARGET_DIM / MIN_TARGET_DIM / targetDimFor).
const MAX_TARGET_DIM = 800;
const MIN_TARGET_DIM = 260;
function targetDimFor(count) {
  if (count <= 1) return MAX_TARGET_DIM;
  return Math.max(MIN_TARGET_DIM, Math.round(MAX_TARGET_DIM / Math.sqrt(count)));
}

// Run an existing public route handler in-process and capture its JSON, so
// the target list is, by construction, the one the camera page itself gets.
function callPublic(routePath) {
  const layer = publicRouter.stack.find((l) => l.route && l.route.path === routePath && l.route.methods.get);
  if (!layer) return Promise.reject(new Error(`route ${routePath} not found`));
  return new Promise((resolve, reject) => {
    const res = {
      statusCode: 200,
      set() { return res; },
      status(code) { res.statusCode = code; return res; },
      json(body) { return res.statusCode >= 400 ? reject(new Error(body && body.error || 'route failed')) : resolve(body); },
    };
    try {
      Promise.resolve(layer.route.stack[0].handle({ params: {}, query: {}, headers: {} }, res, reject)).catch(reject);
    } catch (err) { reject(err); }
  });
}

// Same selection rule as MagicCamera.jsx getActiveArt / getActiveTargets.
function getActiveArt(pieces) {
  const active = pieces.filter((p) => p.active);
  return active.length ? active : pieces.filter((p) => p.imageUrl && p.overlays && p.overlays.some((o) => o.videoUrl));
}

// "https://host/uploads/x/y.jpg?e=1&s=2" -> "/uploads/x/y.jpg" (private files
// carry a changing signature; it must not be part of the identity).
function normalizeUrl(u) {
  try { return new URL(u, 'http://x').pathname; } catch { return String(u).split('?')[0]; }
}

let targetsCache = null; // { at, urls }
async function getTargetUrls() {
  if (targetsCache && Date.now() - targetsCache.at < TARGETS_CACHE_MS) return targetsCache.urls;
  const [art, cards, street] = await Promise.all([
    callPublic('/magic-art'), callPublic('/magic-cards'), callPublic('/street-art'),
  ]);
  const targets = [...getActiveArt(art || []), ...(cards || []), ...(street || [])];
  const urls = targets.map((t) => normalizeUrl(t.imageUrl));
  targetsCache = { at: Date.now(), urls };
  return urls;
}

function keyFor(urls, dim) {
  return crypto.createHash('sha1').update(JSON.stringify([ALGO_VERSION, dim, urls])).digest('hex').slice(0, 24);
}

function resolveUploadFile(urlPath) {
  let rel;
  try { rel = decodeURIComponent(urlPath); } catch { return null; }
  if (!rel.startsWith('/uploads/')) return null;
  const abs = path.resolve(UPLOADS_DIR, rel.slice('/uploads/'.length));
  if (!abs.startsWith(UPLOADS_DIR + path.sep)) return null;
  return abs;
}

let building = null; // { key, startedAt }
const failed = new Map(); // key -> failedAt

function pruneOldFiles(keepKey) {
  try {
    const files = fs.readdirSync(MIND_DIR)
      .filter((f) => f.endsWith('.mind'))
      .map((f) => ({ f, t: fs.statSync(path.join(MIND_DIR, f)).mtimeMs }))
      .sort((a, b) => b.t - a.t);
    files.slice(KEEP_FILES).forEach(({ f }) => {
      if (f !== `${keepKey}.mind`) fs.rmSync(path.join(MIND_DIR, f), { force: true });
    });
  } catch { /* best effort */ }
}

function startBuild(key, urls, dim) {
  const files = urls.map(resolveUploadFile);
  if (files.some((f) => !f || !fs.existsSync(f))) {
    failed.set(key, Date.now());
    console.warn('[magic-mind] build skipped: a target image file is not on this server');
    return;
  }
  fs.mkdirSync(MIND_DIR, { recursive: true });
  const finalPath = path.join(MIND_DIR, `${key}.mind`);
  const tmpPath = `${finalPath}.${process.pid}.tmp`;
  const child = fork(path.join(__dirname, '..', 'utils', 'mindBuildChild.mjs'), [], {
    execArgv: ['--max-old-space-size=1536'],
    stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
  });
  try { os.setPriority(child.pid, 19); } catch { /* not allowed everywhere */ }
  building = { key, startedAt: Date.now() };
  console.log(`[magic-mind] building ${key} (${urls.length} targets, ${dim}px)`);

  let done = false;
  let stderr = '';
  child.stderr.on('data', (d) => { stderr = (stderr + d).slice(-2000); });
  const finish = (ok, why) => {
    if (done) return;
    done = true;
    clearTimeout(timer);
    building = null;
    if (ok && fs.existsSync(tmpPath)) {
      fs.renameSync(tmpPath, finalPath);
      pruneOldFiles(key);
      console.log(`[magic-mind] ready ${key}`);
    } else {
      failed.set(key, Date.now());
      fs.rmSync(tmpPath, { force: true });
      console.warn(`[magic-mind] build failed (${key}): ${String(why || stderr).slice(0, 400)}`);
    }
  };
  const timer = setTimeout(() => { child.kill(); finish(false, 'timed out'); }, BUILD_TIMEOUT_MS);
  child.on('message', (m) => finish(Boolean(m && m.ok), m && m.error));
  child.on('error', (err) => finish(false, err.message));
  child.on('exit', (code) => finish(false, `child exited (${code})`));
  child.send({ files, maxDim: dim, out: tmpPath });
}

router.get('/magic-mind', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  try {
    const urls = await getTargetUrls();
    if (urls.length < 2) return res.json({ ready: false, reason: 'not-gallery' }); // single target compiles fast in the browser
    const dim = targetDimFor(urls.length);
    const key = keyFor(urls, dim);
    const file = path.join(MIND_DIR, `${key}.mind`);
    if (fs.existsSync(file)) {
      return res.json({ ready: true, key, dim, urls, file: `/uploads/mind/${key}.mind` });
    }
    const failedAt = failed.get(key);
    const coolingDown = failedAt && Date.now() - failedAt < FAIL_COOLDOWN_MS;
    if (!building && !coolingDown) startBuild(key, urls, dim);
    return res.json({ ready: false, building: Boolean(building) });
  } catch (err) {
    console.warn('[magic-mind]', err.message);
    return res.json({ ready: false }); // never an error -- the client just compiles locally
  }
});

module.exports = router;
