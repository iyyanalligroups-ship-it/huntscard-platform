import { cleanProfileLinks } from './lib/safeUrl';
let siteSettingsInFlight = null;
export const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:4000';

function getToken() {
  return localStorage.getItem('huntsTAG_client_token');
}

// For the activity tracker, which sends its own small requests (see activityTracker.js).
export function getClientToken() {
  return getToken();
}

// Reads the claims of a login token (no checking; the server does that).
function tokenClaims(token) {
  try { return JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))); } catch { return {}; }
}

// Tells the server this login ended, so the activity log shows "Logged out" (or "Switched account").
// Best-effort: it never waits, never throws, and never blocks the logout itself.
function reportLogout(token, reason) {
  try {
    if (!token || tokenClaims(token).impersonatedBy) return;
    fetch(`${API_URL}/api/auth/logout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(reason ? { reason } : {}),
      keepalive: true, // still sent when the page is about to change
    }).catch(() => {});
  } catch { /* logging out never fails */ }
}

export function setSession({ token, clientId }) {
  // Logging in as someone else without logging out first: the earlier login is over.
  const old = getToken();
  if (old && old !== token && tokenClaims(old).sid && tokenClaims(old).sid !== tokenClaims(token).sid) reportLogout(old, 'switched');
  localStorage.setItem('huntsTAG_client_token', token);
  localStorage.setItem('huntsTAG_client_id', clientId);
}

export function clearSession() {
  reportLogout(getToken());
  localStorage.removeItem('huntsTAG_client_token');
  localStorage.removeItem('huntsTAG_client_id');
}

export function isLoggedIn() {
  return Boolean(getToken());
}

// The logged-in client's own id, set at login (see setSession above) --
// used by MagicCamera.jsx to tell "my own card" apart from someone else's
// in the shared gallery target list.
export function getClientId() {
  return localStorage.getItem('huntsTAG_client_id');
}

// Reads the `impersonatedBy` claim (see backend's POST
// /api/admin/clients/:clientId/impersonate) straight out of the current
// JWT, client-side, purely to show the "an admin is viewing this as you"
// banner (Layout.jsx) -- NOT a security check, the token's signature is
// never verified here, only decoded. Every real authorization decision
// still happens server-side, same as any other request using this token.
export function getImpersonatedBy() {
  const token = getToken();
  if (!token) return null;
  try {
    const payload = JSON.parse(atob(token.split('.')[1]));
    return payload.impersonatedBy || null;
  } catch {
    return null;
  }
}


// ---- Token refresh --------------------------------------------------------------------------
// Tokens are short-lived. Shortly before one expires (or after it has, within the server's grace
// period) it is swapped for a new one via /api/auth/refresh, so people are not logged out mid-work.
// The expiry is only READ here to decide when to refresh; the server still verifies every token.
function tokenExpiryMs() {
  try {
    const part = getToken().split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    return JSON.parse(atob(part)).exp * 1000;
  } catch {
    return 0;
  }
}

let refreshing = null;
// Resolves true if a new token was stored, or the server could not be reached (keep the session
// and try again later); false if the server says this session cannot be refreshed.
export function refreshSession() {
  const token = getToken();
  if (!token) return Promise.resolve(false);
  if (!refreshing) {
    refreshing = fetch(`${API_URL}/api/auth/refresh`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token }),
    })
      .then(async (res) => {
        if (!res.ok) return false;
        const data = await res.json();
        localStorage.setItem('huntsTAG_client_token', data.token);
        return true;
      })
      .catch(() => true)
      .finally(() => { refreshing = null; });
  }
  return refreshing;
}

async function ensureFreshToken() {
  if (getImpersonatedBy()) return; // admin-issued 20-minute sessions are never extended
  const exp = tokenExpiryMs();
  if (exp && exp - Date.now() < 5 * 60 * 1000) await refreshSession();
}

if (typeof window !== 'undefined') {
  // Runs every minute and whenever the tab comes back into view: renews the login before it expires, and if it can no longer be renewed
  // (too old) sends the person to the login page right away instead of leaving a dead page open.
  const check = async () => {
    if (!getToken() || getImpersonatedBy()) return;
    const exp = tokenExpiryMs();
    if (exp && exp - Date.now() < 5 * 60 * 1000 && !(await refreshSession())) {
      clearSession();
      if (!window.location.pathname.startsWith('/login')) window.location.href = '/login';
    }
  };
  setInterval(check, 60 * 1000);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') check(); });
  check();
}

// Every call to the API that carries the login token (uploads, invoice and contact downloads...) -- not only the ones that go through
// request() below -- gets the same safety net: if the server says the login has expired, swap it for a new one and send the call again
// once; if it cannot be renewed, go to the login page like request() does.
if (typeof window !== 'undefined' && !window.__clientFetchRefresh) {
  window.__clientFetchRefresh = true;
  const nativeFetch = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input?.url || '';
    const h = init?.headers;
    const sent = String((h && (typeof h.get === 'function' ? h.get('Authorization') : h.Authorization || h.authorization)) || '').replace(/^Bearer /, '');
    const res = await nativeFetch(input, init);
    // only the logged-in client's own token; the login/refresh/logout calls and the activity tracker handle themselves
    if (res.status !== 401 || !sent || !url.startsWith(API_URL) || url.includes('/api/auth/') || url.includes('/activity-events') || sent !== getToken()) return res;
    let code = '';
    try { code = (await res.clone().json()).code; } catch { /* not JSON */ }
    if (code === 'TOKEN_EXPIRED' && !getImpersonatedBy() && (await refreshSession())) {
      const headers = h instanceof Headers ? new Headers(h) : { ...h };
      if (headers instanceof Headers) headers.set('Authorization', `Bearer ${getToken()}`); else { delete headers.authorization; headers.Authorization = `Bearer ${getToken()}`; }
      return nativeFetch(input, { ...init, headers });
    }
    // a 401 that is not about the login itself (for example "Incorrect code") is the caller's to show, not a reason to log out
    if (code !== 'TOKEN_EXPIRED' && code !== 'TOKEN_INVALID') return res;
    clearSession();
    window.location.href = '/login';
    return new Promise(() => { });
  };
}

// Dev only (npm run dev): see the '/live-uploads' proxy in vite.config.js. Walks a JSON response and
// rewrites live-server media URLs so they load on localhost. Does nothing in a production build.
const LIVE_UPLOADS = 'https://api.huntstag.com/uploads/';
function devMediaUrls(value) {
  if (typeof value === 'string') return value.startsWith(LIVE_UPLOADS) ? `/live-uploads/${value.slice(LIVE_UPLOADS.length)}` : value;
  if (Array.isArray(value)) return value.map(devMediaUrls);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, devMediaUrls(v)]));
  }
  return value;
}

async function request(path, { method = 'GET', body, auth = true, retried = false } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (auth) {
    await ensureFreshToken();
    const token = getToken();
    if (token) headers.Authorization = `Bearer ${token}`;
  }

  const res = await fetch(`${API_URL}${path}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });

  // A response body that fails to parse as JSON is only a legitimate,
  // ignorable case when the request already FAILED (some proxies/hosts
  // return a plain-text or HTML error page instead of JSON) -- silently
  // defaulting to {} on a 2xx response instead let a truncated/empty body
  // (a real risk on slow connections, especially the large video/image
  // uploads below) masquerade as a valid, empty success payload. Callers
  // like `setCard(await api.uploadMyMagicCardVideo(...))` would then wipe
  // out every field of already-saved state (imageUrl included) even
  // though the upload itself succeeded server-side.
  let data;
  try {
    data = await res.json();
  } catch (parseErr) {
    if (res.ok) throw new Error('The server response could not be read -- please try again.');
    data = {};
  }
  if (!res.ok) {
    if (res.status === 401 && auth && data.code === 'TOKEN_EXPIRED' && !retried && (await refreshSession())) {
      return request(path, { method, body, auth, retried: true });
    }
    if (res.status === 401 && auth) {
      clearSession();
      window.location.href = '/login';
      return new Promise(() => {});
    }
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return import.meta.env.DEV && typeof window !== 'undefined' && window.location.hostname === 'localhost' ? devMediaUrls(data) : data;
}

// Shared response handling for the multipart upload functions below (they
// can't go through request() since that always sets Content-Type:
// application/json). Same fix as request() above, for the same reason:
// on a successful (2xx) response, a body that fails to parse as JSON must
// not silently become {} -- that would let a truncated/empty response (a
// real risk on slow connections, especially for these large file
// uploads) masquerade as valid empty data, and the caller's
// `setCard(await api.uploadX(...))` would then wipe out every
// already-saved field of state even though the upload itself succeeded
// server-side. Only a genuinely FAILED response is allowed to fall back
// to {} (some hosts/proxies return a plain-text or HTML error page
// instead of JSON for those).
async function parseUploadResponse(res, actionLabel = 'Upload') {
  let data;
  try {
    data = await res.json();
  } catch (parseErr) {
    if (res.ok) throw new Error('The server response could not be read -- please try again.');
    data = {};
  }
  if (!res.ok) throw new Error(data.error || `${actionLabel} failed (${res.status})`);
  return data;
}

async function openInvoicePreview(url) {
  const win = window.open('', '_blank');
  try {
    const token = getToken();
    const res = await fetch(url, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new Error(data.error || `Could not open the invoice (${res.status})`);
    }
    const blob = new Blob([await res.blob()], { type: 'application/pdf' });
    const blobUrl = URL.createObjectURL(blob);
    if (win) win.location.href = blobUrl;
    else window.location.href = blobUrl; // pop-ups blocked: open in this tab instead
    setTimeout(() => URL.revokeObjectURL(blobUrl), 60000);
  } catch (err) {
    if (win) win.close();
    throw err;
  }
}

export const api = {
  // identifier is either the login email or the phone number -- same
  // shared password either way.
  login: (identifier, password) =>
    request('/api/auth/login', { method: 'POST', body: { identifier, password }, auth: false }),
  register: (payload) => request('/api/auth/register', { method: 'POST', body: payload, auth: false }),
  requestRegistrationOtp: (phone) =>
    request('/api/auth/register-otp/request', { method: 'POST', body: { phone }, auth: false }),
  verifyRegistrationOtp: (phone, otp) =>
    request('/api/auth/register-otp/verify', { method: 'POST', body: { phone, otp }, auth: false }),
  changePassword: (currentPassword, newPassword) =>
    request('/api/auth/change-password', { method: 'POST', body: { currentPassword, newPassword } }),
  // Passwordless login via phone OTP -- phone only, no email equivalent.
  requestLoginOtp: (phone) => request('/api/auth/login-otp/request', { method: 'POST', body: { phone }, auth: false }),
  verifyLoginOtp: (phone, otp) =>
    request('/api/auth/login-otp/verify', { method: 'POST', body: { phone, otp }, auth: false }),
  // Forgot-password: emails a 6-digit code (see pages/ForgotPassword.jsx),
  // verified in-page, which unlocks the "set new password" step.
  forgotPassword: (loginEmail) =>
    request('/api/auth/forgot-password', { method: 'POST', body: { loginEmail }, auth: false }),
  verifyForgotPasswordOtp: (loginEmail, otp) =>
    request('/api/auth/forgot-password/verify-otp', { method: 'POST', body: { loginEmail, otp }, auth: false }),
  resetPassword: (token, newPassword) =>
    request('/api/auth/reset-password', { method: 'POST', body: { token, newPassword }, auth: false }),
  getProfile: () => request('/api/profile/me').then(cleanProfileLinks),
  requestPublicEmailOtp: (email) =>
    request('/api/profile/email-verification/request', { method: 'POST', body: { email } }),
  verifyPublicEmailOtp: (email, otp) =>
    request('/api/profile/email-verification/verify', { method: 'POST', body: { email, otp } }),
  // Deactivate/pause -- hides the public profile/vCard/AR experience from
  // anyone who taps or scans the card (see Settings.jsx's "Card status").
  pauseCard: () => request('/api/profile/pause-card', { method: 'POST' }),
  unpauseCard: () => request('/api/profile/unpause-card', { method: 'POST' }),
  // Individual physical cards (see models/Card.js) -- number/type/active
  // only, never a password (that's admin-only).
  getMyCards: () => request('/api/profile/cards'),
  pauseMyCard: (cardNumber) => request(`/api/profile/cards/${cardNumber}/pause`, { method: 'POST' }),
  unpauseMyCard: (cardNumber) => request(`/api/profile/cards/${cardNumber}/unpause`, { method: 'POST' }),
  updateProfile: (updates) => request('/api/profile/me', { method: 'PUT', body: updates }),
  // DPDP: accept the Privacy Policy (banner for existing accounts), withdraw consent (deletes the account)
  callerIdStatus: () => request('/api/caller-id/status'),
  callerIdRequestOtp: () => request('/api/caller-id/otp/request', { method: 'POST', body: {} }),
  callerIdEnable: (otp) => request('/api/caller-id/enable', { method: 'POST', body: { otp } }),
  callerIdDisable: () => request('/api/caller-id/disable', { method: 'POST', body: {} }),
  callerIdSetPopupStyle: (style) => request('/api/caller-id/popup-style', { method: 'POST', body: { style } }),
  acceptPrivacy: () => request('/api/profile/accept-privacy', { method: 'POST', body: { confirmedAdult: true } }),
  withdrawConsent: (password) => request('/api/profile/withdraw-consent', { method: 'POST', body: { password } }),

  listPlans: () => request('/api/public/plans', { auth: false }),
  // The public tap-page profile -- unauthenticated on purpose, this is
  // what a stranger tapping/scanning the physical card sees. See
  // pages/PublicProfile.jsx.
  // cardNumber is optional -- present when the physical card's own URL
  // included ?card=N (see models/Card.js), so this specific card can be
  // individually paused; absent for cards encoded before that existed.
  // src (optional): how the page was reached -- 'nfc' | 'qr' | 'link' -- for the dashboard's tap breakdown (backend utils/tapSource.js).
  getPublicProfile: (clientId, cardNumber, src, quiet) => {
    const q = [cardNumber ? `card=${encodeURIComponent(cardNumber)}` : '', src ? `src=${encodeURIComponent(src)}` : '', quiet ? 'quiet=1' : ''].filter(Boolean).join('&');
    return request(`/api/public/profile/${clientId}${q ? `?${q}` : ''}`, { auth: false }).then(cleanProfileLinks);
  },
  // The client's saved AR element positions -- unauthenticated, feeds
  // the live camera AR view (pages/ArView.jsx) the same way
  // getMyArLayout feeds the dashboard editor.
  getPublicArLayout: (clientId, cardNumber) =>
    request(`/api/public/ar-layout/${clientId}${cardNumber ? `?card=${cardNumber}` : ''}`, { auth: false }),
  getPublicArCards: (clientId) => request(`/api/public/ar-cards/${clientId}`, { auth: false }),
  getPublicArIcons: () => request('/api/public/ar-icons', { auth: false }),
  // Admin-uploaded Magic Art packs (see backend/models/MagicArt.js) --
  // resolves an array, one entry per complete (image+video) pack. Shown
  // on the public MagicArt.jsx gallery page and scanned via the
  // dashboard's MagicCamera.jsx.
  getPublicMagicArt: () => request('/api/public/magic-art', { auth: false }),
  // Every ACTIVE Magic Business Card -- scanned by MagicCamera.jsx
  // alongside Magic Art, merged into one target list there.
  getPublicMagicCards: () => request('/api/public/magic-cards', { auth: false }),
  // ONE specific PHYSICAL card's ACTIVE Magic Business Card -- feeds
  // MagicCamera.jsx's client-scoped mode (reached via a specific card's
  // own AR QR -> "choose AR or Magic" screen), instead of the full
  // gallery-wide target list the two calls above feed. Same cardNumber
  // convention as getPublicProfile/getPublicArLayout above.
  getPublicMagicCard: (clientId, cardNumber) =>
    request(`/api/public/magic-card/${clientId}${cardNumber ? `?card=${cardNumber}` : ''}`, { auth: false }),
  // Admin-uploaded Street Art pieces (see backend/models/StreetArt.js) --
  // scanned by MagicCamera.jsx alongside Magic Art/Magic Business Card,
  // merged into the same target list there. Deliberately has NO gallery
  // page anywhere -- unlike getPublicMagicArt above, nothing ever renders
  // this list for browsing, it exists purely to feed the scanner.
  getPublicStreetArt: () => request('/api/public/street-art', { auth: false }),
  // The Street Art pieces that are for sale on the Magic Poster page --
  // active, complete and priced. Same field shape as getPublicMagicArt.
  getPublicStreetArtShop: () => request('/api/public/street-art/shop', { auth: false }),
  // Admin-editable text for the poster detail page + the GST % (see backend utils/magicPosterPage.js).
  // Counts a poster page open ('view') or an Add to cart press ('cart') for the automatic badges. Never blocks or fails the page.
  trackPosterEvent: (pieceId, type) =>
    request('/api/public/poster-events', { method: 'POST', body: { pieceId, type }, auth: false }).catch(() => {}),
  // Sent with the login token when there is one, so a heart follows the account (and shows in the dashboard).
  getLikedPosters: (visitorId) => request(`/api/public/poster-likes?visitorId=${encodeURIComponent(visitorId || '')}`),
  setPosterLike: (pieceId, visitorId, liked) =>
    request('/api/public/poster-likes', { method: 'POST', body: { pieceId, visitorId, liked } }),
  getMagicPosterPage: () => request('/api/public/magic-poster-page', { auth: false }),
  // Which homepage design to render (see HomeSwitch.jsx) -- toggled from
  // the admin app's topbar switch.
  // Header, homepage and footer all ask for this on load: share one request while it is in flight.
  getSiteSettings: () => {
    if (!siteSettingsInFlight) {
      siteSettingsInFlight = request('/api/public/site-settings', { auth: false }).finally(() => {
        siteSettingsInFlight = null;
      });
    }
    return siteSettingsInFlight;
  },
  // Admin-managed FAQ entries (see admin-app's Faq.jsx), active ones only,
  // in admin's chosen order -- feeds pages/Faq.jsx.
  getPublicFaq: () => request('/api/public/faq', { auth: false }),
  // The logged-in client's own Magic Business Card for ONE specific
  // physical card (see backend/models/MagicBusinessCard.js) -- admin-
  // uploaded video + a design image derived from what was actually
  // purchased (see utils/cardVariant.js), distinct from the shared Magic
  // Art gallery above. Read-only here -- only returns data once admin has
  // activated it, otherwise a null-safe empty shape. Omit cardNumber to
  // default to card #1.
  getMyMagicCard: (cardNumber) => request(`/api/profile/magic-card${cardNumber ? `?card=${cardNumber}` : ''}`),
  // Where the client dragged the AR QR onto their own card design --
  // percentages (0-100), composited into the printable download.
  saveMyMagicCardQrPosition: (x, y, cardNumber) =>
    request('/api/profile/magic-card/qr-position', { method: 'POST', body: { x, y, cardNumber } }),
  // Where one AR component (contact/portfolio/social) is placed relative
  // to this card in MagicCamera.jsx's own 3D scene -- independent of the
  // main AR Layout system's positions (see that route's own comment).
  saveMyMagicCardComponentPosition: (key, x, y, z, rotation, cardNumber) =>
    request('/api/profile/magic-card/component-position', { method: 'POST', body: { key, x, y, z, rotation, cardNumber } }),
  // Which look the floating buttons use on this card (one of lib/magicThemes.js's ids).
  saveMyMagicButtonTheme: (theme, cardNumber) =>
    request('/api/profile/magic-card/button-theme', { method: 'POST', body: { theme, cardNumber } }),
  activateMyMagicCard: (cardNumber) => request('/api/profile/magic-card/activate', { method: 'POST', body: { cardNumber } }),
  deactivateMyMagicCard: (cardNumber) => request('/api/profile/magic-card/deactivate', { method: 'POST', body: { cardNumber } }),
  uploadMyMagicCardVideo: async (file, crop, cardNumber) => {
    const formData = new FormData();
    formData.append('video', file);
    formData.append('cropX', crop.x);
    formData.append('cropY', crop.y);
    formData.append('cropWidth', crop.width);
    formData.append('cropHeight', crop.height);
    if (cardNumber) formData.append('cardNumber', cardNumber);
    const token = getToken();
    const res = await fetch(`${API_URL}/api/profile/magic-card/video`, {
      method: 'POST',
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      body: formData,
    });
    return parseUploadResponse(res);
  },
  // Advertisement video: slides out beside the card in the Magic scan, only while switched on.
  uploadMyMagicCardAdVideo: async (file, cardNumber) => {
    const formData = new FormData();
    formData.append('video', file);
    if (cardNumber) formData.append('cardNumber', cardNumber);
    const token = getToken();
    const res = await fetch(`${API_URL}/api/profile/magic-card/ad-video`, {
      method: 'POST',
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      body: formData,
    });
    return parseUploadResponse(res);
  },
  removeMyMagicCardAdVideo: (cardNumber) =>
    request(`/api/profile/magic-card/ad-video${cardNumber ? `?card=${cardNumber}` : ''}`, { method: 'DELETE' }),
  saveMyMagicCardAdLayout: (layout, cardNumber) =>
    request('/api/profile/magic-card/ad-layout', { method: 'POST', body: { ...layout, cardNumber } }),
  saveMyMagicCardModelLayout: (layout, cardNumber) =>
    request('/api/profile/magic-card/model-layout', { method: 'POST', body: { ...layout, cardNumber } }),
  setMyMagicCardModelEnabled: (enabled, cardNumber) =>
    request('/api/profile/magic-card/model-enabled', { method: 'POST', body: { enabled, cardNumber } }),
  setMyMagicCardAdEnabled: (enabled, cardNumber) =>
    request('/api/profile/magic-card/ad-enabled', { method: 'POST', body: { enabled, cardNumber } }),
  removeMyMagicCardVideo: (cardNumber) =>
    request(`/api/profile/magic-card/video${cardNumber ? `?card=${cardNumber}` : ''}`, { method: 'DELETE' }),
  // Optional 3D model shown anchored to the tracked card in Magic Camera,
  // additive to the video above, not a replacement for it -- see
  // backend/routes/profile.js's own comment on this route.
  uploadMyMagicCardModel: async (file, cardNumber) => {
    const formData = new FormData();
    formData.append('model', file);
    if (cardNumber) formData.append('cardNumber', cardNumber);
    const token = getToken();
    const res = await fetch(`${API_URL}/api/profile/magic-card/model`, {
      method: 'POST',
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      body: formData,
    });
    return parseUploadResponse(res);
  },
  removeMyMagicCardModel: (cardNumber) =>
    request(`/api/profile/magic-card/model${cardNumber ? `?card=${cardNumber}` : ''}`, { method: 'DELETE' }),
  // Custom Card only -- backend 403s for every other plan, see
  // routes/profile.js's own gate on this route. Overrides the checkout
  // design for the Magic Camera effect specifically, without touching
  // what's used elsewhere (e.g. the printed card).
  uploadMyMagicCardImage: async (file, width, height, cardNumber) => {
    const formData = new FormData();
    formData.append('image', file);
    formData.append('width', width);
    formData.append('height', height);
    if (cardNumber) formData.append('cardNumber', cardNumber);
    const token = getToken();
    const res = await fetch(`${API_URL}/api/profile/magic-card/image`, {
      method: 'POST',
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      body: formData,
    });
    return parseUploadResponse(res);
  },
  removeMyMagicCardImage: (cardNumber) =>
    request(`/api/profile/magic-card/image${cardNumber ? `?card=${cardNumber}` : ''}`, { method: 'DELETE' }),

  // Admin-defined extra profile fields (see AttributeDefinition) -- used
  // by both Profile Settings (to know which extra inputs to render) and
  // the public profile page (to know which extra rows to render).
  getAttributeDefinitions: () => request('/api/public/attributes', { auth: false }),
  // The reverse direction of getPublicProfile's vCard download -- a
  // visitor leaving their own info for the card owner (see
  // PublicProfile.jsx's "Exchange Contact" flow).
  submitLead: (clientId, payload, cardNumber) =>
    request(`/api/public/leads/${clientId}${cardNumber ? `?card=${cardNumber}` : ''}`, { method: 'POST', body: payload, auth: false }),
  // "Raise a ticket" -- shown in place of a raw phone/email when a card is
  // temporarily deactivated (see PublicProfile.jsx's 'deactivated' branch).
  submitCardTicket: (clientId, payload, cardNumber) =>
    request(`/api/public/card-tickets/${clientId}${cardNumber ? `?card=${cardNumber}` : ''}`, { method: 'POST', body: payload, auth: false }),
  getCatalog: () => request('/api/public/catalog', { auth: false }),
  // Card variant showcase (photos, price, features) -- distinct from
  // getCatalog above, which is just the tap-demo videos. Both feed
  // Catalog.jsx, in separate sections.
  getCatalogEntries: () => request('/api/public/catalog-entries', { auth: false }),

  // Dashboard notification bell + Web Push subscription -- see
  // components/NotificationBell.jsx.
  getNotifications: ({ limit, skip } = {}) =>
    request(`/api/profile/notifications${limit ? `?limit=${limit}&skip=${skip || 0}` : ''}`),
  markAllNotificationsRead: () => request('/api/profile/notifications/read-all', { method: 'POST' }),
  deleteNotification: (id) => request(`/api/profile/notifications/${id}`, { method: 'DELETE' }),
  clearNotifications: (scope) => request(`/api/profile/notifications?scope=${scope}`, { method: 'DELETE' }),
  markNotificationRead: (id) => request(`/api/profile/notifications/${id}/read`, { method: 'POST' }),
  getPushPublicKey: () => request('/api/profile/push/public-key'),
  subscribePush: (subscription) => request('/api/profile/push/subscribe', { method: 'POST', body: subscription }),
  unsubscribePush: (endpoint) => request('/api/profile/push/unsubscribe', { method: 'POST', body: { endpoint } }),
  submitRequest: (payload) => request('/api/profile/requests', { method: 'POST', body: payload }),
  listMyRequests: () => request('/api/profile/requests'),

  // Chat Support -- two-way conversation with admin (ChatSupport.jsx).
  getChat: () => request('/api/profile/chat'),
  sendChatMessage: (text, replyTo) => request('/api/profile/chat', { method: 'POST', body: { text, replyTo: replyTo || undefined } }),
  editChatMessage: (id, text) => request(`/api/profile/chat/${id}`, { method: 'PATCH', body: { text } }),
  // mode: 'everyone' (own messages; leaves "This message was deleted") or 'me' (hides it from this client only).
  deleteChatMessage: (id, mode = 'everyone') => request(`/api/profile/chat/${id}?mode=${mode}`, { method: 'DELETE' }),

  // `variants` (only for a plan that has any): array of {variantId,
  // quantity} for a mixed order (e.g. 1x "White Night" + 1x "Revenge
  // Red") -- omit/leave undefined for a plan with no variants, which
  // still just uses `quantity` directly.
  getCardCheckoutPricing: (state) =>
    request('/api/profile/card-checkout/pricing', { method: 'POST', body: { state } }),
  createUpgradeOrder: (requestedPlan, quantity, variants, deliveryAddressId) =>
    request('/api/profile/upgrade-order', {
      method: 'POST',
      body: { requestedPlan, quantity, variants, deliveryAddressId },
    }),
  confirmUpgradePayment: (payload) => request('/api/profile/upgrade-confirm', { method: 'POST', body: payload }),

  // HuntsWorld free-card coupon claim -- separate from the Razorpay
  // upgrade flow above. preview() is read-only (doesn't consume the code);
  // claim() actually redeems it and creates the request.
  previewCoupon: (code) => request('/api/profile/coupon/preview', { method: 'POST', body: { code } }),
  claimCoupon: (payload) => request('/api/profile/coupon/claim', { method: 'POST', body: payload }),
  // Opens the invoice PDF in a new tab for a quick look (no download). The tab is opened straight away,
  // inside the click, so pop-up blockers allow it, and pointed at the PDF once it has loaded.
  viewCardInvoice: (requestId) => openInvoicePreview(`${API_URL}/api/profile/requests/${requestId}/invoice`),
  viewMagicPosterInvoice: (orderId) => openInvoicePreview(`${API_URL}/api/profile/magic-poster/orders/${orderId}/invoice`),
  downloadCardInvoice: async (requestId, orderNumber) => {
    const token = getToken();
    const res = await fetch(`${API_URL}/api/profile/requests/${requestId}/invoice`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new Error(data.error || `Download failed (${res.status})`);
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `invoice-${orderNumber || requestId}.pdf`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  },

  // Support tickets ("Raise a ticket")
  listMyTickets: () => request('/api/profile/tickets'),
  createTicket: (payload) => request('/api/profile/tickets', { method: 'POST', body: payload }),
  getMyTicket: (id) => request(`/api/profile/tickets/${id}`),
  replyToTicket: (id, text) => request(`/api/profile/tickets/${id}/reply`, { method: 'POST', body: { text } }),

  createNewCardOrder: (payload) => request('/api/profile/new-card-order', { method: 'POST', body: payload }),
  confirmNewCardPayment: (payload) => request('/api/profile/new-card-confirm', { method: 'POST', body: payload }),

  // Magic Poster cart checkout -- `items`: [{magicArtId, quantity}],
  // `delivery`: {name, phone, line1, line2, country, state, city, pincode}.
  createMagicPosterOrder: (items, delivery) =>
    request('/api/profile/magic-poster/order', { method: 'POST', body: { items, delivery } }),
  confirmMagicPosterPayment: (payload) => request('/api/profile/magic-poster/confirm', { method: 'POST', body: payload }),
  // Current delivery fee + GST%, for the checkout screen's price
  // breakdown -- display-only, see routes/profile.js's own comment. `items`
  // (same [{magicArtId, quantity}] shape as createMagicPosterOrder) is what
  // the delivery fee is actually WEIGHT-tiered against (see
  // backend/models/DeliveryLaneRate.js) -- a bigger cart can land in a
  // higher tier even to the same state. `state` selects which DTDC lane
  // that weight is priced against; omit it before an address is chosen
  // yet, which falls back to a generic flat default server-side.
  getMagicPosterPricing: (items, state) =>
    request('/api/profile/magic-poster/pricing', { method: 'POST', body: { items, state } }),
  // `opts`: { skip, limit } for the paginated browse, or { q } for a
  // direct search matching either orderNumber or trackingId -- see
  // routes/profile.js's own comment. Returns { orders, hasMore }.
  listMyMagicPosterOrders: (opts = {}) => {
    const params = new URLSearchParams();
    if (opts.q) params.set('q', opts.q);
    if (opts.skip) params.set('skip', opts.skip);
    if (opts.limit) params.set('limit', opts.limit);
    const qs = params.toString();
    return request(`/api/profile/magic-poster/orders${qs ? `?${qs}` : ''}`);
  },
  // GST invoice PDF for a paid Magic Poster order -- same manual-fetch/
  // blob pattern as exportContacts below (a file response, not JSON, so
  // it can't go through the generic request() helper).
  downloadMagicPosterInvoice: async (orderId, orderNumber) => {
    const token = getToken();
    const res = await fetch(`${API_URL}/api/profile/magic-poster/orders/${orderId}/invoice`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new Error(data.error || `Download failed (${res.status})`);
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `invoice-${orderNumber || orderId}.pdf`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  },

  // Saved delivery addresses -- the Magic Poster checkout's address book.
  listAddresses: () => request('/api/profile/addresses'),
  createAddress: (payload) => request('/api/profile/addresses', { method: 'POST', body: payload }),
  updateAddress: (id, payload) => request(`/api/profile/addresses/${id}`, { method: 'PATCH', body: payload }),
  deleteAddress: (id) => request(`/api/profile/addresses/${id}`, { method: 'DELETE' }),

  // Country/state/city reference data for the address form's cascading
  // dropdowns -- no login needed, it's just static reference data.
  getCountries: () => request('/api/public/geo/countries', { auth: false }),
  getStates: (country) => request(`/api/public/geo/states?country=${encodeURIComponent(country)}`, { auth: false }),
  getCities: (country, state, district) =>
    request(`/api/public/geo/cities?country=${encodeURIComponent(country)}&state=${encodeURIComponent(state)}${district ? `&district=${encodeURIComponent(district)}` : ''}`, { auth: false }),
  getDistricts: (stateIso) => request(`/api/public/geo/districts?state=${encodeURIComponent(stateIso)}`, { auth: false }),
  lookupPincode: (pincode) => request(`/api/public/geo/pincode/${encodeURIComponent(pincode)}`, { auth: false }),

  // Public shop -- no login required, this IS how a new visitor gets an account
  listShopPlans: () => request('/api/public/plans', { auth: false }),
  createShopOrder: (payload) => request('/api/public/shop-order', { method: 'POST', body: payload, auth: false }),
  confirmShopPayment: (payload) => request('/api/public/shop-confirm', { method: 'POST', body: payload, auth: false }),
  submitContactForm: (payload) => request('/api/public/contact', { method: 'POST', body: payload, auth: false }),

  // Custom plan front/back design artwork -- uploads immediately on
  // file-select at Shop checkout (before payment), returning just a URL
  // to hold in state and send along with the confirm-payment call once
  // checkout completes. Public (no auth) -- mirrors the rest of the Shop
  // checkout flow, and unauthenticated new buyers have no token yet.
  uploadDesign: async (file) => {
    const formData = new FormData();
    formData.append('design', file);
    const res = await fetch(`${API_URL}/api/public/design-upload`, { method: 'POST', body: formData });
    return parseUploadResponse(res);
  },

  // Multipart upload -- can't go through the generic request() helper
  // since that always sets Content-Type: application/json.
  uploadPhoto: async (file) => {
    const formData = new FormData();
    formData.append('photo', file);
    const token = getToken();
    const res = await fetch(`${API_URL}/api/profile/photo`, {
      method: 'POST',
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      body: formData,
    });
    return parseUploadResponse(res);
  },

  uploadBanner: async (file) => {
    const formData = new FormData();
    formData.append('banner', file);
    const token = getToken();
    const res = await fetch(`${API_URL}/api/profile/banner`, {
      method: 'POST',
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      body: formData,
    });
    return parseUploadResponse(res);
  },
  removeBanner: () => request('/api/profile/banner', { method: 'DELETE' }),

  uploadLogo: async (file) => {
    const formData = new FormData();
    formData.append('logo', file);
    const token = getToken();
    const res = await fetch(`${API_URL}/api/profile/logo`, {
      method: 'POST',
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      body: formData,
    });
    return parseUploadResponse(res);
  },
  removeLogo: () => request('/api/profile/logo', { method: 'DELETE' }),

  uploadArBanner: async (file) => {
    const formData = new FormData();
    formData.append('banner', file);
    const token = getToken();
    const res = await fetch(`${API_URL}/api/profile/ar-banner`, {
      method: 'POST',
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      body: formData,
    });
    return parseUploadResponse(res);
  },
  removeArBanner: () => request('/api/profile/ar-banner', { method: 'DELETE' }),

  uploadArModel: async (file) => {
    const formData = new FormData();
    formData.append('model', file);
    const token = getToken();
    const res = await fetch(`${API_URL}/api/profile/ar-model`, {
      method: 'POST',
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      body: formData,
    });
    return parseUploadResponse(res);
  },
  removeArModel: () => request('/api/profile/ar-model', { method: 'DELETE' }),

  // cardNumber: which of the client's own physical cards -- each can have
  // its own arrangement (see backend/models/ArLayout.js). Omit to default
  // to card #1, same convention every per-card route uses.
  getMyArLayout: (cardNumber) => request(`/api/profile/ar-layout${cardNumber ? `?card=${cardNumber}` : ''}`),
  saveMyArLayout: (updates, cardNumber) =>
    request('/api/profile/ar-layout', { method: 'PUT', body: { ...updates, cardNumber } }),

  // Phone-contacts backup (import from this phone, export to restore on a
  // new one). See pages/Contacts.jsx.
  listContacts: () => request('/api/profile/contacts'),
  // One page of contacts: { contacts, total, hasMore } -- the Contacts page loads 10 at a time.
  listContactsPage: ({ limit = 10, skip = 0, q = '', field = 'all' } = {}) =>
    request(`/api/profile/contacts?limit=${limit}&skip=${skip}${q ? `&q=${encodeURIComponent(q)}&field=${field}` : ''}`),
  // "My activity": the logged-in person's own logins and steps (see backend/routes/activity.js)
  myActivity: ({ from, to, page } = {}) => {
    const q = new URLSearchParams();
    if (from) q.set('from', from);
    if (to) q.set('to', to);
    if (page && page > 1) q.set('page', String(page));
    const text = q.toString();
    return request(`/api/profile/activity${text ? `?${text}` : ''}`);
  },
  myActivityDay: (day) => request(`/api/profile/activity/days/${day}`),
  importContacts: (contacts) => request('/api/profile/contacts/import', { method: 'POST', body: { contacts } }),
  createContact: (payload) => request('/api/profile/contacts', { method: 'POST', body: payload }),
  updateContact: (id, payload) => request(`/api/profile/contacts/${id}`, { method: 'PUT', body: payload }),
  deleteContact: (id) => request(`/api/profile/contacts/${id}`, { method: 'DELETE' }),
  removeContactPhoto: (id) => request(`/api/profile/contacts/${id}/photo`, { method: 'DELETE' }),

  // Multipart -- can't go through the generic request() helper, same
  // reason uploadPhoto/uploadBanner/uploadArVideo above don't.
  uploadContactPhoto: async (id, file) => {
    const formData = new FormData();
    formData.append('photo', file);
    const token = getToken();
    const res = await fetch(`${API_URL}/api/profile/contacts/${id}/photo`, {
      method: 'POST',
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      body: formData,
    });
    return parseUploadResponse(res);
  },

  // Export returns a file, not JSON -- can't go through the generic
  // request() helper (same reason the upload* functions above don't).
  // Fetches the .vcf as a blob and hands it to the browser as a download,
  // which on a phone is what triggers the OS's "Add to Contacts" screen.
  exportContacts: async () => {
    const token = getToken();
    const res = await fetch(`${API_URL}/api/profile/contacts/export`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new Error(data.error || `Export failed (${res.status})`);
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'huntsTAG-contacts.vcf';
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  },
  exportContact: async (id, name = 'contact') => {
    const token = getToken();
    const res = await fetch(`${API_URL}/api/profile/contacts/${encodeURIComponent(id)}/export`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new Error(data.error || `Export failed (${res.status})`);
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${String(name || 'contact').replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').slice(0, 60) || 'contact'}.vcf`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  },

  // Appointment requests -- sent from a contact's own saved phone number
  // (see pages/Contacts.jsx), in-app if they're already a huntsTAG
  // account, an SMS invite otherwise. See pages/Appointments.jsx.
  sendAppointmentRequest: (contactId, note, proposedAt) =>
    request('/api/profile/appointments', { method: 'POST', body: { contactId, note, proposedAt } }),
  getTapHistory: (query) => request('/api/profile/tap-history?' + query),
  getReceivedAppointments: () => request('/api/profile/appointments/received'),
  getSentAppointments: () => request('/api/profile/appointments/sent'),
  respondToAppointment: (id, status) => request(`/api/profile/appointments/${id}`, { method: 'PATCH', body: { status } }),
  deleteAppointment: (id) => request(`/api/profile/appointments/${id}`, { method: 'DELETE' }),
  // Free/busy check before proposing a time -- { matched, busy: [isoString] }.
  // Only ever times, never who-with/notes, same "just enough to avoid a
  // conflict, nothing more" privacy level a calendar's free/busy view uses.
  getAppointmentBusyTimes: (phone) => request(`/api/profile/appointments/busy?phone=${encodeURIComponent(phone)}`),
};
