# Client site (huntstag.com): Content-Security-Policy (CSP)

A CSP tells the browser which sites the page may load scripts, images and connections from. If someone ever gets a script
into a page, the CSP stops it from loading more code or sending data to another site. It is a second wall.
The first wall is the link cleaning in `src/lib/safeUrl.js` (and the matching check on the server).

## Step 1: report-only (cannot break anything)

Report-only means the browser prints warnings in the console and blocks nothing.
The policy is in `deploy/csp-report-only.conf.example`.

1. On the VPS, save its content as `/etc/nginx/snippets/huntstag-csp.conf`.
2. In the huntstag.com `server { }` block, inside `location / { ... }`, add one line: `include snippets/huntstag-csp.conf;`
   It must be inside that location. nginx drops server-level `add_header` lines in a location that has its own
   `add_header`, and `location /` already has `Cache-Control`.
3. Test and reload (reload, not restart):
```
sudo nginx -t && sudo systemctl reload nginx
curl -sI https://huntstag.com/ | grep -i content-security
```
The header must show up. Also check a deep page: `curl -sI https://huntstag.com/faq | grep -i content-security`.

## Step 2: check it (about 15 minutes)

Open https://huntstag.com in Chrome, press F12, open the Console tab. Click through:
home, a public card page (`/c/<clientId>`), the AR / Magic camera, the catalog (YouTube video), login, dashboard,
a checkout (Razorpay opens in a frame), and a page after accepting analytics.
Look for lines that start with `[Report Only] Refused to ...`. Each names the blocked address.
Add it to the matching part of the policy (`script-src`, `connect-src`, `img-src`, `frame-src`...), reload nginx, and look again.
Do this for a few days. When the console is quiet, change `Content-Security-Policy-Report-Only` to `Content-Security-Policy` to enforce.

## What the policy allows, and why

| Part | Allowed | Why |
|---|---|---|
| scripts | the site itself, Google Tag Manager, Meta Pixel, Razorpay checkout, gstatic | analytics, payments, 3D model decoders. `'wasm-unsafe-eval'` is only for WebAssembly (AR / 3D decoders); normal `eval` and inline scripts are NOT allowed |
| inline handler | one hash: the font loader `onload="this.media='all'"` in `index.html` | so enforcing does not stop the fonts. If you change that handler, the test `test/csp.test.mjs` tells you the new hash |
| styles | the site, inline styles, Google Fonts | the React pages use inline styles |
| images / video | `https:`, `data:`, `blob:` | customers' photos and videos come from the API and the uploads folder |
| connections | the site, `https://api.huntstag.com`, Google Analytics, Meta, Razorpay | API calls and analytics |
| frames | YouTube, Razorpay | catalog video and the payment window |
| workers | the site and `blob:` | the AR library starts its own worker |
| other | `object-src 'none'`, `base-uri 'self'`, `form-action 'self'`, `frame-ancestors 'none'` | no plug-ins, no changed base address, no other site framing this one |

## Things to know

- **Not tested in a real browser.** It is built from what the code loads (checked by `test/csp.test.mjs`); only the report-only step shows what is really needed. Expect a few lines to add (for example more Google Analytics addresses, or a decoder address for 3D models).
- Google Analytics and Meta Pixel are loaded only when not on localhost and (for Meta) when an ID is set; so they show up only on the live site.
- If the API address changes from `https://api.huntstag.com`, change `connect-src` too.
- `img-src https:` is wide on purpose (uploaded images). It can be narrowed to the API address later.
- Roll back: delete the `include` line and reload nginx.
