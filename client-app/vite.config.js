import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// Local-only mkcert certificate (see .certs/, gitignored) -- only needed
// for testing a real phone over the LAN, where camera access
// (getUserMedia) requires a secure context and a plain LAN IP over HTTP
// doesn't qualify. Opt-in via VITE_DEV_HTTPS=1 -- the USB/adb-reverse
// route (see host below) is the default now, and THAT needs plain HTTP:
// adb reverse maps the phone's own "localhost" to this dev server, and
// localhost is automatically a secure context regardless of protocol, so
// forcing HTTPS there just adds an extra (currently-untrusted-on-device)
// cert prompt for no benefit.
const certPath = path.join(__dirname, '.certs', 'cert.pem');
const keyPath = path.join(__dirname, '.certs', 'key.pem');
const httpsConfig =
  process.env.VITE_DEV_HTTPS === '1' && fs.existsSync(certPath) && fs.existsSync(keyPath)
    ? { cert: fs.readFileSync(certPath), key: fs.readFileSync(keyPath) }
    : undefined;

// Serves the mkcert root CA (public/huntsTAG-dev-ca.crt) with the MIME
// type Android's cert installer actually looks for -- Vite's static
// middleware doesn't know a .crt extension and serves it with no
// Content-Type at all otherwise, which is why Chrome on Android just
// showed the raw PEM text / failed the download instead of offering to
// install it as a trusted certificate.
function caCertMimePlugin() {
  return {
    name: 'ca-cert-mime',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (req.url?.startsWith('/huntsTAG-dev-ca.crt')) {
          res.setHeader('Content-Type', 'application/x-x509-ca-cert');
        }
        next();
      });
    },
  };
}

// Adds <link rel="preconnect"> for the API server (VITE_API_URL) so its connection is ready before the
// app's first request. Skipped for localhost.
function apiPreconnectPlugin(mode) {
  const api = loadEnv(mode, __dirname, 'VITE_').VITE_API_URL;
  let origin = '';
  try {
    const u = new URL(api);
    if (!['localhost', '127.0.0.1'].includes(u.hostname)) origin = u.origin;
  } catch { /* not set */ }
  return {
    name: 'api-preconnect',
    transformIndexHtml: (html) => (origin ? html.replace('</head>', `    <link rel="preconnect" href="${origin}" crossorigin />
  </head>`) : html),
  };
}

// js-aruco2's svd.js / posit1.js are old "attach to a global" scripts. They used to be loaded as raw text and run with
// `new Function(...)`, which the live Content-Security-Policy (no 'unsafe-eval') blocks: the whole public card page failed to load.
// These two files are plain maths, so they are turned into normal ES modules at build time instead (no eval, same results).
function arucoEsmPlugin() {
  return {
    name: 'aruco-esm',
    enforce: 'pre',
    transform(code, id) {
      const file = id.split('?')[0].replace(/\\/g, '/');
      if (/js-aruco2\/src\/svd\.js$/.test(file)) return { code: `${code.replace('this.SVD = SVD;', '')}\nexport { SVD };\n`, map: null };
      if (/js-aruco2\/src\/posit1\.js$/.test(file)) {
        const out = code.replace('this.POS = POS;', '').replace("var SVD = this.SVD || require('./svd').SVD;", "import { SVD } from './svd.js';");
        return { code: `${out}\nexport { POS };\n`, map: null };
      }
      return null;
    },
  };
}

export default defineConfig(({ mode }) => ({
  plugins: [arucoEsmPlugin(), react(), caCertMimePlugin(), apiPreconnectPlugin(mode)],
  optimizeDeps: {
    // mind-ar's own source uses Vite-specific `?worker&inline` imports
    // internally (compiler.js/controller.js) -- esbuild's dependency
    // pre-bundling step doesn't understand that query-suffix syntax (it's
    // a Vite plugin transform, not a standard JS import), so pre-bundling
    // this package breaks with "No matching export ... for import
    // default". Excluding it makes Vite serve it as source instead,
    // where its own plugin pipeline (including `?worker` handling)
    // applies correctly. Dev-server-only issue -- the production build
    // (`vite build`) already worked without this.
    exclude: ['mind-ar'],
    // Excluding mind-ar above also stops Vite's dependency scanner from
    // discovering (and converting to browser-compatible ESM) mind-ar's
    // OWN CommonJS dependencies, since it only walks entry points it's
    // actually pre-bundling. Without this, they get served as raw
    // CommonJS source and throw "module is not defined" the moment the
    // browser tries to run them (confirmed for `long`, pulled in by
    // @tensorflow/tfjs -- listing tfjs itself here should cover its own
    // internal deps too, `long` included explicitly since it broke even
    // with tfjs discoverable elsewhere in the graph).
    include: ['@tensorflow/tfjs', '@msgpack/msgpack', 'mathjs', 'ml-matrix', 'svd-js', 'tinyqueue', 'long', 'seedrandom'],
  },
  server: {
    allowedHosts: true, // let the dev server be opened through an HTTPS tunnel
    port: 5173,
    // Without this, Vite binds IPv6 loopback ([::1]) only on this
    // machine -- fine for a plain browser (curl/Chrome resolve
    // "localhost" to ::1 first and it just works), but `adb reverse`
    // connects to 127.0.0.1 (IPv4) on the host side, so a phone tunneled
    // in over USB got ERR_EMPTY_RESPONSE with nothing listening there.
    // Binding IPv4 loopback explicitly (not `true`/0.0.0.0 -- no need to
    // expose this beyond the host) fixes phone-over-adb-reverse testing.
    host: 'localhost',
    // Uploaded media (photos/banners/AR videos) get an absolute URL built
    // from PUBLIC_BASE_URL, which points at this dev server's own origin
    // (matching how one shared domain works in production) -- but the
    // files themselves are only ever served by the backend's /uploads
    // static route on :4000. Proxy them through so those URLs actually
    // resolve locally instead of 404ing against Vite.
    proxy: {
      '/uploads': 'http://localhost:4000',
      // Dev only: the local backend reads the LIVE database, so media URLs come back as
      // https://api.huntstag.com/uploads/... -- and that server tells browsers on other
      // sites (such as localhost) not to use its files (Cross-Origin-Resource-Policy:
      // same-site). api.js (devMediaUrls) points those URLs here instead; Vite fetches
      // them server-side, where that header does not apply.
      '/live-uploads': {
        target: 'https://api.huntstag.com',
        changeOrigin: true,
        rewrite: (p) => p.replace(/^\/live-uploads/, '/uploads'),
      },
    },
    https: httpsConfig,
  },
}));
